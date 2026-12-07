/**
 * Scena 2D di un piano (spec.md §3.3): elenco dei piani del progetto e forme da
 * disegnare per ogni meccanismo planare a un dato θ.
 *
 * Le posizioni vengono dal core (`solvePlanar`, `spurGearProfile`, D008); qui si
 * decide solo come rappresentarle: membri come segmenti, giunti, guide, telaio.
 * Coordinate del piano `[u, v]` in mm, `v` verso l'alto.
 */
import {
  camProfile2D,
  crankCycle,
  type MultiPhaseWave,
  PLANAR_KINDS,
  type PlanarKind,
  type PlanarMechanism,
  type PlanarPose,
  type RadialCam,
  rotate2,
  solvePlanar,
  solveRadialCam,
  solveWave,
  type V2,
  waveStageAsPlanar,
} from "@da/core";
import type { Automa } from "@da/schema";
import type { Path } from "../project/paths";

type Mechanism = Automa["mechanisms"][number];
export type DrawableMechanism = Mechanism;
export type PlanarDrawable = Extract<Mechanism, { kind: PlanarKind }>;

export type Role =
  | "link"
  | "ground"
  | "guide"
  | "slot"
  | "shaft"
  | "coupler"
  | "trace"
  | "pitch"
  | "alarm";

export type Shape =
  | { kind: "line"; a: V2; b: V2; role: Role }
  | { kind: "circle"; c: V2; r: number; role: Role }
  | { kind: "poly"; pts: readonly V2[]; closed: boolean; role: Role }
  /** Giunto (cerniera) disegnato a dimensione costante sullo schermo. */
  | { kind: "joint"; c: V2 }
  /** Perno fisso a telaio. */
  | { kind: "pivot"; c: V2 }
  /** Corsoio rettangolare centrato in `c`, lato lungo lungo `angleDeg`. */
  | { kind: "block"; c: V2; angleDeg: number; w: number; h: number };

export type Bounds = readonly [number, number, number, number];

// ---------------------------------------------------------------------------
// Piani del progetto
// ---------------------------------------------------------------------------

export interface PlaneInfo {
  key: string;
  /** Titolo breve: id dei meccanismi o della trasmissione. */
  label: string;
  /** Albero e quota del piano. */
  detail: string;
  kind: "mechanisms" | "spur_pair" | "rack_pinion" | "unavailable";
  /** Elementi del progetto disegnati nel piano (per collegare editor e vista). */
  paths: Path[];
  mechanismIds: string[];
  transmissionId: string | null;
  /** Perché il piano non si disegna ancora. */
  note: string | null;
}

export const isPlanarMechanism = (m: Mechanism): m is PlanarDrawable =>
  (PLANAR_KINDS as readonly string[]).includes(m.kind);

export const isDrawable = (_m: Mechanism): _m is DrawableMechanism => true;

const fmt = (x: number) => (Math.round(x * 100) / 100).toString().replace(".", ",");

/**
 * Un piano per ogni gruppo di meccanismi attivi sullo stesso albero, quota e
 * asse `u` (i livelli `layer` si sovrappongono nello stesso disegno), uno per ogni
 * coppia cilindrica o pignone-cremagliera; coniche e meccanismi disattivati compaiono con una nota.
 */
export function listPlanes(data: Automa): PlaneInfo[] {
  const planes: PlaneInfo[] = [];
  const groups = new Map<string, PlaneInfo>();
  data.mechanisms.forEach((m, i) => {
    const detail = `${m.shaft_id} · quota ${fmt(m.axial_position)} mm`;
    const path: Path = ["mechanisms", i];
    if (!m.enabled) {
      planes.push({
        key: `m:${m.id}`,
        label: m.id,
        detail,
        kind: "unavailable",
        paths: [path],
        mechanismIds: [m.id],
        transmissionId: null,
        note: "meccanismo disattivato",
      });
      return;
    }
    const groupKey = `${m.shaft_id}|${m.axial_position}|${m.u_axis.join(",")}`;
    const group = groups.get(groupKey);
    if (group) {
      group.label = `${group.label} + ${m.id}`;
      group.paths.push(path);
      group.mechanismIds.push(m.id);
      return;
    }
    const plane: PlaneInfo = {
      key: `m:${m.id}`,
      label: m.id,
      detail,
      kind: "mechanisms",
      paths: [path],
      mechanismIds: [m.id],
      transmissionId: null,
      note: null,
    };
    groups.set(groupKey, plane);
    planes.push(plane);
  });
  data.transmissions.forEach((t, i) => {
    const kind: PlaneInfo["kind"] =
      t.kind === "spur_pair"
        ? "spur_pair"
        : t.kind === "rack_pinion"
          ? "rack_pinion"
          : "unavailable";
    planes.push({
      key: `t:${t.id}`,
      label: t.id,
      detail:
        t.kind === "rack_pinion"
          ? `${t.driver_shaft_id} → cremagliera`
          : `${t.driver_shaft_id} → ${t.driven_shaft_id}`,
      kind,
      paths: [["transmissions", i]],
      mechanismIds: [],
      transmissionId: t.id,
      note: t.kind === "bevel_pair_90" ? "le ruote coniche si vedono nella viewport 3D (M3)" : null,
    });
  });
  return planes;
}

