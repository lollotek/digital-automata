/**
 * Scene graph 3D puro (senza WebGL, testabile in Vitest) costruito a partire dal core:
 * - le `parts[]` sono collocate **solo** tramite `partWorldFrame` (D017);
 * - tutti i profili 2D estruse (ingranaggi, cremagliere, camme) vengono dal core (D008);
 * - gestisce livelli `layer`, ruote coniche tronco-coniche (`bevel_pair_90`) ed esploso `0..1`.
 */
import {
  add,
  bevelLayout,
  camProfile2D,
  crankAngleDeg,
  cross,
  DEFAULT_LAYER_STEP_MM,
  dot,
  frameToWorld,
  mechanismPlane,
  norm,
  orthonormalBasisFromW,
  type PlanarMechanism,
  type PlanarPose,
  type ProjectReport,
  partWorldFrame,
  type RigidFrame3D,
  rackDisplacement,
  rackProfile2D,
  resolveAttachFrame,
  scale,
  solvePlanar,
  solveRadialCam,
  solveWave,
  spurGearProfile,
  spurPairPlane,
  sub,
  toNumber,
  unit,
  type V2,
  type V3,
  waveStageAsPlanar,
} from "@da/core";
import type { Path } from "../project/paths";

export type ItemGeometry3D =
  | { type: "box"; size: readonly [number, number, number]; anchor?: "center" | "min_corner" }
  | { type: "cylinder"; radius: number; height: number }
  | { type: "frustum"; radiusBottom: number; radiusTop: number; height: number }
  | { type: "extrude"; profile: readonly V2[]; depth: number }
  | { type: "plane"; size: readonly [number, number] };

export type ItemCategory3D = "mount" | "zone" | "shaft" | "transmission" | "mechanism" | "part";

export interface SceneItem3D {
  key: string;
  /**
   * Chiave strutturale della geometria (dipende solo dalla forma, mai da θ):
   * permette a Three.js di riusare BufferGeometry / EdgesGeometry a ogni fotogramma.
   */
  geometryKey: string;
  /** Indirizzo in `automa.json` per selezione bidirezionale e allarmi. */
  path: Path;
  category: ItemCategory3D;
  /** Stile attenuato (es. safe_zone, forbidden_zones, exit_ports). */
  secondary?: boolean;
  frame: RigidFrame3D;
  geometry: ItemGeometry3D;
}

/** Profili 2D statici pre-calcolati una sola volta per `ProjectReport` (mai a ogni θ). */
export interface Scene3DCache {
  spurProfiles: Map<string, [V2[], V2[]]>;
  rackProfiles: Map<string, { pinion: V2[]; rack: V2[] }>;
  camProfiles: Map<string, V2[]>;
}

export function createScene3DCache(report: ProjectReport): Scene3DCache {
  const cache: Scene3DCache = {
    spurProfiles: new Map(),
    rackProfiles: new Map(),
    camProfiles: new Map(),
  };
  const doc = report.data;
  const graph = report.graph;
  if (!doc || !graph) return cache;

  for (const t of doc.transmissions) {
    if (t.kind === "spur_pair") {
      const geom = report.transmissions?.spur.get(t.id);
      if (!geom) continue;
      const derived = report.derived?.transmissions.find(
        (d) => d.id === t.id && d.kind === "spur_pair",
      );
      const backlash = derived && derived.kind === "spur_pair" ? derived.backlash_circular : 0;
      try {
        cache.spurProfiles.set(t.id, [
          spurGearProfile(geom.gears[0], { backlash: backlash / 2 }),
          spurGearProfile(geom.gears[1], { backlash: backlash / 2 }),
        ]);
      } catch {
        // Fallback cilindri gestito in buildScene3D
      }
    } else if (t.kind === "rack_pinion") {
      const geom = report.transmissions?.rack.get(t.id);
      if (!geom) continue;
      const derived = report.derived?.transmissions.find(
        (d) => d.id === t.id && d.kind === "rack_pinion",
      );
      const backlash = derived && derived.kind === "rack_pinion" ? derived.backlash_circular : 0;
      const driverNode = graph.shafts.get(t.driver_shaft_id);
      const driverRatio = driverNode ? toNumber(driverNode.ratio) : 0;
      const period = graph.machinePeriodDeg ?? 360;
      const totalDisp = driverNode ? rackDisplacement(t, driverRatio, period) : 0;
      try {
        cache.rackProfiles.set(t.id, {
          pinion: spurGearProfile(geom.pinion, { backlash: backlash / 2 }),
          rack: rackProfile2D(geom, { backlash: backlash / 2, uCenter: -totalDisp / 2 }),
        });
      } catch {
        // Ignora se non generabile
      }
    }
  }

  for (const m of doc.mechanisms) {
    if (m.enabled && m.kind === "radial_cam") {
      cache.camProfiles.set(m.id, camProfile2D(m, 180).profile);
    }
  }

  return cache;
}

