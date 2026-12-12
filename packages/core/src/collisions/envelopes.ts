/**
 * Costruzione degli inviluppi semplificati 3D (OBB e cilindri orientati) per:
 * - supporto (`mountBox`, `safe_zone`, lastre parete `wallSlabs`, `exit_ports`, `forbidden_zones`);
 * - alberi, trasmissioni (ingranaggi = cilindro di testa, coppie in presa escluse tra loro),
 *   meccanismi planari/camme/onde e parti (collocate ESCLUSIVAMENTE tramite `partWorldFrame`, D017).
 */
import type { Automa, Part } from "@da/schema";
import { solveRadialCam } from "../cams/profile";
import { bevelLayout, spurPairPlane } from "../gears/layout";
import { rackDisplacementFromAngle, rackProfileCenterU } from "../gears/rack";
import { type KinematicGraph, resolveShaftDeltaAngleDeg } from "../graph";
import { crankAngleDeg } from "../mechanisms/analyze";
import type { V2 } from "../mechanisms/plane";
import { type PlanarMechanism, type PlanarPose, solvePlanar } from "../mechanisms/solvers";
import {
  parseWaveSegmentIndex,
  solveWave,
  waveStageAsPlanar,
  waveStageOutputMember,
} from "../mechanisms/wave";
import {
  crankshaftSegments3D,
  DEFAULT_LAYER_STEP_MM,
  frameToWorld,
  mechanismPlaneAt,
  orthonormalBasisFromW,
  type PartAttach,
  partWorldFrame,
  type RigidFrame3D,
  resolveAttachFrame,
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
  /** Relazioni cinematiche per escludere coppie collegate / in presa. */
  readonly meshPairId?: string;
  readonly mechanismId?: string;
  readonly transmissionId?: string;
  /**
   * Alberi contro cui il corpo non si controlla: quello su cui è calettato oppure, per i membri di
   * un meccanismo e le parti fissate a essi, l'albero che li aziona (vedi `planarLinkInfo`).
   */
  readonly shaftIds?: readonly string[];
  /**
   * Corpo rigido a cui appartiene l'inviluppo (es. `leg_4bar:coupler`, `tx:gear_1:driver`): i
   * pezzi dello stesso corpo rigido e le parti fissate a quel membro non si controllano tra loro.
   */
  readonly rigidId?: string;
  /** Perni / contatti (es. `leg_4bar:B`): due corpi che condividono un perno non si controllano. */
  readonly joints?: readonly string[];
  /** Eventuale corpo rigido padre (`parent_attach`) escluso da collisione con questo meccanismo figlio. */
  readonly parentRigidId?: string;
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

function partEnvelope(frame: RigidFrame3D, part: Part): Envelope3D {
  const proxy = part.proxy;
  if (proxy.shape === "box") {
    const [sx, sy, sz] = proxy.size;
    const center =
      proxy.anchor === "min_corner" ? frameToWorld(frame, [sx / 2, sy / 2, sz / 2]) : frame.origin;
    return makeObb(center, [frame.u, frame.v, frame.w], [sx / 2, sy / 2, sz / 2]);
  }
  if (proxy.shape === "cylinder") {
    const oriented = frameWithLocalW(frame, proxy.axis);
    return makeCylinder(oriented.origin, oriented.w, proxy.radius, proxy.height / 2);
  }
  // plane
  const oriented = frameWithLocalW(frame, proxy.normal);
  const [sw, sh] = proxy.size;
  return makeObb(
    oriented.origin,
    [oriented.u, oriented.v, oriented.w],
    [sw / 2, sh / 2, PLANE_PROXY_THICKNESS / 2],
  );
}

/** Relazioni di un membro di meccanismo: corpo rigido, perni e albero su cui è calettato. */
interface LinkInfo {
  readonly rigidId: string;
  readonly joints: readonly string[];
  readonly shaftIds?: readonly string[];
}

function addLinkEnvelope(
  out: CollisionBody[],
  key: string,
  id: string,
  path: string,
  placement: "internal" | "external" | "mount",
  link: LinkInfo,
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
    mechanismId: id,
    ...link,
    envelope: makeObb(center, [u, v, plane.w], [hx, LINK_WIDTH / 2, LINK_DEPTH / 2]),
  });
}

/**
 * Membri rigidi di un meccanismo planare con i loro perni. `prefix` distingue gli stadi di
 * `multi_phase_wave` (`<id>:s<n>`).
 *
 * Convenzione (manovella a sbalzo): il modello 2D non dice se l'albero prosegue oltre il piano del
 * meccanismo, quindi tutti i membri sono esentati dall'albero che li aziona. Restano controllati
 * contro membri non adiacenti, altri meccanismi, altri alberi, ingranaggi e parti.
 */
