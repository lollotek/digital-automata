/**
 * Contratto unico di posa 3D nel core (D017, docs/schema_json.md §2).
 *
 * Dato un qualsiasi `PartAttach` (`{ mount }`, `{ shaft_id }`, `{ mechanism_id, member }`,
 * `{ transmission_id, member }`) e l'angolo `θ` dell'albero principale, restituisce il
 * frame rigido 3D destrorso nello spazio mondo (`origin`, `u`, `v`, `w`).
 *
 * Viewport 3D (M3), collisioni (M4), IR di fabbricazione (M5) e bridge Blender (M8)
 * consumano solo questa interfaccia per collocare le parti.
 */
import type { Automa, Mechanism, Part, Transmission } from "@da/schema";

export type PartAttach = Part["attach"];

import { solveRadialCam } from "./cams/profile";
import type { BevelPairGeometry } from "./gears/bevel";
import { bevelLayout, spurPairPlane } from "./gears/layout";
import { rackDisplacement } from "./gears/rack";
import type { SpurPairGeometry } from "./gears/spur";
import type { KinematicGraph } from "./graph";
import { crankAngleDeg } from "./mechanisms/analyze";
import { mechanismPlane, type PlaneFrame, type V2 } from "./mechanisms/plane";
import {
  PLANAR_KINDS,
  type PlanarKind,
  type PlanarPose,
  solvePlanar,
  unit2,
} from "./mechanisms/solvers";
import { parseWaveSegmentIndex, solveWave, solveWaveSegment } from "./mechanisms/wave";
import { toNumber } from "./rational";
import { add, cross, dot, scale, sub, unit, type V3 } from "./vec";

export interface RigidFrame3D {
  origin: V3;
  /** Versore locale `u'` nello spazio mondo. */
  u: V3;
  /** Versore locale `v' = w × u` nello spazio mondo (terna destrorsa). */
  v: V3;
  /** Versore locale `w'` nello spazio mondo (di norma parallelo all'asse dell'albero). */
  w: V3;
}

export interface Pose3DOptions {
  /** Passo assiale (mm) tra livelli `layer` consecutivi di meccanismi sullo stesso albero. */
  layerStepMm?: number;
}

/** Spaziatura assiale predefinita tra livelli `layer` (spessore membro + gioco). */
export const DEFAULT_LAYER_STEP_MM = 5;

const DEG2RAD = Math.PI / 180;

/** Trasforma un punto locale `[x, y, z]` espresso nel `frame` in coordinate mondo. */
export function frameToWorld(frame: RigidFrame3D, local: V3): V3 {
  return add(
    frame.origin,
    add(scale(frame.u, local[0]), add(scale(frame.v, local[1]), scale(frame.w, local[2]))),
  );
}

/** Costruisce una terna ortonormale destrorsa con `w` assegnato (deterministica). */
export function orthonormalBasisFromW(w: V3): { u: V3; v: V3; w: V3 } {
  const ref: V3 = Math.abs(dot(w, [1, 0, 0])) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = unit(sub(ref, scale(w, dot(ref, w)))) ?? ([0, 0, 1] as V3);
  const v = cross(w, u);
  return { u, v, w };
}

/** Ruota un frame rigido attorno al proprio asse locale `w` di `angleDeg` gradi (destrorso). */
export function rotateFrameAroundW(frame: RigidFrame3D, angleDeg: number): RigidFrame3D {
  if (Math.abs(angleDeg) < 1e-12) return frame;
  const rad = angleDeg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = add(scale(frame.u, c), scale(frame.v, s));
  const v = cross(frame.w, u);
  return { origin: frame.origin, u, v, w: frame.w };
}

/**
 * Converte la matrice di rotazione `(u, v, w)` di un `RigidFrame3D` in quaternione unitario
 * `[w, x, y, z]` (convenzione Blender `rotation_quaternion`).
 */