function geomSignature(key: string, g: ItemGeometry3D): string {
  const r = (x: number) => Math.round(x * 1e4);
  switch (g.type) {
    case "box":
      return `box:${r(g.size[0])}:${r(g.size[1])}:${r(g.size[2])}:${g.anchor ?? "center"}`;
    case "cylinder":
      return `cyl:${r(g.radius)}:${r(g.height)}`;
    case "frustum":
      return `fru:${r(g.radiusBottom)}:${r(g.radiusTop)}:${r(g.height)}`;
    case "plane":
      return `pln:${r(g.size[0])}:${r(g.size[1])}`;
    case "extrude":
      return `ext:${key}:${g.profile.length}:${r(g.depth)}:${r(g.profile[0]?.[0] ?? 0)}:${r(g.profile[0]?.[1] ?? 0)}`;
  }
}

export interface Scene3DOptions {
  /** Fattore di vista esplosa `0..1`. */
  explode?: number;
  /** Mostra volumi secondari (`safe_zone`, `forbidden_zones`, `exit_ports`). */
  showZones?: boolean;
  /** Spaziatura assiale tra livelli `layer` (mm). */
  layerStepMm?: number;
}

export interface Bounds3D {
  min: V3;
  max: V3;
  center: V3;
  radius: number;
}

const DEG2RAD = Math.PI / 180;
const LINK_DEPTH = 3;
const LINK_WIDTH = 4;
const CAM_DEPTH = 5;
const EXPLODE_AXIAL_MM = 28;
const EXPLODE_PART_MM = 36;

function rotateFrameAroundW(frame: RigidFrame3D, angleDeg: number): RigidFrame3D {
  const rad = angleDeg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = add(scale(frame.u, c), scale(frame.v, s));
  const v = cross(frame.w, u);
  return { origin: frame.origin, u, v, w: frame.w };
}

function shiftOrigin(frame: RigidFrame3D, delta: V3): RigidFrame3D {
  return { ...frame, origin: add(frame.origin, delta) };
}

function frameWithLocalW(base: RigidFrame3D, localAxis: V3): RigidFrame3D {
  const worldW =
    unit(
      add(
        scale(base.u, localAxis[0]),
        add(scale(base.v, localAxis[1]), scale(base.w, localAxis[2])),
      ),
    ) ?? base.w;
  const basis = orthonormalBasisFromW(worldW);
  return { origin: base.origin, ...basis };
}

/**
 * Costruisce tutti gli oggetti 3D del progetto all'angolo `thetaDeg` (gradi).
 */
