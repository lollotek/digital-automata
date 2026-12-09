/**
 * Costruzione degli inviluppi semplificati 3D (OBB e cilindri orientati) per:
 * - supporto (`mountBox`, `safe_zone`, lastre parete `wallSlabs`, `exit_ports`, `forbidden_zones`);
 * - alberi, trasmissioni (ingranaggi = cilindro di testa, coppie in presa escluse tra loro),
 *   meccanismi planari/camme/onde e parti (collocate ESCLUSIVAMENTE tramite `partWorldFrame`, D017).
 */
import type { Automa, Part } from "@da/schema";
import { solveRadialCam } from "../cams/profile";
import { bevelLayout, spurPairPlane } from "../gears/layout";
import { rackDisplacement } from "../gears/rack";
import type { KinematicGraph } from "../graph";
import { crankAngleDeg } from "../mechanisms/analyze";
import { mechanismPlane, type V2 } from "../mechanisms/plane";
import { type PlanarMechanism, type PlanarPose, solvePlanar } from "../mechanisms/solvers";
import { solveWave, waveStageAsPlanar } from "../mechanisms/wave";
import {
  DEFAULT_LAYER_STEP_MM,
  frameToWorld,
  orthonormalBasisFromW,
  type PartAttach,
  partWorldFrame,
  type RigidFrame3D,
} from "../pose3d";
import { toNumber } from "../rational";
import type { TransmissionAnalysis } from "../transmissions";
import { add, cross, dot, scale, sub, unit, type V3 } from "../vec";
import { type Aabb3D, type Envelope3D, makeCylinder, makeObb } from "./primitives";

const DEG2RAD = Math.PI / 180;
const LINK_WIDTH = 4;
const LINK_DEPTH = 3;
const CAM_DEPTH = 5;
const PLANE_PROXY_THICKNESS = 0.2;

export interface ExitPortEnvelope {
  readonly id: string;
  readonly index: number;
  readonly mode: "boolean_subtract" | "translucent";
  readonly envelope: Envelope3D;
}

export interface ForbiddenZoneBox {
  readonly id: string;
  readonly index: number;
  readonly box: Aabb3D;
}

export interface MountGeometry {
  readonly mountBox: Aabb3D;
  readonly safeZone: Aabb3D;
  /** Decomposizione di `mountBox \ safeZone` in fino a 6 lastre AABB. */
  readonly wallSlabs: readonly Aabb3D[];
  /**
   * Per ogni lastra di `wallSlabs` (stesso indice), lo strato esterno di materiale che un
   * componente può attraversare solo dentro un `exit_port`: spesso `mount.panels.thickness`
   * se i pannelli sono definiti, altrimenti l'intera lastra. L'intercapedine tra pannello e
   * `safe_zone` è spazio vuoto e non richiede corridoi.
   */
  readonly wallSkins: readonly Aabb3D[];
  readonly exitPorts: readonly ExitPortEnvelope[];
  readonly forbiddenZones: readonly ForbiddenZoneBox[];
}

export type BodyCategory = "shaft" | "transmission" | "mechanism" | "part";

export interface CollisionBody {
  /** Chiave univoca dell'inviluppo (es. `part:part_head`, `tx:gear_1:driver`). */
  readonly key: string;
  /** ID dell'elemento in `automa.json` (es. `part_head`, `gear_1`). */
  readonly id: string;
  /** Percorso JSON dell'elemento (es. `parts[0]`, `transmissions[0]`). */
  readonly path: string;
  readonly category: BodyCategory;
  readonly placement: "internal" | "external" | "mount";
  /** `true` se la posa non dipende da `θ` (alberi, ingranaggi cilindrici/conici, parti su mount). */
  readonly isStatic: boolean;
  /** Raggio caratteristico (mm) per stimare spostamenti rotazionali nel campionamento adattivo. */
  readonly charRadius: number;
  /** Relazioni cinematiche per escludere coppie collegate / in presa. */
  readonly meshPairId?: string;
  readonly mechanismId?: string;
  readonly transmissionId?: string;
  readonly shaftIds?: readonly string[];
  /** Chiave canonica dell'`attach` per le `parts` (due parti sullo stesso attach si muovono insieme). */
  readonly attachKey?: string;
  readonly envelope: Envelope3D;
}