export function frameToQuaternionWxyz(
  frame: RigidFrame3D,
): readonly [number, number, number, number] {
  const m00 = frame.u[0];
  const m01 = frame.v[0];
  const m02 = frame.w[0];
  const m10 = frame.u[1];
  const m11 = frame.v[1];
  const m12 = frame.w[1];
  const m20 = frame.u[2];
  const m21 = frame.v[2];
  const m22 = frame.w[2];

  const trace = m00 + m11 + m22;
  let qw: number;
  let qx: number;
  let qy: number;
  let qz: number;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }

  const len = Math.hypot(qw, qx, qy, qz) || 1;
  return [qw / len, qx / len, qy / len, qz / len];
}

/** Costruisce un `RigidFrame3D` nel piano di un meccanismo a `(origin2D, angleDeg, axialOffset)`. */
export function planeFrameAt(
  plane: Pick<PlaneFrame, "origin" | "u" | "v" | "axis">,
  layerOffset: number,
  origin2D: V2,
  angleDeg: number,
  extraAxial = 0,
): RigidFrame3D {
  const rad = angleDeg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = add(scale(plane.u, c), scale(plane.v, s));
  const w = plane.axis;
  const v = cross(w, u);
  const origin = add(
    add(plane.origin, scale(w, layerOffset + extraAxial)),
    add(scale(plane.u, origin2D[0]), scale(plane.v, origin2D[1])),
  );
  return { origin, u, v, w };
}

/**
 * Risolve il frame rigido 3D nello spazio mondo per un qualsiasi `PartAttach` a `thetaDeg`
 * (D017). Restituisce `null` se l'elemento collegato non esiste, è disattivato, non è mosso
 * o non si chiude all'angolo richiesto.
 */
export function resolveAttachFrame(
  doc: Automa,
  graph: KinematicGraph,
  attach: PartAttach,
  thetaDeg: number,
  options: Pose3DOptions = {},
): RigidFrame3D | null {
  const layerStep = options.layerStepMm ?? DEFAULT_LAYER_STEP_MM;

  if ("mount" in attach) {
    return {
      origin: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 1, 0],
      w: [0, 0, 1],
    };
  }

  if ("shaft_id" in attach) {
    const shaft = doc.shafts.find((s) => s.id === attach.shaft_id);
    if (!shaft) return null;
    const w = unit(shaft.axis);
    if (!w) return null;
    const base = orthonormalBasisFromW(w);
    const node = graph.shafts.get(shaft.id);
    const angleRad = node ? toNumber(node.ratio) * thetaDeg * DEG2RAD : 0;
    const c = Math.cos(angleRad);
    const s = Math.sin(angleRad);
    const u = add(scale(base.u, c), scale(base.v, s));
    const v = cross(w, u);
    return { origin: shaft.position, u, v, w };
  }

  if ("transmission_id" in attach) {
    const t = doc.transmissions.find((x) => x.id === attach.transmission_id);
    if (t?.kind !== "rack_pinion" || attach.member !== "rack") return null;
    const shaft = doc.shafts.find((s) => s.id === t.driver_shaft_id);
    const node = graph.shafts.get(t.driver_shaft_id);
    if (!shaft || !node) return null;
    const w = unit(shaft.axis);
    const uRaw = unit(t.rack_direction);
    if (!w || !uRaw) return null;
    const u = unit(sub(uRaw, scale(w, dot(uRaw, w))));
    if (!u) return null;
    const v = cross(w, u);
    const pitchDist = (t.module * t.teeth_pinion) / 2 + t.profile_shift_pinion * t.module;
    const disp = rackDisplacement(t, toNumber(node.ratio), thetaDeg);
    const p0 = add(shaft.position, scale(w, t.axial_position));
    const origin = add(add(p0, scale(v, -pitchDist)), scale(u, disp));
    return { origin, u, v, w };
  }

  // { mechanism_id, member }
  const m = doc.mechanisms.find((x) => x.id === attach.mechanism_id);
  if (!m?.enabled) return null;
  const plane = mechanismPlane(doc, m);
  if (!plane) return null;
  const phi = crankAngleDeg(graph, m, thetaDeg);
  if (phi === null) return null;

  const layerOffset = (m.layer ?? 0) * layerStep;
  const fromPlane = (origin2D: V2, dir2D: V2, extraAxial = 0): RigidFrame3D => {
    const d = unit2(dir2D);
    const u = add(scale(plane.u, d[0]), scale(plane.v, d[1]));
    const w = plane.axis;
    const v = cross(w, u);
    const origin = add(
      add(plane.origin, scale(w, layerOffset + extraAxial)),
      add(scale(plane.u, origin2D[0]), scale(plane.v, origin2D[1])),
    );
    return { origin, u, v, w };
  };

  const dirFromAngle = (angleDeg: number): V2 => [
    Math.cos(angleDeg * DEG2RAD),
    Math.sin(angleDeg * DEG2RAD),
  ];

  if (m.kind === "radial_cam") {
    if (attach.member !== "follower") return null;
    const pose = solveRadialCam(m, phi);
    return pose.valid ? fromPlane(pose.origin, pose.dir) : null;
  }

  if (m.kind === "multi_phase_wave") {
    const segIdx = parseWaveSegmentIndex(attach.member, m.segment_count);
    if (segIdx === null) return null;
    const seg = solveWaveSegment(m, phi, segIdx);
    if (!seg.pose.closed || !seg.output) return null;
    return fromPlane(seg.output.origin, dirFromAngle(seg.output.angleDeg), seg.axialOffset);
  }

  if ((PLANAR_KINDS as readonly string[]).includes(m.kind)) {
    const planar = m as Extract<typeof m, { kind: PlanarKind }>;
    const pose = solvePlanar(planar, phi);
    if (!pose.closed) return null;
    const mem = pose.members[attach.member];
    return mem ? fromPlane(mem.origin, dirFromAngle(mem.angleDeg)) : null;
  }

  return null;
}