export function buildScene3D(
  report: ProjectReport,
  thetaDeg: number,
  options: Scene3DOptions = {},
  cache?: Scene3DCache,
): SceneItem3D[] {
  const doc = report.data;
  const graph = report.graph;
  if (!doc || !graph) return [];

  const profCache = cache ?? createScene3DCache(report);
  const explode = Math.max(0, Math.min(1, options.explode ?? 0));
  const showZones = options.showZones ?? true;
  const layerStep = options.layerStepMm ?? DEFAULT_LAYER_STEP_MM;
  const rawItems: Omit<SceneItem3D, "geometryKey">[] = [];
  const items = rawItems;

  // 1. Zone del supporto (safe_zone, forbidden_zones, exit_ports)
  if (showZones) {
    const sz = doc.mount.safe_zone;
    items.push({
      key: "zone:safe",
      path: ["mount", "safe_zone"],
      category: "zone",
      secondary: true,
      frame: { origin: sz.min, u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] },
      geometry: {
        type: "box",
        anchor: "min_corner",
        size: [sz.max[0] - sz.min[0], sz.max[1] - sz.min[1], sz.max[2] - sz.min[2]],
      },
    });
    doc.mount.forbidden_zones.forEach((fz, i) => {
      items.push({
        key: `zone:forbidden:${fz.id}`,
        path: ["mount", "forbidden_zones", i],
        category: "zone",
        secondary: true,
        frame: { origin: fz.box.min, u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] },
        geometry: {
          type: "box",
          anchor: "min_corner",
          size: [
            fz.box.max[0] - fz.box.min[0],
            fz.box.max[1] - fz.box.min[1],
            fz.box.max[2] - fz.box.min[2],
          ],
        },
      });
    });
    doc.mount.exit_ports.forEach((ep, i) => {
      const w = unit(ep.axis) ?? ([0, 0, 1] as V3);
      const basis = orthonormalBasisFromW(w);
      items.push({
        key: `zone:port:${ep.id}`,
        path: ["mount", "exit_ports", i],
        category: "zone",
        secondary: true,
        frame: { origin: ep.position, ...basis },
        geometry:
          ep.shape === "cylinder"
            ? { type: "cylinder", radius: ep.radius, height: ep.length }
            : { type: "box", size: ep.size, anchor: "center" },
      });
    });
  }

  // 2. Alberi
  doc.shafts.forEach((s, i) => {
    const base = resolveAttachFrame(doc, graph, { shaft_id: s.id }, thetaDeg);
    if (!base) return;
    const mid = (s.span[0] + s.span[1]) / 2;
    const height = Math.max(0.5, s.span[1] - s.span[0]);
    items.push({
      key: `shaft:${s.id}`,
      path: ["shafts", i],
      category: "shaft",
      frame: shiftOrigin(base, scale(base.w, mid)),
      geometry: { type: "cylinder", radius: s.diameter / 2, height },
    });
  });

  // 3. Trasmissioni (spur_pair, bevel_pair_90, rack_pinion)
  doc.transmissions.forEach((t, i) => {
    const path: Path = ["transmissions", i];
    const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
    if (!driver) return;
    const driverNode = graph.shafts.get(driver.id);
    const driverRatio = driverNode ? toNumber(driverNode.ratio) : 0;
    const driverAngle = driverRatio * thetaDeg;

    if (t.kind === "spur_pair") {
      const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
      const geom = report.transmissions?.spur.get(t.id);
      const plane = driven ? spurPairPlane(t, driver, driven) : null;
      if (!driven || !geom || !plane) return;
      const drivenNode = graph.shafts.get(driven.id);
      const drivenAngle =
        (drivenNode ? toNumber(drivenNode.ratio) : 0) * thetaDeg * plane.drivenSense;
      const rest2 = 180 + 180 / geom.gears[1].teeth;

      const baseFrame: RigidFrame3D = {
        origin: add(plane.origin, scale(plane.axis, explode * EXPLODE_AXIAL_MM * 0.5)),
        u: plane.u,
        v: plane.v,
        w: plane.axis,
      };
      const c2 = add(baseFrame.origin, scale(plane.u, plane.shaftDistance));
      const cachedSpur = profCache.spurProfiles.get(t.id);
      if (cachedSpur) {
        const [p1, p2] = cachedSpur;
        items.push(
          {
            key: `tx:${t.id}:driver`,
            path,
            category: "transmission",
            frame: rotateFrameAroundW(baseFrame, driverAngle),
            geometry: { type: "extrude", profile: p1, depth: t.face_width },
          },
          {
            key: `tx:${t.id}:driven`,
            path,
            category: "transmission",
            frame: rotateFrameAroundW({ ...baseFrame, origin: c2 }, drivenAngle + rest2),
            geometry: { type: "extrude", profile: p2, depth: t.face_width },
          },
        );
      } else {
        // Profilo non generabile: fallback a cilindri di testa
        items.push(
          {
            key: `tx:${t.id}:driver`,
            path,
            category: "transmission",
            frame: baseFrame,
            geometry: { type: "cylinder", radius: geom.gears[0].tipRadius, height: t.face_width },
          },
          {
            key: `tx:${t.id}:driven`,
            path,
            category: "transmission",
            frame: { ...baseFrame, origin: c2 },
            geometry: { type: "cylinder", radius: geom.gears[1].tipRadius, height: t.face_width },
          },
        );
      }
      return;
    }

    if (t.kind === "bevel_pair_90") {
      const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
      const geom = report.transmissions?.bevel.get(t.id);
      const layout = driven ? bevelLayout(t, driver, driven) : null;
      const a1 = unit(driver.axis);
      const a2 = driven ? unit(driven.axis) : null;
      if (!driven || !geom || !layout?.ok || !a1 || !a2) return;
      const [g1, g2] = geom.gears;
      const scaleTop = Math.max(0.15, 1 - t.face_width / Math.max(geom.coneDistance, 1e-6));
      const drivenNode = graph.shafts.get(driven.id);
      const drivenAngle = (drivenNode ? toNumber(drivenNode.ratio) : 0) * thetaDeg;
      const apex = add(driver.position, scale(a1, layout.apexOnDriver));
      const driverFromApex = scale(a1, layout.driverSide);
      const drivenFromApex = scale(a2, layout.drivenSide);

      // Il tronco di cono si estende dal tallone verso il vertice (−fromApex).
      const addCone = (
        key: string,
        fromApex: V3,
        heelDist: number,
        tipR: number,
        pitchAngleDeg: number,
        angle: number,
      ) => {
        const towardApex = scale(fromApex, -1);
        const coneH = Math.max(1, t.face_width * Math.cos(pitchAngleDeg * DEG2RAD));
        const centerDist = heelDist - coneH / 2 + explode * EXPLODE_AXIAL_MM * 0.6;
        const origin = add(apex, scale(fromApex, centerDist));
        const basis = orthonormalBasisFromW(towardApex);
        items.push({
          key,
          path,
          category: "transmission",
          frame: rotateFrameAroundW({ origin, ...basis }, angle),
          geometry: {
            type: "frustum",
            radiusBottom: tipR,
            radiusTop: tipR * scaleTop,
            height: coneH,
          },
        });
      };

      addCone(
        `tx:${t.id}:driver`,
        driverFromApex,
        g1.heelDistance,
        g1.tipRadius,
        g1.pitchAngleDeg,
        driverAngle,
      );
      addCone(
        `tx:${t.id}:driven`,
        drivenFromApex,
        g2.heelDistance,
        g2.tipRadius,
        g2.pitchAngleDeg,
        drivenAngle,
      );
      return;
    }

    if (t.kind === "rack_pinion") {
      const geom = report.transmissions?.rack.get(t.id);
      if (!geom) return;
      const w = unit(driver.axis);
      const uRaw = unit(t.rack_direction);
      if (!w || !uRaw) return;
      const u = unit(sub(uRaw, scale(w, dot(uRaw, w))));
      if (!u) return;
      const v = cross(w, u);
      const disp = driverNode ? rackDisplacement(t, driverRatio, thetaDeg) : 0;
      const origin = add(
        add(driver.position, scale(w, t.axial_position)),
        scale(w, explode * EXPLODE_AXIAL_MM * 0.5),
      );
      const baseFrame: RigidFrame3D = { origin, u, v, w };
      const cachedRack = profCache.rackProfiles.get(t.id);
      if (cachedRack) {
        items.push(
          {
            key: `tx:${t.id}:pinion`,
            path,
            category: "transmission",
            frame: rotateFrameAroundW(baseFrame, driverAngle),
            geometry: { type: "extrude", profile: cachedRack.pinion, depth: t.face_width },
          },
          {
            key: `tx:${t.id}:rack`,
            path,
            category: "transmission",
            frame: shiftOrigin(
              baseFrame,
              add(scale(u, disp), scale(v, -explode * EXPLODE_AXIAL_MM * 0.4)),
            ),
            geometry: { type: "extrude", profile: cachedRack.rack, depth: t.face_width },
          },
        );
      }
    }
  });

  // 4. Meccanismi (tutti gli 8 tipi, con livelli `layer` lungo l'albero)
  doc.mechanisms.forEach((m, i) => {
    if (!m.enabled) return;
    const path: Path = ["mechanisms", i];
    const plane = mechanismPlane(doc, m);
    const phi = crankAngleDeg(graph, m, thetaDeg);
    if (!plane || phi === null) return;

    const layer = m.layer ?? 0;
    const layerShift = layer * layerStep + explode * (layer + 1) * EXPLODE_AXIAL_MM * 0.4;
    const planeFrame: RigidFrame3D = {
      origin: add(plane.origin, scale(plane.axis, layerShift)),
      u: plane.u,
      v: plane.v,
      w: plane.axis,
    };

    if (m.kind === "radial_cam") {
      const profile = profCache.camProfiles.get(m.id) ?? [];
      const pose = solveRadialCam(m, phi);
      items.push({
        key: `mech:${m.id}:cam`,
        path,
        category: "mechanism",
        frame: rotateFrameAroundW(planeFrame, phi),
        geometry: { type: "extrude", profile, depth: CAM_DEPTH },
      });
      if (pose.valid) {
        const fOrigin = frameToWorld(planeFrame, [pose.origin[0], pose.origin[1], 0]);
        if (m.follower.contact === "roller" && m.follower.roller_radius) {
          items.push({
            key: `mech:${m.id}:roller`,
            path,
            category: "mechanism",
            frame: { ...planeFrame, origin: fOrigin },
            geometry: { type: "cylinder", radius: m.follower.roller_radius, height: CAM_DEPTH },
          });
        }
        if (m.follower.motion === "oscillating") {
          addLink3D(items, `mech:${m.id}:arm`, path, planeFrame, m.follower.pivot, pose.origin);
          addGroundPivot3D(items, `mech:${m.id}:pivot`, path, planeFrame, m.follower.pivot);
        } else {
          const end2: V2 = [
            pose.origin[0] + pose.dir[0] * Math.max(m.base_radius * 0.8, 8),
            pose.origin[1] + pose.dir[1] * Math.max(m.base_radius * 0.8, 8),
          ];
          addLink3D(items, `mech:${m.id}:stem`, path, planeFrame, pose.origin, end2);
          const maxLift = Math.max(0, ...m.phases.map((ph) => ph.to_lift));
          const rr = m.follower.contact === "roller" ? (m.follower.roller_radius ?? 0) : 0;
          const s0 = m.base_radius + rr;
          addGuideRail3D(
            items,
            `mech:${m.id}:guide`,
            path,
            planeFrame,
            m.follower.direction,
            -(m.follower.offset ?? 0),
            s0 - 3,
            s0 + maxLift + Math.max(m.base_radius * 0.8, 8) + 3,
          );
        }
      }
      return;
    }

    if (m.kind === "multi_phase_wave") {
      const wp = solveWave(m, phi);
      const stagePlanar = waveStageAsPlanar(m);
      for (const seg of wp.segments) {
        const segFrame = shiftOrigin(
          planeFrame,
          scale(planeFrame.w, seg.axialOffset * (1 + explode * 0.5)),
        );
        addPlanar3D(items, `mech:${m.id}:s${seg.index}`, path, stagePlanar, seg.pose, segFrame);
      }
      return;
    }

    const pose = solvePlanar(m, phi);
    addPlanar3D(items, `mech:${m.id}`, path, m, pose, planeFrame);
  });

  // 5. Parti (proxy collocati ESCLUSIVAMENTE tramite partWorldFrame — D017!)
  doc.parts.forEach((p, i) => {
    const baseFrame = partWorldFrame(doc, graph, p, thetaDeg, { layerStepMm: layerStep });
    if (!baseFrame) return;
    const isMount = "mount" in p.attach;
    const explodeDelta: V3 = isMount
      ? [0, 0, -explode * EXPLODE_PART_MM * 0.5]
      : scale(baseFrame.w, explode * EXPLODE_PART_MM);
    const frame = shiftOrigin(baseFrame, explodeDelta);

    let finalFrame = frame;
    let geometry: ItemGeometry3D;
    if (p.proxy.shape === "box") {
      geometry = { type: "box", size: p.proxy.size, anchor: p.proxy.anchor };
    } else if (p.proxy.shape === "cylinder") {
      finalFrame = frameWithLocalW(frame, p.proxy.axis);
      geometry = { type: "cylinder", radius: p.proxy.radius, height: p.proxy.height };
    } else {
      finalFrame = frameWithLocalW(frame, p.proxy.normal);
      geometry = { type: "plane", size: p.proxy.size };
    }

    items.push({
      key: `part:${p.id}`,
      path: ["parts", i],
      category: isMount ? "mount" : "part",
      secondary: isMount,
      frame: finalFrame,
      geometry,
    });

    // Indicatore visivo di connessione attach → proxy quando la parte ha offset ≠ 0.
    const offsetLen = norm(p.proxy.offset);
    if (!isMount && offsetLen > 2) {
      const attachBase = resolveAttachFrame(doc, graph, p.attach, thetaDeg, {
        layerStepMm: layerStep,
      });
      if (attachBase) {
        const aPos = add(attachBase.origin, explodeDelta);
        const bPos = frame.origin;
        const mid: V3 = [(aPos[0] + bPos[0]) / 2, (aPos[1] + bPos[1]) / 2, (aPos[2] + bPos[2]) / 2];
        const linkFrame = frameWithLocalW({ ...attachBase, origin: mid }, p.proxy.offset);
        items.push({
          key: `part:${p.id}:link`,
          path: ["parts", i],
          category: "part",
          secondary: true,
          frame: linkFrame,
          geometry: { type: "cylinder", radius: 0.75, height: offsetLen },
        });
      }
    }
  });

  return rawItems.map((it) => ({ ...it, geometryKey: geomSignature(it.key, it.geometry) }));
}