/** Piano che contiene l'elemento all'indirizzo `path` (o un suo campo). */
export function planeForPath(planes: readonly PlaneInfo[], path: Path | null): PlaneInfo | null {
  if (!path || path.length < 2) return null;
  return planes.find((p) => p.paths.some((q) => q[0] === path[0] && q[1] === path[1])) ?? null;
}

// ---------------------------------------------------------------------------
// Forme di un meccanismo
// ---------------------------------------------------------------------------

const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const scale = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const unit = (a: V2): V2 => scale(a, 1 / (Math.hypot(a[0], a[1]) || 1));
const perp = (a: V2): V2 => [-a[1], a[0]];
const angleOf = (a: V2) => (Math.atan2(a[1], a[0]) * 180) / Math.PI;
const ORIGIN: V2 = [0, 0];

/**
 * Forme del meccanismo nella posa data. Se la posa non si chiude restano albero,
 * telaio e manovella, quest'ultima come allarme.
 */
export function mechanismShapes(
  m: PlanarMechanism,
  pose: PlanarPose,
  shaftRadius: number,
): Shape[] {
  const shapes: Shape[] = [{ kind: "circle", c: ORIGIN, r: shaftRadius, role: "shaft" }];
  const p = pose.points;
  const A = p.A;
  const link = (a: V2 | undefined, b: V2 | undefined, role: Role = "link") => {
    if (a && b) shapes.push({ kind: "line", a, b, role });
  };
  const joint = (c: V2 | undefined) => {
    if (c) shapes.push({ kind: "joint", c });
  };

  if (!pose.closed) {
    if (p.G) link(ORIGIN, p.G, "ground");
    link(ORIGIN, A, "alarm");
    for (const c of [p.G, p.P]) if (c) shapes.push({ kind: "pivot", c });
    shapes.push({ kind: "pivot", c: ORIGIN });
    joint(A);
    return shapes;
  }

  switch (m.kind) {
    case "crank_direct":
      link(ORIGIN, A);
      joint(A);
      break;
    case "eccentric": {
      const d = unit(m.direction);
      const n = perp(d);
      const F = p.F as V2;
      const r = m.collar_radius;
      const reach = m.eccentricity + 2 * r;
      link(scale(d, -reach), scale(d, reach), "guide");
      shapes.push({ kind: "circle", c: A as V2, r, role: "link" });
      // Giogo: due facce perpendicolari alla guida a contatto con il disco, e l'asta.
      for (const side of [-1, 1]) {
        const face = add(F, scale(d, side * r));
        link(add(face, scale(n, -r)), add(face, scale(n, r)));
      }
      link(add(F, scale(d, r)), add(F, scale(d, 1.8 * r)));
      joint(A);
      break;
    }
    case "scotch_yoke": {
      const d = unit(m.direction);
      const n = perp(d);
      const F = p.F as V2;
      const r = m.crank_radius;
      link(scale(d, -2.2 * r), scale(d, 2.2 * r), "guide");
      link(ORIGIN, A);
      link(add(F, scale(n, -1.2 * r)), add(F, scale(n, 1.2 * r)), "slot");
      link(F, add(F, scale(d, 1.8 * r)));
      joint(A);
      break;
    }
    case "slider_crank": {
      const d = unit(m.direction);
      const n = perp(d);
      const base = scale(n, m.guide_offset);
      link(add(base, scale(d, -m.crank)), add(base, scale(d, m.rod + 1.5 * m.crank)), "guide");
      link(ORIGIN, A);
      link(A, p.B);
      shapes.push({
        kind: "block",
        c: p.B as V2,
        angleDeg: angleOf(d),
        w: Math.max(0.8 * m.crank, 2),
        h: Math.max(0.5 * m.crank, 1.5),
      });
      joint(A);
      joint(p.B);
      break;
    }
    case "slotted_lever":
      link(ORIGIN, A);
      link(p.P, p.L);
      shapes.push({ kind: "pivot", c: p.P as V2 });
      joint(A);
      joint(p.P);
      break;
    case "four_bar":
      link(ORIGIN, p.G, "ground");
      if (p.P && A && p.B) {
        shapes.push({ kind: "poly", pts: [A, p.B, p.P], closed: true, role: "coupler" });
      }
      link(ORIGIN, A);
      link(A, p.B);
      link(p.G, p.B);
      shapes.push({ kind: "pivot", c: p.G as V2 });
      joint(A);
      joint(p.B);
      joint(p.P);
      break;
  }
  shapes.push({ kind: "pivot", c: ORIGIN });
  return shapes;
}