/**
 * Orienta il `w` locale di un `RigidFrame3D` lungo `localAxis` (espresso nella terna `(u, v, w)`
 * di `base`), mantenendo una terna ortonormale destrorsa. Usato per i proxy `cylinder` (`axis`)
 * e `plane` (`normal`) sia in `scene3d.ts` sia in `blender.ts` (estensione D017).
 */
export function orientFrameWithLocalW(base: RigidFrame3D, localAxis: V3): RigidFrame3D {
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

/** Frame rigido 3D di una `Part` con l'orientamento locale del proxy (`cylinder.axis` / `plane.normal`). */
export function partOrientedWorldFrame(
  doc: Automa,
  graph: KinematicGraph,
  part: Part,
  thetaDeg: number,
  options: Pose3DOptions = {},
): RigidFrame3D | null {
  const base = partWorldFrame(doc, graph, part, thetaDeg, options);
  if (!base) return null;
  if (part.proxy.shape === "cylinder") {
    return orientFrameWithLocalW(base, part.proxy.axis);
  }
  if (part.proxy.shape === "plane") {
    return orientFrameWithLocalW(base, part.proxy.normal);
  }
  return base;
}

/** Frame rigido 3D di una `Part` (frame del suo `attach` traslato di `proxy.offset`). */
export function partWorldFrame(
  doc: Automa,
  graph: KinematicGraph,
  part: Part,
  thetaDeg: number,
  options: Pose3DOptions = {},
): RigidFrame3D | null {
  const base = resolveAttachFrame(doc, graph, part.attach, thetaDeg, options);
  if (!base) return null;
  return {
    origin: frameToWorld(base, part.proxy.offset),
    u: base.u,
    v: base.v,
    w: base.w,
  };
}

// ---------------------------------------------------------------------------
// API unificata delle pose 3D di alberi, trasmissioni e meccanismi (estensione D017)
// Condivisa tra viewport 3D (`scene3d.ts`) e bridge Blender (`blender.ts`).
// ---------------------------------------------------------------------------

export interface ShaftFrame3D {
  baseFrame: RigidFrame3D;
  startFrame: RigidFrame3D;
  midFrame: RigidFrame3D;
  length: number;
  ratio: number;
}

export function shaftFrameAt(
  doc: Automa,
  graph: KinematicGraph,
  shaftId: string,
  thetaDeg: number,
): ShaftFrame3D | null {
  const s = doc.shafts.find((x) => x.id === shaftId);
  if (!s) return null;
  const baseFrame = resolveAttachFrame(doc, graph, { shaft_id: s.id }, thetaDeg);
  if (!baseFrame) return null;
  const node = graph.shafts.get(s.id);
  const ratio = node ? toNumber(node.ratio) : 0;
  const length = Math.max(0.5, s.span[1] - s.span[0]);
  const mid = (s.span[0] + s.span[1]) / 2;
  return {
    baseFrame,
    startFrame: {
      ...baseFrame,
      origin: add(s.position, scale(baseFrame.w, s.span[0])),
    },
    midFrame: {
      ...baseFrame,
      origin: add(baseFrame.origin, scale(baseFrame.w, mid)),
    },
    length,
    ratio,
  };
}

export interface SpurPairFrames3D {
  baseFrame: RigidFrame3D;
  driverFrame: RigidFrame3D;
  drivenFrame: RigidFrame3D;
  driverRatio: number;
  drivenRatio: number;
  drivenSense: 1 | -1;
  shaftDistance: number;
}

export function spurPairFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  t: Extract<Transmission, { kind: "spur_pair" }>,
  geom: SpurPairGeometry,
  thetaDeg: number,
): SpurPairFrames3D | null {
  const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
  const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
  const plane = driver && driven ? spurPairPlane(t, driver, driven) : null;
  if (!driver || !driven || !plane) return null;

  const driverNode = graph.shafts.get(driver.id);
  const drivenNode = graph.shafts.get(driven.id);
  const driverRatio = driverNode ? toNumber(driverNode.ratio) : 0;
  const drivenRatio = drivenNode ? toNumber(drivenNode.ratio) : 0;
  const drivenSense: 1 | -1 = plane.drivenSense === -1 ? -1 : 1;
  const rest2 = 180 + 180 / geom.gears[1].teeth;

  const baseFrame: RigidFrame3D = {
    origin: plane.origin,
    u: plane.u,
    v: plane.v,
    w: plane.axis,
  };
  const c2 = add(plane.origin, scale(plane.u, plane.shaftDistance));

  return {
    baseFrame,
    driverFrame: rotateFrameAroundW(baseFrame, driverRatio * thetaDeg),
    drivenFrame: rotateFrameAroundW(
      { ...baseFrame, origin: c2 },
      drivenRatio * thetaDeg * drivenSense + rest2,
    ),
    driverRatio,
    drivenRatio,
    drivenSense,
    shaftDistance: plane.shaftDistance,
  };
}