function addLink3D(
  items: Omit<SceneItem3D, "geometryKey">[],
  key: string,
  path: Path,
  plane: RigidFrame3D,
  a: V2 | undefined,
  b: V2 | undefined,
): void {
  if (!a || !b) return;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return;
  const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const u2: V2 = [dx / len, dy / len];
  const u = add(scale(plane.u, u2[0]), scale(plane.v, u2[1]));
  const v = cross(plane.w, u);
  items.push({
    key,
    path,
    category: "mechanism",
    frame: { origin: frameToWorld(plane, [mid[0], mid[1], 0]), u, v, w: plane.w },
    geometry: {
      type: "box",
      size: [len + LINK_WIDTH * 0.6, LINK_WIDTH, LINK_DEPTH],
      anchor: "center",
    },
  });
}

/** Perno fisso a telaio (`ground_pivot` / `pivot`) come riferimento visivo secondario in 3D. */
function addGroundPivot3D(
  items: Omit<SceneItem3D, "geometryKey">[],
  key: string,
  path: Path,
  plane: RigidFrame3D,
  pt: V2,
): void {
  items.push({
    key,
    path,
    category: "mechanism",
    secondary: true,
    frame: { ...plane, origin: frameToWorld(plane, [pt[0], pt[1], 0]) },
    geometry: { type: "cylinder", radius: 2.2, height: LINK_DEPTH + 4 },
  });
}