export function planarLinkInfo(
  kind: PlanarMechanism["kind"],
  prefix: string,
  shaftId: string,
): Record<string, LinkInfo> {
  const j = (name: string) => `${prefix}:${name}`;
  const own = [shaftId];
  const crank: LinkInfo = { rigidId: j("crank"), joints: [j("A")], shaftIds: own };
  switch (kind) {
    case "crank_direct":
      return { crank };
    case "eccentric":
      // Il collare abbraccia il disco calettato sull'albero.
      return { follower: { rigidId: j("follower"), joints: [], shaftIds: own } };
    case "scotch_yoke":
      return { crank, slider: { rigidId: j("slider"), joints: [j("A")], shaftIds: own } };
    case "slider_crank":
      return {
        crank,
        rod: { rigidId: j("rod"), joints: [j("A"), j("B")], shaftIds: own },
        slider: { rigidId: j("slider"), joints: [j("B")], shaftIds: own },
      };
    case "slotted_lever":
      return { crank, lever: { rigidId: j("lever"), joints: [j("A"), j("P")], shaftIds: own } };
    case "four_bar": {
      const coupler: LinkInfo = { rigidId: j("coupler"), joints: [j("A"), j("B")], shaftIds: own };
      return {
        crank,
        coupler,
        coupler_point: coupler,
        rocker: { rigidId: j("rocker"), joints: [j("B"), j("G")], shaftIds: own },
      };
    }
  }
}