export interface Trace {
  pts: V2[];
  /** `true` se il quadrilatero si chiude su tutto il giro: la curva si richiude. */
  closed: boolean;
}

/**
 * Traiettoria del punto di biella su un giro di manovella. Se il quadrilatero si
 * chiude solo su alcuni archi (non Grashof), un tratto aperto per arco, senza corde
 * tra estremi lontani.
 */
export function couplerTrace(m: DrawableMechanism, stepDeg = 2): Trace[] {
  const fb =
    m.kind === "four_bar"
      ? m
      : m.kind === "multi_phase_wave" && m.stage.kind === "four_bar"
        ? waveStageAsPlanar(m)
        : null;
  if (fb?.kind !== "four_bar" || !fb.coupler_point) return [];
  const points = crankCycle(fb, stepDeg).map((pose) => (pose.closed ? pose.points.P : undefined));
  if (points.every((p) => p !== undefined)) return [{ pts: points as V2[], closed: true }];
  // Si parte da una posa aperta, così un arco a cavallo di 0° resta intero.
  const start = points.indexOf(undefined);
  const runs: V2[][] = [];
  let run: V2[] = [];
  for (let i = 1; i <= points.length; i++) {
    const p = points[(start + i) % points.length];
    if (p) run.push(p);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  return runs.filter((r) => r.length > 1).map((pts) => ({ pts, closed: false }));
}

/** Forme 2D di una `radial_cam` all'angolo `phiDeg`, con profilo dal core (D008). */
export function camShapes(
  cam: RadialCam,
  phiDeg: number,
  profile: readonly V2[],
  shaftRadius: number,
): Shape[] {
  const rad = (phiDeg * Math.PI) / 180;
  const pose = solveRadialCam(cam, phiDeg);
  const rotated = profile.map((p) => rotate2(p, rad));
  const shapes: Shape[] = [
    { kind: "circle", c: ORIGIN, r: cam.base_radius, role: "pitch" },
    { kind: "poly", pts: rotated, closed: true, role: pose.valid ? "link" : "alarm" },
    {
      kind: "line",
      a: ORIGIN,
      b: rotate2([cam.base_radius * 0.85, 0], rad),
      role: "ground",
    },
    { kind: "circle", c: ORIGIN, r: shaftRadius, role: "shaft" },
  ];

  const f = cam.follower;
  if (pose.valid) {
    if (f.motion === "translating") {
      const d = unit(f.direction);
      const rVec: V2 = [d[1], -d[0]];
      const e = f.offset ?? 0;
      const guideBase = scale(rVec, e);
      const maxLift = Math.max(0, ...cam.phases.map((ph) => ph.to_lift));
      const rr = f.contact === "roller" ? (f.roller_radius ?? 0) : 0;
      const topDist = cam.base_radius + rr + maxLift + Math.max(cam.base_radius * 0.8, 6);
      shapes.push({
        kind: "line",
        a: add(guideBase, scale(d, cam.base_radius * 0.6)),
        b: add(guideBase, scale(d, topDist)),
        role: "guide",
      });
      const stemEnd = add(pose.origin, scale(d, Math.max(cam.base_radius * 0.7, 5)));
      if (f.contact === "roller") {
        shapes.push({ kind: "circle", c: pose.origin, r: rr, role: "link" });
        shapes.push({ kind: "line", a: pose.origin, b: stemEnd, role: "link" });
        shapes.push({ kind: "joint", c: pose.origin });
      } else if (f.contact === "flat") {
        const halfFace = Math.max(cam.base_radius * 0.6, 5);
        shapes.push({
          kind: "line",
          a: add(pose.origin, scale(rVec, -halfFace)),
          b: add(pose.origin, scale(rVec, halfFace)),
          role: "slot",
        });
        shapes.push({ kind: "line", a: pose.origin, b: stemEnd, role: "link" });
        shapes.push({ kind: "joint", c: pose.contact });
      } else {
        shapes.push({ kind: "line", a: pose.contact, b: stemEnd, role: "link" });
        shapes.push({ kind: "joint", c: pose.contact });
      }
    } else {
      const P = f.pivot;
      shapes.push({ kind: "line", a: ORIGIN, b: P, role: "ground" });
      if (f.contact === "flat") {
        const tip = add(P, scale(pose.dir, f.arm_length));
        shapes.push({ kind: "line", a: P, b: tip, role: "slot" });
        shapes.push({ kind: "joint", c: pose.contact });
      } else {
        shapes.push({ kind: "line", a: P, b: pose.origin, role: "link" });
        if (f.contact === "roller") {
          shapes.push({
            kind: "circle",
            c: pose.origin,
            r: f.roller_radius ?? 0,
            role: "link",
          });
        }
        shapes.push({ kind: "joint", c: pose.origin });
      }
      shapes.push({ kind: "pivot", c: P });
    }
  } else if (f.motion === "oscillating") {
    shapes.push({ kind: "line", a: ORIGIN, b: f.pivot, role: "ground" });
    shapes.push({ kind: "pivot", c: f.pivot });
  }

  shapes.push({ kind: "pivot", c: ORIGIN });
  return shapes;
}

/** Forme 2D di una `multi_phase_wave`: stadi secondari attenuati + stadio 0 in evidenza. */
export function waveShapes(wave: MultiPhaseWave, phiDeg: number, shaftRadius: number): Shape[] {
  const wp = solveWave(wave, phiDeg);
  const stagePlanar = waveStageAsPlanar(wave);
  const shapes: Shape[] = [];
  // Stadi 1..N-1 in stile attenuato sullo sfondo, poi stadio 0 in primo piano.
  for (let i = wp.segments.length - 1; i >= 1; i--) {
    const seg = wp.segments[i];
    if (!seg) continue;
    for (const s of mechanismShapes(stagePlanar, seg.pose, shaftRadius)) {
      if (s.kind === "line") shapes.push({ ...s, role: s.role === "alarm" ? "alarm" : "ground" });
      else if (s.kind === "circle" && s.role === "link") shapes.push({ ...s, role: "ground" });
      else if (s.kind === "joint") shapes.push(s);
    }
  }
  const first = wp.segments[0];
  if (first) shapes.push(...mechanismShapes(stagePlanar, first.pose, shaftRadius));
  return shapes;
}

export function shapeBounds(shapes: readonly Shape[], into?: Bounds): Bounds {
  let [x0, y0, x1, y1] = into ?? [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (c: V2, r = 0) => {
    x0 = Math.min(x0, c[0] - r);
    y0 = Math.min(y0, c[1] - r);
    x1 = Math.max(x1, c[0] + r);
    y1 = Math.max(y1, c[1] + r);
  };
  for (const s of shapes) {
    switch (s.kind) {
      case "line":
        grow(s.a);
        grow(s.b);
        break;
      case "circle":
        grow(s.c, s.r);
        break;
      case "poly":
        for (const p of s.pts) grow(p);
        break;
      case "block":
        grow(s.c, Math.hypot(s.w, s.h) / 2);
        break;
      default:
        grow(s.c);
    }
  }
  return [x0, y0, x1, y1];
}

/** Ingombro del meccanismo su tutto il giro: la vista non cambia scala durante lo scrub. */
export function mechanismBounds(
  m: DrawableMechanism,
  shaftRadius: number,
  stepDeg = 5,
  camProfile?: readonly V2[],
): Bounds {
  let b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  if (m.kind === "radial_cam") {
    const prof = camProfile ?? camProfile2D(m, 180).profile;
    for (let phi = 0; phi < 360; phi += stepDeg) {
      b = shapeBounds(camShapes(m, phi, prof, shaftRadius), b);
    }
    return b;
  }
  const planar: PlanarMechanism = m.kind === "multi_phase_wave" ? waveStageAsPlanar(m) : m;
  for (let phi = 0; phi < 360; phi += stepDeg) {
    b = shapeBounds(mechanismShapes(planar, solvePlanar(planar, phi), shaftRadius), b);
  }
  for (const t of couplerTrace(m)) {
    b = shapeBounds([{ kind: "poly", pts: t.pts, closed: t.closed, role: "trace" }], b);
  }
  return b;
}

/** Riquadro SVG `[x, y, w, h]` con margine attorno alla scena. */
export function viewBox(b: Bounds, margin = 0.12): [number, number, number, number] {
  if (!Number.isFinite(b[0])) return [-10, -10, 20, 20];
  const w = Math.max(b[2] - b[0], 1);
  const h = Math.max(b[3] - b[1], 1);
  const pad = Math.max(w, h) * margin;
  return [b[0] - pad, b[1] - pad, w + 2 * pad, h + 2 * pad];
}