/** Guida rettilinea fissa (binario) lungo `dir2D` con offset perpendicolare `perpOffset` (`+v_dir`). */
function addGuideRail3D(
  items: Omit<SceneItem3D, "geometryKey">[],
  key: string,
  path: Path,
  plane: RigidFrame3D,
  dir2D: V2,
  perpOffset: number,
  sMin: number,
  sMax: number,
): void {
  const len = sMax - sMin;
  if (!Number.isFinite(len) || len < 1) return;
  const dLen = Math.hypot(dir2D[0], dir2D[1]) || 1;
  const du = dir2D[0] / dLen;
  const dv = dir2D[1] / dLen;
  const u = add(scale(plane.u, du), scale(plane.v, dv));
  const v = cross(plane.w, u);
  const sMid = (sMin + sMax) / 2;
  const center2D: V2 = [du * sMid - dv * perpOffset, dv * sMid + du * perpOffset];
  items.push({
    key,
    path,
    category: "mechanism",
    secondary: true,
    frame: { origin: frameToWorld(plane, [center2D[0], center2D[1], 0]), u, v, w: plane.w },
    geometry: { type: "box", size: [len, 2.2, 2.2], anchor: "center" },
  });
}

function addPlanar3D(
  items: Omit<SceneItem3D, "geometryKey">[],
  prefix: string,
  path: Path,
  m: PlanarMechanism,
  pose: PlanarPose,
  plane: RigidFrame3D,
): void {
  const O: V2 = [0, 0];
  const p = pose.points;
  if (!pose.closed) {
    addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
    return;
  }
  switch (m.kind) {
    case "crank_direct":
      addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
      break;
    case "eccentric":
      if (p.A) {
        items.push({
          key: `${prefix}:collar`,
          path,
          category: "mechanism",
          frame: { ...plane, origin: frameToWorld(plane, [p.A[0], p.A[1], 0]) },
          geometry: { type: "cylinder", radius: m.collar_radius, height: LINK_DEPTH },
        });
      }
      if (p.F) {
        const dLen = Math.hypot(m.direction[0], m.direction[1]) || 1;
        const du = m.direction[0] / dLen;
        const dv = m.direction[1] / dLen;
        const u = add(scale(plane.u, du), scale(plane.v, dv));
        const v = cross(plane.w, u);
        items.push({
          key: `${prefix}:follower`,
          path,
          category: "mechanism",
          frame: { origin: frameToWorld(plane, [p.F[0], p.F[1], 0]), u, v, w: plane.w },
          geometry: {
            type: "box",
            size: [LINK_WIDTH, m.collar_radius * 1.4, LINK_DEPTH],
            anchor: "center",
          },
        });
      }
      addGuideRail3D(
        items,
        `${prefix}:guide`,
        path,
        plane,
        m.direction,
        0,
        -m.eccentricity - 5,
        m.eccentricity + 5,
      );
      break;
    case "scotch_yoke":
      addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
      if (p.F) {
        const dLen = Math.hypot(m.direction[0], m.direction[1]) || 1;
        const du = m.direction[0] / dLen;
        const dv = m.direction[1] / dLen;
        const u = add(scale(plane.u, du), scale(plane.v, dv));
        const v = cross(plane.w, u);
        items.push({
          key: `${prefix}:yoke`,
          path,
          category: "mechanism",
          frame: { origin: frameToWorld(plane, [p.F[0], p.F[1], 0]), u, v, w: plane.w },
          geometry: {
            type: "box",
            size: [LINK_WIDTH, m.crank_radius * 2.2, LINK_DEPTH],
            anchor: "center",
          },
        });
      }
      addGuideRail3D(
        items,
        `${prefix}:guide`,
        path,
        plane,
        m.direction,
        0,
        -m.crank_radius - 5,
        m.crank_radius + 5,
      );
      break;
    case "slider_crank":
      addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
      addLink3D(items, `${prefix}:rod`, path, plane, p.A, p.B);
      if (p.B) {
        items.push({
          key: `${prefix}:slider`,
          path,
          category: "mechanism",
          frame: { ...plane, origin: frameToWorld(plane, [p.B[0], p.B[1], 0]) },
          geometry: {
            type: "box",
            size: [Math.max(m.crank * 0.8, 4), Math.max(m.crank * 0.5, 4), LINK_DEPTH + 1],
            anchor: "center",
          },
        });
      }
      {
        const sMin = Math.sqrt(
          Math.max(0, (m.rod - m.crank) ** 2 - m.guide_offset * m.guide_offset),
        );
        const sMax = Math.sqrt(
          Math.max(0, (m.rod + m.crank) ** 2 - m.guide_offset * m.guide_offset),
        );
        addGuideRail3D(
          items,
          `${prefix}:guide`,
          path,
          plane,
          m.direction,
          m.guide_offset,
          sMin - 4,
          sMax + 4,
        );
      }
      break;
    case "slotted_lever":
      addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
      addLink3D(items, `${prefix}:lever`, path, plane, p.P, p.L);
      addGroundPivot3D(items, `${prefix}:pivot`, path, plane, m.lever_pivot);
      break;
    case "four_bar":
      addLink3D(items, `${prefix}:crank`, path, plane, O, p.A);
      addLink3D(items, `${prefix}:coupler`, path, plane, p.A, p.B);
      addLink3D(items, `${prefix}:rocker`, path, plane, p.G, p.B);
      addGroundPivot3D(items, `${prefix}:pivot`, path, plane, m.ground_pivot);
      if (p.P) addLink3D(items, `${prefix}:cpoint`, path, plane, p.A, p.P);
      break;
  }
}