/** Camma (calettata sull'albero) e cedente (rotella + braccio), in contatto sul profilo. */
export function camLinkInfo(mechId: string, shaftId: string): Record<"cam" | "follower", LinkInfo> {
  const j = (name: string) => `mech:${mechId}:${name}`;
  return {
    cam: { rigidId: j("cam"), joints: [j("contact")], shaftIds: [shaftId] },
    follower: { rigidId: j("follower"), joints: [j("contact"), j("pivot")], shaftIds: [shaftId] },
  };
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
  const links = planarLinkInfo(m.kind, prefix, shaftId);
  const crank: LinkInfo = links.crank ?? {
    rigidId: `${prefix}:crank`,
    joints: [`${prefix}:A`],
    shaftIds: [shaftId],
  };
  const link = (name: string): LinkInfo => links[name] ?? crank;
  if (!pose.closed) {
    addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
    return;
  }
  switch (m.kind) {
    case "crank_direct":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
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
          mechanismId: id,
          ...link("follower"),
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
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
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
          mechanismId: id,
          ...link("slider"),
          envelope: makeObb(
            frameToWorld(plane, [p.F[0], p.F[1], 0]),
            [u, v, plane.w],
            [LINK_WIDTH / 2, m.crank_radius * 1.1, LINK_DEPTH / 2],
          ),
        });
      }
      break;
    case "slider_crank":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
      addLinkEnvelope(out, `${prefix}:rod`, id, path, placement, link("rod"), plane, p.A, p.B);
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
          mechanismId: id,
          ...link("slider"),
          envelope: makeObb(
            frameToWorld(plane, [p.B[0], p.B[1], 0]),
            [plane.u, plane.v, plane.w],
            [sx / 2, sy / 2, (LINK_DEPTH + 1) / 2],
          ),
        });
      }
      break;
    case "slotted_lever":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
      addLinkEnvelope(out, `${prefix}:lever`, id, path, placement, link("lever"), plane, p.P, p.L);
      break;
    case "four_bar":
      addLinkEnvelope(out, `${prefix}:crank`, id, path, placement, crank, plane, O, p.A);
      addLinkEnvelope(
        out,
        `${prefix}:coupler`,
        id,
        path,
        placement,
        link("coupler"),
        plane,
        p.A,
        p.B,
      );
      addLinkEnvelope(
        out,
        `${prefix}:rocker`,
        id,
        path,
        placement,
        link("rocker"),
        plane,
        p.G,
        p.B,
      );
      if (p.P) {
        addLinkEnvelope(
          out,
          `${prefix}:cpoint`,
          id,
          path,
          placement,
          link("coupler"),
          plane,
          p.A,
          p.P,
        );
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

  // 1. Alberi (statici se diritti; decomposti in banco + guance + perni se `crank_throws`)
  doc.shafts.forEach((s, i) => {
    if (s.crank_throws && s.crank_throws.length > 0) {
      const base = resolveAttachFrame(doc, graph, { shaft_id: s.id }, thetaDeg);
      if (!base) return;
      for (const seg of crankshaftSegments3D(s, base)) {
        out.push({
          key: `shaft:${s.id}:${seg.key}`,
          id: s.id,
          path: `shafts[${i}]`,
          category: "shaft",
          placement: s.placement,
          isStatic: false,
          shaftIds: [s.id],
          rigidId: `shaft:${s.id}`,
          envelope:
            seg.kind === "web"
              ? makeObb(
                  seg.frame.origin,
                  [seg.frame.u, seg.frame.v, seg.frame.w],
                  [seg.size[0] / 2, seg.size[1] / 2, seg.size[2] / 2],
                )
              : makeCylinder(seg.frame.origin, seg.frame.w, seg.radius, seg.length / 2),
        });
      }
      return;
    }
    const ax = unit(s.axis);
    if (!ax) return;
    const mid = (s.span[0] + s.span[1]) / 2;
    const halfH = Math.max(0.25, (s.span[1] - s.span[0]) / 2);
    const center = add(s.position, scale(ax, mid));
    const srcMech = s.driven_by
      ? doc.mechanisms.find((m) => m.id === s.driven_by?.mechanism_id)
      : undefined;
    const drivenByRigidId =
      srcMech && s.driven_by ? memberLinkInfo(srcMech, s.driven_by.member)?.rigidId : undefined;
    out.push({
      key: `shaft:${s.id}`,
      id: s.id,
      path: `shafts[${i}]`,
      category: "shaft",
      placement: s.placement,
      isStatic: true,
      shaftIds: [s.id],
      ...(drivenByRigidId ? { parentRigidId: drivenByRigidId } : {}),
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
          meshPairId: t.id,
          transmissionId: t.id,
          rigidId: `tx:${t.id}:driver`,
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
          meshPairId: t.id,
          transmissionId: t.id,
          rigidId: `tx:${t.id}:driven`,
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
          meshPairId: t.id,
          transmissionId: t.id,
          rigidId: `tx:${t.id}:${suffix}`,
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
      const period = graph.machinePeriodDeg ?? 360;
      const uCenter0 = driverNode
        ? rackProfileCenterU(
            t,
            driverNode.mode === "continuous"
              ? { mode: "continuous", ratio: toNumber(driverNode.ratio) }
              : {
                  mode: "oscillating",
                  rangeDeg: driverNode.rangeDeg,
                  angleAtZeroDeg: driverNode.angleAtZeroDeg,
                },
            period,
          )
        : 0;
      const deltaAngle = resolveShaftDeltaAngleDeg(doc, graph, driver.id, thetaDeg);
      const disp = deltaAngle !== null ? rackDisplacementFromAngle(t, deltaAngle) : 0;
      const p0 = add(driver.position, scale(w, t.axial_position));
      const rackThick = 3.25 * t.module;
      const uCenter = uCenter0 + disp;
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
          meshPairId: t.id,
          transmissionId: t.id,
          rigidId: `tx:${t.id}:pinion`,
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
          meshPairId: t.id,
          transmissionId: t.id,
          rigidId: `tx:${t.id}:rack`,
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
    const plane = mechanismPlaneAt(doc, graph, m, thetaDeg, { layerStepMm });
    const phi = crankAngleDeg(graph, m, thetaDeg, doc);
    if (!plane || phi === null) return;
    const startLen = out.length;
    const pa = m.parent_attach;
    const parentRigidId = pa
      ? "mechanism_id" in pa
        ? (() => {
            const pm = doc.mechanisms.find((x) => x.id === pa.mechanism_id);
            return pm ? memberLinkInfo(pm, pa.member)?.rigidId : undefined;
          })()
        : `tx:${pa.transmission_id}:${pa.member}`
      : undefined;
    const tagParent = () => {
      if (!parentRigidId) return;
      for (let idx = startLen; idx < out.length; idx++) {
        const b = out[idx];
        if (b) out[idx] = { ...b, isStatic: false, parentRigidId };
      }
    };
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
        isStatic: !m.parent_attach,
        mechanismId: m.id,
        ...camLinkInfo(m.id, m.shaft_id).cam,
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
            mechanismId: m.id,
            ...camLinkInfo(m.id, m.shaft_id).follower,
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
            camLinkInfo(m.id, m.shaft_id).follower,
            planeFrame,
            m.follower.pivot,
            pose.origin,
          );
        }
      }
      tagParent();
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
      tagParent();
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
    tagParent();
  });

  // 4. Parti (ESCLUSIVAMENTE tramite partWorldFrame — D017!)
  doc.parts.forEach((p, i) => {
    // Le parti `placement: "mount"` sono il supporto stesso (es. il corpo del piedistallo): gli
    // urti con il guscio sono già verificati tramite `wallSlabs` + `exit_ports`, e confrontarle
    // con le parti interne segnalerebbe tutto ciò che sta dentro il supporto.
    if (p.placement === "mount") return;
    const frame = partWorldFrame(doc, graph, p, thetaDeg, { layerStepMm });
    if (!frame) return;
    const envelope = partEnvelope(frame, p);
    const isStatic = "mount" in p.attach;
    let shaftIds: readonly string[] = [];
    let mechanismId: string | undefined;
    let transmissionId: string | undefined;
    let link: LinkInfo | undefined;
    if ("shaft_id" in p.attach) {
      shaftIds = [p.attach.shaft_id];
    } else if ("mechanism_id" in p.attach) {
      mechanismId = p.attach.mechanism_id;
      const m = doc.mechanisms.find((x) => x.id === mechanismId);
      if (m) link = memberLinkInfo(m, p.attach.member);
    } else if ("transmission_id" in p.attach) {
      transmissionId = p.attach.transmission_id;
      link = { rigidId: `tx:${transmissionId}:${p.attach.member}`, joints: [] };
    }
    // Una parte fissata a un membro ne eredita corpo rigido, perni e albero.
    if (link?.shaftIds) shaftIds = link.shaftIds;
    out.push({
      key: `part:${p.id}`,
      id: p.id,
      path: `parts[${i}]`,
      category: "part",
      placement: p.placement,
      isStatic,
      mechanismId,
      transmissionId,
      shaftIds: shaftIds.length ? shaftIds : undefined,
      rigidId: link?.rigidId,
      joints: link?.joints,
      attachKey: attachKeyOf(p.attach),
      envelope,
    });
  });

  return out;
}