export interface BevelGearFrame3D {
  /** Origine al tallone con `+Z` verso il vertice (convenzione solido B-Rep / Blender). */
  heelFrame: RigidFrame3D;
  /** Origine al centro della fascia dentata con `+Z` verso il vertice (convenzione frustum 3D). */
  centerFrame: RigidFrame3D;
  coneHeight: number;
  fromApex: V3;
  ratio: number;
  sense: 1 | -1;
}

export interface BevelPairFrames3D {
  apex: V3;
  driver: BevelGearFrame3D;
  driven: BevelGearFrame3D;
}

export function bevelPairFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  t: Extract<Transmission, { kind: "bevel_pair_90" }>,
  geom: BevelPairGeometry,
  thetaDeg: number,
): BevelPairFrames3D | null {
  const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
  const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
  const layout = driver && driven ? bevelLayout(t, driver, driven) : null;
  const a1 = driver ? unit(driver.axis) : null;
  const a2 = driven ? unit(driven.axis) : null;
  if (!driver || !driven || !layout?.ok || !a1 || !a2) return null;

  const apex = add(driver.position, scale(a1, layout.apexOnDriver));
  const driverFromApex = scale(a1, layout.driverSide);
  const drivenFromApex = scale(a2, layout.drivenSide);
  const [g1, g2] = geom.gears;

  const makeGear = (
    shaftId: string,
    fromApex: V3,
    heelDist: number,
    pitchAngleDeg: number,
    shaftSide: number,
  ): BevelGearFrame3D => {
    const node = graph.shafts.get(shaftId);
    const ratio = node ? toNumber(node.ratio) : 0;
    const sense: 1 | -1 = shaftSide > 0 ? -1 : 1;
    const towardApex = scale(fromApex, -1);
    const basis = orthonormalBasisFromW(towardApex);
    const coneHeight = Math.max(1, t.face_width * Math.cos(pitchAngleDeg * DEG2RAD));
    const heelOrigin = add(apex, scale(fromApex, heelDist));
    const centerOrigin = add(apex, scale(fromApex, heelDist - coneHeight / 2));
    const angle = ratio * thetaDeg * sense;
    return {
      heelFrame: rotateFrameAroundW({ origin: heelOrigin, ...basis }, angle),
      centerFrame: rotateFrameAroundW({ origin: centerOrigin, ...basis }, angle),
      coneHeight,
      fromApex,
      ratio,
      sense,
    };
  };

  return {
    apex,
    driver: makeGear(
      driver.id,
      driverFromApex,
      g1.heelDistance,
      g1.pitchAngleDeg,
      layout.driverSide,
    ),
    driven: makeGear(
      driven.id,
      drivenFromApex,
      g2.heelDistance,
      g2.pitchAngleDeg,
      layout.drivenSide,
    ),
  };
}