export function attachKeyOf(attach: PartAttach): string {
  if ("mount" in attach) return "mount";
  if ("shaft_id" in attach) return `shaft:${attach.shaft_id}`;
  if ("transmission_id" in attach) return `tx:${attach.transmission_id}:${attach.member}`;
  return `mech:${attach.mechanism_id}:${attach.member}`;
}

/** Costruisce `mountBox`, `safe_zone`, lastre del guscio (`wallSlabs`), `exit_ports` e `forbidden_zones`. */
export function buildMountGeometry(doc: Automa): MountGeometry {
  const [sx, sy, sz] = doc.mount.size;
  const mountBox: Aabb3D =
    doc.mount.kind === "pedestal"
      ? { min: [-sx / 2, -sy / 2, 0], max: [sx / 2, sy / 2, sz] }
      : { min: [-sx / 2, 0, -sz / 2], max: [sx / 2, sy, sz / 2] };

  const safeZone: Aabb3D = {
    min: [...doc.mount.safe_zone.min],
    max: [...doc.mount.safe_zone.max],
  };

  // Decomposizione esatta di mountBox \ safeZone in 6 lastre AABB disgiunte (spessore > 1e-6).
  const wallSlabs: Aabb3D[] = [];
  const wallSkins: Aabb3D[] = [];
  const skinThickness = doc.mount.panels?.thickness ?? Infinity;
  /** `axis` e `side` indicano la faccia esterna della lastra (normale uscente). */
  const pushSlab = (min: V3, max: V3, axis: 0 | 1 | 2, side: -1 | 1) => {
    if (max[0] - min[0] > 1e-6 && max[1] - min[1] > 1e-6 && max[2] - min[2] > 1e-6) {
      wallSlabs.push({ min, max });
      const skinMin: [number, number, number] = [min[0], min[1], min[2]];
      const skinMax: [number, number, number] = [max[0], max[1], max[2]];
      if (side < 0) skinMax[axis] = Math.min(max[axis], min[axis] + skinThickness);
      else skinMin[axis] = Math.max(min[axis], max[axis] - skinThickness);
      wallSkins.push({ min: skinMin, max: skinMax });
    }
  };
  const mMin = mountBox.min;
  const mMax = mountBox.max;
  const sMin: V3 = [
    Math.max(mMin[0], safeZone.min[0]),
    Math.max(mMin[1], safeZone.min[1]),
    Math.max(mMin[2], safeZone.min[2]),
  ];
  const sMax: V3 = [
    Math.min(mMax[0], safeZone.max[0]),
    Math.min(mMax[1], safeZone.max[1]),
    Math.min(mMax[2], safeZone.max[2]),
  ];
  // Pareti -X e +X (coprono tutta Y e Z)
  pushSlab([mMin[0], mMin[1], mMin[2]], [sMin[0], mMax[1], mMax[2]], 0, -1);
  pushSlab([sMax[0], mMin[1], mMin[2]], [mMax[0], mMax[1], mMax[2]], 0, 1);
  // Pareti -Y e +Y (tra sMin.x e sMax.x, coprono tutta Z)
  pushSlab([sMin[0], mMin[1], mMin[2]], [sMax[0], sMin[1], mMax[2]], 1, -1);
  pushSlab([sMin[0], sMax[1], mMin[2]], [sMax[0], mMax[1], mMax[2]], 1, 1);
  // Pareti -Z e +Z (tra sMin.xy e sMax.xy)
  pushSlab([sMin[0], sMin[1], mMin[2]], [sMax[0], sMax[1], sMin[2]], 2, -1);
  pushSlab([sMin[0], sMin[1], sMax[2]], [sMax[0], sMax[1], mMax[2]], 2, 1);

  const exitPorts: ExitPortEnvelope[] = doc.mount.exit_ports.map((ep, index) => {
    const w = unit(ep.axis) ?? ([0, 0, 1] as V3);
    const basis = orthonormalBasisFromW(w);
    const envelope: Envelope3D =
      ep.shape === "cylinder"
        ? makeCylinder(ep.position, w, ep.radius, ep.length / 2)
        : makeObb(
            ep.position,
            [basis.u, basis.v, basis.w],
            [ep.size[0] / 2, ep.size[1] / 2, ep.size[2] / 2],
          );
    return { id: ep.id, index, mode: ep.mode, envelope };
  });

  const forbiddenZones: ForbiddenZoneBox[] = doc.mount.forbidden_zones.map((fz, index) => ({
    id: fz.id,
    index,
    box: { min: [...fz.box.min], max: [...fz.box.max] },
  }));

  return { mountBox, safeZone, wallSlabs, wallSkins, exitPorts, forbiddenZones };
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

function partEnvelope(
  frame: RigidFrame3D,
  part: Part,
): { envelope: Envelope3D; charRadius: number } {
  const proxy = part.proxy;
  if (proxy.shape === "box") {
    const [sx, sy, sz] = proxy.size;
    const center =
      proxy.anchor === "min_corner" ? frameToWorld(frame, [sx / 2, sy / 2, sz / 2]) : frame.origin;
    const env = makeObb(center, [frame.u, frame.v, frame.w], [sx / 2, sy / 2, sz / 2]);
    return { envelope: env, charRadius: Math.hypot(sx, sy, sz) / 2 };
  }
  if (proxy.shape === "cylinder") {
    const oriented = frameWithLocalW(frame, proxy.axis);
    const env = makeCylinder(oriented.origin, oriented.w, proxy.radius, proxy.height / 2);
    return { envelope: env, charRadius: Math.hypot(proxy.radius, proxy.height / 2) };
  }
  // plane
  const oriented = frameWithLocalW(frame, proxy.normal);
  const [sw, sh] = proxy.size;
  const env = makeObb(
    oriented.origin,
    [oriented.u, oriented.v, oriented.w],
    [sw / 2, sh / 2, PLANE_PROXY_THICKNESS / 2],
  );
  return { envelope: env, charRadius: Math.hypot(sw, sh) / 2 };
}

function addLinkEnvelope(
  out: CollisionBody[],
  key: string,
  id: string,
  path: string,
  placement: "internal" | "external" | "mount",
  shaftId: string,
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
  const center = frameToWorld(plane, [mid[0], mid[1], 0]);
  const hx = (len + LINK_WIDTH * 0.6) / 2;
  out.push({
    key,
    id,
    path,
    category: "mechanism",
    placement,
    isStatic: false,
    charRadius: Math.hypot(hx, LINK_WIDTH / 2),
    mechanismId: id,
    shaftIds: [shaftId],
    envelope: makeObb(center, [u, v, plane.w], [hx, LINK_WIDTH / 2, LINK_DEPTH / 2]),
  });
}

function addPlanarEnvelopes(
  out: CollisionBody[],
  prefix: string,
  id: string,
  path: string,
  placement: "internal" | "external" | "mount",
  shaftId: string,
  m: PlanarMechanism,
  pose: PlanarPose,
  plane: RigidFrame3D,
): void {
  const O: V2 = [0, 0];
  const p = pose.points;
  if (!pose.closed) {
    addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
    return;
  }
  switch (m.kind) {
    case "crank_direct":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
      break;
    case "eccentric":
      if (p.A) {
        out.push({
          key: `${prefix}:collar`,
          id,
          path,
          category: "mechanism",
          placement,
          isStatic: false,
          charRadius: m.collar_radius,
          mechanismId: id,
          shaftIds: [shaftId],
          envelope: makeCylinder(
            frameToWorld(plane, [p.A[0], p.A[1], 0]),
            plane.w,
            m.collar_radius,
            LINK_DEPTH / 2,
          ),
        });
      }
      break;
    case "scotch_yoke":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
      if (p.F) {
        const dLen = Math.hypot(m.direction[0], m.direction[1]) || 1;
        const du = m.direction[0] / dLen;
        const dv = m.direction[1] / dLen;
        const u = add(scale(plane.u, du), scale(plane.v, dv));
        const v = cross(plane.w, u);
        out.push({
          key: `${prefix}:yoke`,
          id,
          path,
          category: "mechanism",
          placement,
          isStatic: false,
          charRadius: m.crank_radius * 1.1,
          mechanismId: id,
          shaftIds: [shaftId],
          envelope: makeObb(
            frameToWorld(plane, [p.F[0], p.F[1], 0]),
            [u, v, plane.w],
            [LINK_WIDTH / 2, m.crank_radius * 1.1, LINK_DEPTH / 2],
          ),
        });
      }
      break;
    case "slider_crank":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
      addLinkEnvelope(out, `${prefix}:rod`, id, path, placement, shaftId, plane, p.A, p.B);
      if (p.B) {
        const sx = Math.max(m.crank * 0.8, 4);
        const sy = Math.max(m.crank * 0.5, 4);
        out.push({
          key: `${prefix}:slider`,
          id,
          path,
          category: "mechanism",
          placement,
          isStatic: false,
          charRadius: Math.hypot(sx, sy) / 2,
          mechanismId: id,
          shaftIds: [shaftId],
          envelope: makeObb(
            frameToWorld(plane, [p.B[0], p.B[1], 0]),
            [plane.u, plane.v, plane.w],
            [sx / 2, sy / 2, (LINK_DEPTH + 1) / 2],
          ),
        });
      }
      break;
    case "slotted_lever":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
      addLinkEnvelope(out, `${prefix}:lever`, id, path, placement, shaftId, plane, p.P, p.L);
      break;
    case "four_bar":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, shaftId, plane, O, p.A);
      addLinkEnvelope(out, `${prefix}:coupler`, id, path, placement, shaftId, plane, p.A, p.B);
      addLinkEnvelope(out, `${prefix}:rocker`, id, path, placement, shaftId, plane, p.G, p.B);
      if (p.P) {
        addLinkEnvelope(out, `${prefix}:cpoint`, id, path, placement, shaftId, plane, p.A, p.P);
      }
      break;
  }
}

