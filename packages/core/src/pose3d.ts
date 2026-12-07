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
import type { Automa, Part } from "@da/schema";

export type PartAttach = Part["attach"];

import { solveRadialCam } from "./cams/profile";
import { rackDisplacement } from "./gears/rack";
import type { KinematicGraph } from "./graph";
import { crankAngleDeg } from "./mechanisms/analyze";
import { mechanismPlane, type V2 } from "./mechanisms/plane";
import { PLANAR_KINDS, type PlanarKind, solvePlanar, unit2 } from "./mechanisms/solvers";
import { parseWaveSegmentIndex, solveWaveSegment } from "./mechanisms/wave";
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