export interface RackPinionFrames3D {
  baseFrame: RigidFrame3D;
  pinionFrame: RigidFrame3D;
  rackFrame: RigidFrame3D;
  driverRatio: number;
  displacement: number;
}

export function rackPinionFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  t: Extract<Transmission, { kind: "rack_pinion" }>,
  thetaDeg: number,
): RackPinionFrames3D | null {
  const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
  const node = graph.shafts.get(t.driver_shaft_id);
  if (!driver || !node) return null;
  const w = unit(driver.axis);
  const uRaw = unit(t.rack_direction);
  if (!w || !uRaw) return null;
  const u = unit(sub(uRaw, scale(w, dot(uRaw, w))));
  if (!u) return null;
  const v = cross(w, u);
  const driverRatio = toNumber(node.ratio);
  const disp = rackDisplacement(t, driverRatio, thetaDeg);
  const p0 = add(driver.position, scale(w, t.axial_position));
  const baseFrame: RigidFrame3D = { origin: p0, u, v, w };
  const rackFrame = resolveAttachFrame(
    doc,
    graph,
    { transmission_id: t.id, member: "rack" },
    thetaDeg,
  );
  if (!rackFrame) return null;

  return {
    baseFrame,
    pinionFrame: rotateFrameAroundW(baseFrame, driverRatio * thetaDeg),
    rackFrame,
    driverRatio,
    displacement: disp,
  };
}

export interface RadialCamFrames3D {
  plane: PlaneFrame;
  planeFrame: RigidFrame3D;
  camFrame: RigidFrame3D;
  followerPose: ReturnType<typeof solveRadialCam>;
  pivotFrame: RigidFrame3D | null;
  phi: number;
  layerOffset: number;
}

export function radialCamFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  m: Extract<Mechanism, { kind: "radial_cam" }>,
  thetaDeg: number,
  options: Pose3DOptions = {},
): RadialCamFrames3D | null {
  if (!m.enabled) return null;
  const plane = mechanismPlane(doc, m);
  const phi = crankAngleDeg(graph, m, thetaDeg);
  if (!plane || phi === null) return null;
  const layerStep = options.layerStepMm ?? DEFAULT_LAYER_STEP_MM;
  const layerOffset = (m.layer ?? 0) * layerStep;
  const planeFrame = planeFrameAt(plane, layerOffset, [0, 0], 0);
  const camFrame = planeFrameAt(plane, layerOffset, [0, 0], phi);
  const followerPose = solveRadialCam(m, phi);
  const pivotFrame =
    m.follower.motion === "oscillating"
      ? planeFrameAt(plane, layerOffset, m.follower.pivot, 0)
      : null;
  return { plane, planeFrame, camFrame, followerPose, pivotFrame, phi, layerOffset };
}

export interface PlanarMemberFrames3D {
  plane: PlaneFrame;
  planeFrame: RigidFrame3D;
  pose: PlanarPose;
  closed: boolean;
  members: Record<string, RigidFrame3D>;
  groundPivotFrame: RigidFrame3D | null;
  phi: number;
  layerOffset: number;
}