/** Calcola l'ingombro 3D complessivo di una lista di oggetti (per inquadratura Home). */
export function sceneBounds3D(items: readonly SceneItem3D[]): Bounds3D {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const grow = (pt: V3, r = 0) => {
    minX = Math.min(minX, pt[0] - r);
    minY = Math.min(minY, pt[1] - r);
    minZ = Math.min(minZ, pt[2] - r);
    maxX = Math.max(maxX, pt[0] + r);
    maxY = Math.max(maxY, pt[1] + r);
    maxZ = Math.max(maxZ, pt[2] + r);
  };

  for (const item of items) {
    const g = item.geometry;
    if (g.type === "box") {
      const [sx, sy, sz] = g.size;
      const xs = g.anchor === "min_corner" ? [0, sx] : [-sx / 2, sx / 2];
      const ys = g.anchor === "min_corner" ? [0, sy] : [-sy / 2, sy / 2];
      const zs = g.anchor === "min_corner" ? [0, sz] : [-sz / 2, sz / 2];
      for (const x of xs)
        for (const y of ys) for (const z of zs) grow(frameToWorld(item.frame, [x, y, z]));
    } else if (g.type === "cylinder") {
      const r = Math.hypot(g.radius, g.height / 2);
      grow(item.frame.origin, r);
    } else if (g.type === "frustum") {
      const r = Math.hypot(Math.max(g.radiusBottom, g.radiusTop), g.height / 2);
      grow(item.frame.origin, r);
    } else if (g.type === "extrude") {
      const halfD = g.depth / 2;
      for (const pt of g.profile) {
        grow(frameToWorld(item.frame, [pt[0], pt[1], -halfD]));
        grow(frameToWorld(item.frame, [pt[0], pt[1], halfD]));
      }
    } else {
      const r = Math.hypot(g.size[0], g.size[1]) / 2;
      grow(item.frame.origin, r);
    }
  }

  if (!Number.isFinite(minX)) {
    return { min: [-50, -50, -50], max: [50, 50, 50], center: [0, 0, 0], radius: 80 };
  }
  const center: V3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const radius = Math.max(10, norm([maxX - minX, maxY - minY, maxZ - minZ]) / 2);
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], center, radius };
}

