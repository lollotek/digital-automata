/**
 * Scena 2D di un piano (spec.md §3.3): elenco dei piani del progetto e forme da
 * disegnare per ogni meccanismo planare a un dato θ.
 *
 * Le posizioni vengono dal core (`solvePlanar`, `spurGearProfile`, D008); qui si
 * decide solo come rappresentarle: membri come segmenti, giunti, guide, telaio.
 * Coordinate del piano `[u, v]` in mm, `v` verso l'alto.
 */
import {
  crankCycle,
  PLANAR_KINDS,
  type PlanarKind,
  type PlanarPose,
  solvePlanar,
  type V2,
} from "@da/core";
import type { Automa } from "@da/schema";
import type { Path } from "../project/paths";

type Mechanism = Automa["mechanisms"][number];
export type DrawableMechanism = Extract<Mechanism, { kind: PlanarKind }>;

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
  kind: "mechanisms" | "spur_pair" | "unavailable";
  /** Elementi del progetto disegnati nel piano (per collegare editor e vista). */
  paths: Path[];
  mechanismIds: string[];
  transmissionId: string | null;
  /** Perché il piano non si disegna ancora. */
  note: string | null;
}

export const isDrawable = (m: Mechanism): m is DrawableMechanism =>
  (PLANAR_KINDS as readonly string[]).includes(m.kind);

const fmt = (x: number) => (Math.round(x * 100) / 100).toString().replace(".", ",");

/**
 * Un piano per ogni gruppo di meccanismi planari attivi sullo stesso albero, quota e
 * asse `u` (i livelli `layer` si sovrappongono nello stesso disegno), uno per ogni
 * coppia cilindrica; camme, onde, coniche e meccanismi disattivati compaiono con una nota.
 */
export function listPlanes(data: Automa): PlaneInfo[] {
  const planes: PlaneInfo[] = [];
  const groups = new Map<string, PlaneInfo>();
  data.mechanisms.forEach((m, i) => {
    const detail = `${m.shaft_id} · quota ${fmt(m.axial_position)} mm`;
    const path: Path = ["mechanisms", i];
    if (!isDrawable(m) || !m.enabled) {
      planes.push({
        key: `m:${m.id}`,
        label: m.id,
        detail,
        kind: "unavailable",
        paths: [path],
        mechanismIds: [m.id],
        transmissionId: null,
        note: !m.enabled
          ? "meccanismo disattivato"
          : m.kind === "radial_cam"
            ? "le camme si disegnano dalla M2"
            : "le onde multi-fase si disegnano dalla M2",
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
    const spur = t.kind === "spur_pair";
    planes.push({
      key: `t:${t.id}`,
      label: t.id,
      detail:
        "driver_shaft_id" in t && "driven_shaft_id" in t
          ? `${t.driver_shaft_id} → ${t.driven_shaft_id}`
          : "",
      kind: spur ? "spur_pair" : "unavailable",
      paths: [["transmissions", i]],
      mechanismIds: [],
      transmissionId: t.id,
      note: spur
        ? null
        : t.kind === "bevel_pair_90"
          ? "le ruote coniche si vedono nella viewport 3D (M3)"
          : "pignone-cremagliera dalla M2",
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
  m: DrawableMechanism,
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
  if (m.kind !== "four_bar" || !m.coupler_point) return [];
  const points = crankCycle(m, stepDeg).map((pose) => (pose.closed ? pose.points.P : undefined));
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
export function mechanismBounds(m: DrawableMechanism, shaftRadius: number, stepDeg = 5): Bounds {
  let b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (let phi = 0; phi < 360; phi += stepDeg) {
    b = shapeBounds(mechanismShapes(m, solvePlanar(m, phi), shaftRadius), b);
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