export function planarMemberFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  m: Extract<Mechanism, { kind: PlanarKind }>,
  thetaDeg: number,
  options: Pose3DOptions = {},
): PlanarMemberFrames3D | null {
  if (!m.enabled) return null;
  const plane = mechanismPlane(doc, m);
  const phi = crankAngleDeg(graph, m, thetaDeg);
  if (!plane || phi === null) return null;
  const layerStep = options.layerStepMm ?? DEFAULT_LAYER_STEP_MM;
  const layerOffset = (m.layer ?? 0) * layerStep;
  const planeFrame = planeFrameAt(plane, layerOffset, [0, 0], 0);
  const pose = solvePlanar(m, phi);

  const members: Record<string, RigidFrame3D> = {};
  if (pose.closed) {
    for (const [name, mem] of Object.entries(pose.members)) {
      const extraZ =
        (m.kind === "scotch_yoke" && name === "slider") ||
        (m.kind === "slider_crank" && name === "rod") ||
        (m.kind === "slotted_lever" && name === "lever") ||
        (m.kind === "four_bar" && name === "coupler")
          ? layerStep
          : 0;
      members[name] = planeFrameAt(plane, layerOffset, mem.origin, mem.angleDeg, extraZ);
    }
  }

  let groundPivotFrame: RigidFrame3D | null = null;
  if (m.kind === "four_bar") {
    groundPivotFrame = planeFrameAt(plane, layerOffset, m.ground_pivot, 0);
  } else if (m.kind === "slotted_lever") {
    groundPivotFrame = planeFrameAt(plane, layerOffset, m.lever_pivot, 0);
  }

  return {
    plane,
    planeFrame,
    pose,
    closed: pose.closed,
    members,
    groundPivotFrame,
    phi,
    layerOffset,
  };
}

export interface WaveStageFrame3D {
  index: number;
  axialOffset: number;
  segPhi: number;
  /** Frame ruotato sull'albero per questo stadio (manovella/eccentrico). */
  crankFrame: RigidFrame3D;
  /** Frame fisso del piano di questo stadio (per i membri non rotanti). */
  stagePlaneFrame: RigidFrame3D;
  pose: PlanarPose;
  members: Record<string, RigidFrame3D>;
}

export interface WaveFrames3D {
  plane: PlaneFrame;
  planeFrame: RigidFrame3D;
  phi: number;
  layerOffset: number;
  stages: WaveStageFrame3D[];
}

export function waveStageFramesAt(
  doc: Automa,
  graph: KinematicGraph,
  m: Extract<Mechanism, { kind: "multi_phase_wave" }>,
  thetaDeg: number,
  options: Pose3DOptions = {},
): WaveFrames3D | null {
  if (!m.enabled) return null;
  const plane = mechanismPlane(doc, m);
  const phi = crankAngleDeg(graph, m, thetaDeg);
  if (!plane || phi === null) return null;
  const layerStep = options.layerStepMm ?? DEFAULT_LAYER_STEP_MM;
  const layerOffset = (m.layer ?? 0) * layerStep;
  const planeFrame = planeFrameAt(plane, layerOffset, [0, 0], 0);
  const wp = solveWave(m, phi);

  const stages: WaveStageFrame3D[] = wp.segments.map((seg) => {
    const segPhi = phi + seg.index * m.phase_step_deg;
    const crankFrame = planeFrameAt(plane, layerOffset, [0, 0], segPhi, seg.axialOffset);
    const stagePlaneFrame = planeFrameAt(plane, layerOffset, [0, 0], 0, seg.axialOffset);
    const members: Record<string, RigidFrame3D> = {};
    if (seg.pose.closed) {
      for (const [name, mem] of Object.entries(seg.pose.members)) {
        const extraZ =
          (m.stage.kind === "scotch_yoke" && name === "slider") ||
          (m.stage.kind === "four_bar" && name === "coupler")
            ? layerStep
            : 0;
        members[name] = planeFrameAt(
          plane,
          layerOffset,
          mem.origin,
          mem.angleDeg,
          seg.axialOffset + extraZ,
        );
      }
    }
    return {
      index: seg.index,
      axialOffset: seg.axialOffset,
      segPhi,
      crankFrame,
      stagePlaneFrame,
      pose: seg.pose,
      members,
    };
  });

  return { plane, planeFrame, phi, layerOffset, stages };
}