/**
 * Calcola le due generatrici di silhouette in coordinate locali (asse Z = asse del solido)
 * per cilindri e tronchi di cono in proiezione ortografica (docs/architecture.md §4).
 * Restituisce un array piatto di 12 coordinate `[x1a,y1a,z1a, x1b,y1b,z1b, x2a,...]`
 * oppure `[]` se la vista è coassiale o interna al cono.
 */
export function curvedSilhouetteLocalSegments(
  geometry: ItemGeometry3D,
  frame: RigidFrame3D,
  viewDirWorld: V3,
): number[] {
  let rBottom: number;
  let rTop: number;
  let height: number;
  if (geometry.type === "cylinder") {
    rBottom = geometry.radius;
    rTop = geometry.radius;
    height = geometry.height;
  } else if (geometry.type === "frustum") {
    rBottom = geometry.radiusBottom;
    rTop = geometry.radiusTop;
    height = geometry.height;
  } else {
    return [];
  }
  if (height <= 1e-6) return [];

  const dx = dot(viewDirWorld, frame.u);
  const dy = dot(viewDirWorld, frame.v);
  const dz = dot(viewDirWorld, frame.w);
  const rho = Math.hypot(dx, dy);
  if (rho < 1e-5) return [];

  const vx = dx / rho;
  const vy = dy / rho;
  const c = (-dz * (rBottom - rTop)) / (height * rho);
  if (Math.abs(c) >= 1 - 1e-6) return [];

  const s = Math.sqrt(1 - c * c);
  const nx1 = vx * c - vy * s;
  const ny1 = vy * c + vx * s;
  const nx2 = vx * c + vy * s;
  const ny2 = vy * c - vx * s;
  const hz = height / 2;

  return [
    nx1 * rBottom,
    ny1 * rBottom,
    -hz,
    nx1 * rTop,
    ny1 * rTop,
    hz,
    nx2 * rBottom,
    ny2 * rBottom,
    -hz,
    nx2 * rTop,
    ny2 * rTop,
    hz,
  ];
}