/**
 * Raccoglie tutti gli inviluppi semplificati 3D del progetto all'angolo `thetaDeg`.
 */
export function collectEnvelopesAt(
  doc: Automa,
  graph: KinematicGraph,
  transmissions: TransmissionAnalysis,
  thetaDeg: number,
  layerStepMm = DEFAULT_LAYER_STEP_MM,
): CollisionBody[] {
  const out: CollisionBody[] = [];

  // 1. Alberi (statici)
  doc.shafts.forEach((s, i) => {
    const ax = unit(s.axis);
    if (!ax) return;
    const mid = (s.span[0] + s.span[1]) / 2;
    const halfH = Math.max(0.25, (s.span[1] - s.span[0]) / 2);
    const center = add(s.position, scale(ax, mid));
    out.push({
      key: `shaft:${s.id}`,
      id: s.id,
      path: `shafts[${i}]`,
      category: "shaft",
      placement: s.placement,
      isStatic: true,
      charRadius: s.diameter / 2,
      shaftIds: [s.id],
      envelope: makeCylinder(center, ax, s.diameter / 2, halfH),
    });
  });

  // 2. Trasmissioni (ingranaggi = cilindro di testa; coppie in presa marcate con stesso meshPairId)
  doc.transmissions.forEach((t, i) => {
    const path = `transmissions[${i}]`;
    const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
    if (!driver) return;

    if (t.kind === "spur_pair") {
      const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
      const geom = transmissions.spur.get(t.id);
      const plane = driven ? spurPairPlane(t, driver, driven) : null;
      if (!driven || !geom || !plane) return;
      const c1 = plane.origin;
      const c2 = add(plane.origin, scale(plane.u, plane.shaftDistance));
      out.push(
        {
          key: `tx:${t.id}:driver`,
          id: t.id,
          path,
          category: "transmission",
          placement: driver.placement,
          isStatic: true,
          charRadius: geom.gears[0].tipRadius,
          meshPairId: t.id,
          transmissionId: t.id,
          shaftIds: [driver.id],
          envelope: makeCylinder(c1, plane.axis, geom.gears[0].tipRadius, t.face_width / 2),
        },
        {
          key: `tx:${t.id}:driven`,
          id: t.id,
          path,
          category: "transmission",
          placement: driven.placement,
          isStatic: true,
          charRadius: geom.gears[1].tipRadius,
          meshPairId: t.id,
          transmissionId: t.id,
          shaftIds: [driven.id],
          envelope: makeCylinder(c2, plane.axis, geom.gears[1].tipRadius, t.face_width / 2),
        },
      );
      return;
    }

    if (t.kind === "bevel_pair_90") {
      const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
      const geom = transmissions.bevel.get(t.id);
      const layout = driven ? bevelLayout(t, driver, driven) : null;
      const a1 = unit(driver.axis);
      const a2 = driven ? unit(driven.axis) : null;
      if (!driven || !geom || !layout?.ok || !a1 || !a2) return;
      if (t.face_width >= geom.coneDistance) return;
      const [g1, g2] = geom.gears;
      const apex = add(driver.position, scale(a1, layout.apexOnDriver));
      const addConeEnv = (
        suffix: string,
        fromApex: V3,
        heelDist: number,
        tipR: number,
        pitchAngleDeg: number,
        shaftId: string,
        placement: "internal" | "external" | "mount",
      ) => {
        const coneH = Math.max(1, t.face_width * Math.cos(pitchAngleDeg * DEG2RAD));
        const centerDist = heelDist - coneH / 2;
        const origin = add(apex, scale(fromApex, centerDist));
        out.push({
          key: `tx:${t.id}:${suffix}`,
          id: t.id,
          path,
          category: "transmission",
          placement,
          isStatic: true,
          charRadius: tipR,
          meshPairId: t.id,
          transmissionId: t.id,
          shaftIds: [shaftId],
          envelope: makeCylinder(origin, fromApex, tipR, coneH / 2),
        });
      };
      addConeEnv(
        "driver",
        scale(a1, layout.driverSide),
        g1.heelDistance,
        g1.tipRadius,
        g1.pitchAngleDeg,
        driver.id,
        driver.placement,
      );
      addConeEnv(
        "driven",
        scale(a2, layout.drivenSide),
        g2.heelDistance,
        g2.tipRadius,
        g2.pitchAngleDeg,
        driven.id,
        driven.placement,
      );
      return;
    }

    if (t.kind === "rack_pinion") {
      const geom = transmissions.rack.get(t.id);
      const w = unit(driver.axis);
      const uRaw = unit(t.rack_direction);
      if (!geom || !w || !uRaw) return;
      const u = unit(sub(uRaw, scale(w, dot(uRaw, w))));
      if (!u) return;
      const v = cross(w, u);
      const driverNode = graph.shafts.get(driver.id);
      const driverRatio = driverNode ? toNumber(driverNode.ratio) : 0;
      const period = graph.machinePeriodDeg ?? 360;
      const totalDisp = driverNode ? rackDisplacement(t, driverRatio, period) : 0;
      const disp = driverNode ? rackDisplacement(t, driverRatio, thetaDeg) : 0;
      const p0 = add(driver.position, scale(w, t.axial_position));
      const rackThick = 3.25 * t.module;
      const uCenter = -totalDisp / 2 + disp;
      const rackCenter = add(
        p0,
        add(scale(u, uCenter), scale(v, -(geom.pitchLineDistance + rackThick / 2 - t.module))),
      );
      out.push(
        {
          key: `tx:${t.id}:pinion`,
          id: t.id,
          path,
          category: "transmission",
          placement: driver.placement,
          isStatic: true,
          charRadius: geom.pinion.tipRadius,
          meshPairId: t.id,
          transmissionId: t.id,
          shaftIds: [driver.id],
          envelope: makeCylinder(p0, w, geom.pinion.tipRadius, t.face_width / 2),
        },
        {
          key: `tx:${t.id}:rack`,
          id: t.id,
          path,
          category: "transmission",
          placement: driver.placement,
          isStatic: false,
          charRadius: t.rack_length / 2,
          meshPairId: t.id,
          transmissionId: t.id,
          shaftIds: [driver.id],
          envelope: makeObb(
            rackCenter,
            [u, v, w],
            [t.rack_length / 2, rackThick / 2, t.face_width / 2],
          ),
        },
      );
    }
  });

  // 3. Meccanismi attivi
  doc.mechanisms.forEach((m, i) => {
    if (!m.enabled) return;
    const path = `mechanisms[${i}]`;
    const plane = mechanismPlane(doc, m);
    const phi = crankAngleDeg(graph, m, thetaDeg);
    if (!plane || phi === null) return;
    const layerOffset = (m.layer ?? 0) * layerStepMm;
    const planeFrame: RigidFrame3D = {
      origin: add(plane.origin, scale(plane.axis, layerOffset)),
      u: plane.u,
      v: plane.v,
      w: plane.axis,
    };

    if (m.kind === "radial_cam") {
      const maxLift = Math.max(0, ...m.phases.map((ph) => ph.to_lift));
      const camRadius =
        m.follower.motion === "translating"
          ? m.base_radius + maxLift
          : m.base_radius + maxLift * DEG2RAD * m.follower.arm_length;
      out.push({
        key: `mech:${m.id}:cam`,
        id: m.id,
        path,
        category: "mechanism",
        placement: m.placement,
        isStatic: true,
        charRadius: camRadius,
        mechanismId: m.id,
        shaftIds: [m.shaft_id],
        envelope: makeCylinder(planeFrame.origin, planeFrame.w, camRadius, CAM_DEPTH / 2),
      });
      const pose = solveRadialCam(m, phi);
      if (pose.valid) {
        const fOrigin = frameToWorld(planeFrame, [pose.origin[0], pose.origin[1], 0]);
        if (m.follower.contact === "roller" && m.follower.roller_radius) {
          out.push({
            key: `mech:${m.id}:roller`,
            id: m.id,
            path,
            category: "mechanism",
            placement: m.placement,
            isStatic: false,
            charRadius: m.follower.roller_radius,
            mechanismId: m.id,
            shaftIds: [m.shaft_id],
            envelope: makeCylinder(fOrigin, planeFrame.w, m.follower.roller_radius, CAM_DEPTH / 2),
          });
        }
        if (m.follower.motion === "oscillating") {
          addLinkEnvelope(
            out,
            `mech:${m.id}:arm`,
            m.id,
            path,
            m.placement,
            m.shaft_id,
            planeFrame,
            m.follower.pivot,
            pose.origin,
          );
        }
      }
      return;
    }

    if (m.kind === "multi_phase_wave") {
      const wp = solveWave(m, phi);
      const stagePlanar = waveStageAsPlanar(m);
      for (const seg of wp.segments) {
        const segFrame: RigidFrame3D = {
          ...planeFrame,
          origin: add(planeFrame.origin, scale(planeFrame.w, seg.axialOffset)),
        };
        addPlanarEnvelopes(
          out,
          `mech:${m.id}:s${seg.index}`,
          m.id,
          path,
          m.placement,
          m.shaft_id,
          stagePlanar,
          seg.pose,
          segFrame,
        );
      }
      return;
    }

    const pose = solvePlanar(m, phi);
    addPlanarEnvelopes(
      out,
      `mech:${m.id}`,
      m.id,
      path,
      m.placement,
      m.shaft_id,
      m,
      pose,
      planeFrame,
    );
  });

  // 4. Parti (ESCLUSIVAMENTE tramite partWorldFrame — D017!)
  doc.parts.forEach((p, i) => {
    if (p.placement === "mount") return; // Il guscio è già gestito tramite wallSlabs + exit_ports.
    const frame = partWorldFrame(doc, graph, p, thetaDeg, { layerStepMm });
    if (!frame) return;
    const { envelope, charRadius } = partEnvelope(frame, p);
    const isStatic = "mount" in p.attach;
    const shaftIds: string[] = [];
    let mechanismId: string | undefined;
    let transmissionId: string | undefined;
    if ("shaft_id" in p.attach) {
      shaftIds.push(p.attach.shaft_id);
    } else if ("mechanism_id" in p.attach) {
      mechanismId = p.attach.mechanism_id;
      const m = doc.mechanisms.find((x) => x.id === mechanismId);
      if (m) shaftIds.push(m.shaft_id);
    } else if ("transmission_id" in p.attach) {
      transmissionId = p.attach.transmission_id;
      const tx = doc.transmissions.find((x) => x.id === transmissionId);
      if (tx) shaftIds.push(tx.driver_shaft_id);
    }
    out.push({
      key: `part:${p.id}`,
      id: p.id,
      path: `parts[${i}]`,
      category: "part",
      placement: p.placement,
      isStatic,
      charRadius,
      mechanismId,
      transmissionId,
      shaftIds: shaftIds.length ? shaftIds : undefined,
      attachKey: attachKeyOf(p.attach),
      envelope,
    });
  });

  return out;
}

/**
 * Determina se una coppia di inviluppi va esclusa dal controllo di collisione reciproca
 * (stessa entità, coppia di ingranaggi in presa, stesso meccanismo, albero + elemento montato,
 * parte + proprio meccanismo/trasmissione, oppure due parti solidali sullo stesso `attach`).
 */
export function shouldSkipPair(a: CollisionBody, b: CollisionBody): boolean {
  if (a.key === b.key || a.path === b.path) return true;
  if (a.isStatic && b.isStatic && a.attachKey === "mount" && b.attachKey === "mount") return true;
  if (a.meshPairId && a.meshPairId === b.meshPairId) return true;
  if (a.mechanismId && a.mechanismId === b.mechanismId) return true;
  if (a.transmissionId && a.transmissionId === b.transmissionId) return true;
  if (a.attachKey && b.attachKey && a.attachKey === b.attachKey) return true;
  // Albero + qualunque elemento montato su quell'albero
  if (a.category === "shaft" && b.shaftIds?.includes(a.id)) return true;
  if (b.category === "shaft" && a.shaftIds?.includes(b.id)) return true;
  // Due meccanismi o trasmissioni statiche sullo stesso albero a quota distinta sono comunque controllati!
  return false;
}