/** Relazioni del membro `member` del meccanismo `m` (per le parti fissate a quel membro). */
function memberLinkInfo(m: Automa["mechanisms"][number], member: string): LinkInfo | undefined {
  if (m.kind === "radial_cam") {
    return member === "follower" ? camLinkInfo(m.id, m.shaft_id).follower : undefined;
  }
  if (m.kind === "multi_phase_wave") {
    const idx = parseWaveSegmentIndex(member, m.segment_count);
    if (idx === null) return undefined;
    const stage = waveStageAsPlanar(m);
    return planarLinkInfo(stage.kind, `mech:${m.id}:s${idx}`, m.shaft_id)[
      waveStageOutputMember(m.stage)
    ];
  }
  return planarLinkInfo(m.kind, `mech:${m.id}`, m.shaft_id)[member];
}

/**
 * Determina se una coppia di inviluppi va esclusa dal controllo di collisione reciproca.
 * Si escludono solo i corpi collegati direttamente:
 * - pezzi dello stesso corpo rigido (es. biella e suo punto di biella, parte fissata a un membro);
 * - corpi che condividono un perno o un contatto (membri adiacenti, camma e cedente);
 * - ingranaggi in presa (stessa coppia) e albero con ciò che vi è calettato;
 * - parti sullo stesso `attach` e parti fisse sul supporto tra loro.
 * Tutto il resto, anche membri non adiacenti dello stesso meccanismo o stadi diversi di un'onda,
 * viene controllato.
 */
export function shouldSkipPair(a: CollisionBody, b: CollisionBody): boolean {
  if (a.key === b.key) return true;
  if (a.isStatic && b.isStatic && a.attachKey === "mount" && b.attachKey === "mount") return true;
  if (a.meshPairId && a.meshPairId === b.meshPairId) return true;
  if (a.rigidId && a.rigidId === b.rigidId) return true;
  if (a.parentRigidId && a.parentRigidId === b.rigidId) return true;
  if (b.parentRigidId && b.parentRigidId === a.rigidId) return true;
  if (a.joints && b.joints && a.joints.some((j) => b.joints?.includes(j))) return true;
  if (a.attachKey && b.attachKey && a.attachKey === b.attachKey) return true;
  // Albero + elemento calettato su quell'albero
  if (a.category === "shaft" && b.shaftIds?.includes(a.id)) return true;
  if (b.category === "shaft" && a.shaftIds?.includes(b.id)) return true;
  return false;
}