/**
 * Massimo di `p · d` sui punti di un elemento (funzione di supporto), con la forma esatta
 * di cilindri e tronchi di cono: serve a inquadrare la scena senza il margine della sfera
 * circoscritta. Convenzioni come in `LineArtObject`: asse dei solidi di rivoluzione = `w`,
 * centrati sull'origine, base del tronco a −h/2; estrusi centrati sullo spessore.
 */
function itemSupport(item: SceneItem3D, d: V3): number {
  const g = item.geometry;
  const f = item.frame;
  const o = dot(f.origin, d);
  switch (g.type) {
    case "box": {
      const [sx, sy, sz] = g.size;
      // Supporto di [0, s]·k (ancora al vertice minimo) oppure di [−s/2, s/2]·k (centrato).
      const minCorner = g.anchor === "min_corner";
      const span = (s: number, k: number) => (minCorner ? Math.max(0, s * k) : Math.abs(s * k) / 2);
      return o + span(sx, dot(f.u, d)) + span(sy, dot(f.v, d)) + span(sz, dot(f.w, d));
    }
    case "cylinder":
    case "frustum": {
      const rB = g.type === "cylinder" ? g.radius : g.radiusBottom;
      const rT = g.type === "cylinder" ? g.radius : g.radiusTop;
      const dw = dot(f.w, d);
      const radial = Math.sqrt(Math.max(0, 1 - dw * dw));
      const hz = g.height / 2;
      return o + Math.max(hz * dw + rT * radial, -hz * dw + rB * radial);
    }
    case "extrude": {
      const du = dot(f.u, d);
      const dv = dot(f.v, d);
      const halfDepth = (Math.abs(dot(f.w, d)) * g.depth) / 2;
      let best = Number.NEGATIVE_INFINITY;
      for (const pt of g.profile) best = Math.max(best, pt[0] * du + pt[1] * dv);
      return Number.isFinite(best) ? o + best + halfDepth : o;
    }
    case "plane":
      return o + (Math.abs(dot(f.u, d)) * g.size[0]) / 2 + (Math.abs(dot(f.v, d)) * g.size[1]) / 2;
  }
}

export interface ViewFit {
  /** Punto da guardare: centro dell'ingombro proiettato sullo schermo. */
  target: V3;
  /** Ingombro proiettato in mm lungo l'asse orizzontale e verticale della camera. */
  width: number;
  height: number;
}

/**
 * Ingombro esatto della scena vista in proiezione ortografica lungo `viewDir`
 * (direzione in cui guarda la camera) con `upHint` come alto del mondo.
 */
export function fitView(items: readonly SceneItem3D[], viewDir: V3, upHint: V3): ViewFit {
  const forward = unit(viewDir) ?? ([0, 0, -1] as const);
  // Se la vista è parallela all'alto del mondo si ripiega su +Y come riferimento.
  const right = unit(cross(forward, upHint)) ?? unit(cross(forward, [0, 1, 0])) ?? [1, 0, 0];
  const up = cross(right, forward);
  const axes = [right, up, forward] as const;
  const lo = [0, 0, 0];
  const hi = [0, 0, 0];
  const visible = items.filter((it) => it.frame.origin.every(Number.isFinite));
  if (visible.length === 0) return { target: [0, 0, 0], width: 100, height: 100 };
  axes.forEach((a, i) => {
    let mx = Number.NEGATIVE_INFINITY;
    let mn = Number.POSITIVE_INFINITY;
    const neg = scale(a, -1);
    for (const it of visible) {
      mx = Math.max(mx, itemSupport(it, a));
      mn = Math.min(mn, -itemSupport(it, neg));
    }
    lo[i] = mn;
    hi[i] = mx;
  });
  const c = (i: number) => ((lo[i] ?? 0) + (hi[i] ?? 0)) / 2;
  const target = add(add(scale(right, c(0)), scale(up, c(1))), scale(forward, c(2)));
  return {
    target,
    width: Math.max(1, (hi[0] ?? 0) - (lo[0] ?? 0)),
    height: Math.max(1, (hi[1] ?? 0) - (lo[1] ?? 0)),
  };
}

/** Margine per lato dell'inquadratura Home (frazione del lato del canvas). */
export const HOME_FIT_MARGIN = 0.08;

/** Zoom ortografico (px per mm) che fa stare `fit` nel canvas con il margine per lato. */
export function fitZoom(fit: ViewFit, widthPx: number, heightPx: number): number {
  const usable = 1 - 2 * HOME_FIT_MARGIN;
  return Math.max(0.05, Math.min((widthPx * usable) / fit.width, (heightPx * usable) / fit.height));
}
