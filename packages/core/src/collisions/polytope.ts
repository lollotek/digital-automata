/**
 * Poliedri convessi per la verifica analitica dei corridoi `exit_ports` (M4).
 *
 * Un poliedro è descritto dalle sue facce (poligoni) e dai semispazi `n·x ≤ d`.
 * I vertici dell'intersezione di due poliedri convessi stanno tutti sul bordo delle facce
 * dell'uno ritagliate dai semispazi dell'altro: ritagliando le facce di entrambi si ottengono
 * esattamente i vertici di `A ∩ B`, senza campionamenti.
 */
import { add, cross, dot, scale, sub, unit, type V3 } from "../vec";
import type { Aabb3D, Cyl3D, Envelope3D, Obb3D } from "./primitives";

export interface HalfSpace {
  readonly n: V3;
  readonly d: number;
}

export interface ConvexPolytope {
  readonly faces: readonly (readonly V3[])[];
  readonly planes: readonly HalfSpace[];
}

/**
 * Numero di lati del prisma circoscritto che approssima un cilindro. Il prisma contiene il
 * cilindro (stima conservativa): lo scarto massimo è `r · (1/cos(π/N) − 1)` ≈ `0,5 %` di `r`.
 */
export const CYLINDER_PRISM_SIDES = 32;

/** Poliedro di un box centrato in `center` con assi ortonormali `axes` e semi-estensioni `h`. */
function boxPolytope(center: V3, axes: readonly [V3, V3, V3], h: V3): ConvexPolytope {
  const [u, v, w] = axes;
  const corner = (sx: number, sy: number, sz: number): V3 =>
    add(center, add(scale(u, sx * h[0]), add(scale(v, sy * h[1]), scale(w, sz * h[2]))));
  const faces: V3[][] = [
    [corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1), corner(1, -1, 1)],
    [corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1)],
    [corner(-1, 1, -1), corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1)],
    [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)],
    [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)],
    [corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), corner(1, -1, -1)],
  ];
  const planes: HalfSpace[] = [];
  for (let k = 0; k < 3; k++) {
    const a = axes[k] as V3;
    const c = dot(a, center);
    const hk = h[k] ?? 0;
    planes.push({ n: a, d: c + hk });
    planes.push({ n: scale(a, -1), d: -c + hk });
  }
  return { faces, planes };
}

export function aabbPolytope(box: Aabb3D): ConvexPolytope {
  const center: V3 = [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
  const h: V3 = [
    (box.max[0] - box.min[0]) / 2,
    (box.max[1] - box.min[1]) / 2,
    (box.max[2] - box.min[2]) / 2,
  ];
  return boxPolytope(
    center,
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    h,
  );
}

function obbPolytope(obb: Obb3D): ConvexPolytope {
  return boxPolytope(obb.center, obb.axes, obb.halfExtents);
}

/** Prisma a `CYLINDER_PRISM_SIDES` lati circoscritto al cilindro (lo contiene). */
function cylinderPolytope(cyl: Cyl3D): ConvexPolytope {
  const ax = cyl.axis;
  const ref: V3 = Math.abs(ax[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const r1 = unit(sub(ref, scale(ax, dot(ref, ax)))) ?? ([0, 0, 1] as V3);
  const r2 = cross(ax, r1);
  const n = CYLINDER_PRISM_SIDES;
  const apothem = cyl.radius;
  const circR = cyl.radius / Math.cos(Math.PI / n);
  const top = add(cyl.center, scale(ax, cyl.halfHeight));
  const bottom = add(cyl.center, scale(ax, -cyl.halfHeight));
  const ring = (base: V3): V3[] => {
    const pts: V3[] = [];
    for (let i = 0; i < n; i++) {
      // Vertici a metà tra le normali delle facce laterali (prisma circoscritto).
      const ang = (2 * Math.PI * (i + 0.5)) / n;
      pts.push(add(base, add(scale(r1, circR * Math.cos(ang)), scale(r2, circR * Math.sin(ang)))));
    }
    return pts;
  };
  const topRing = ring(top);
  const bottomRing = ring(bottom);
  const faces: V3[][] = [topRing, [...bottomRing].reverse()];
  const planes: HalfSpace[] = [
    { n: ax, d: dot(ax, top) },
    { n: scale(ax, -1), d: -dot(ax, bottom) },
  ];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push([bottomRing[i] as V3, bottomRing[j] as V3, topRing[j] as V3, topRing[i] as V3]);
    const ang = (2 * Math.PI * (i + 1)) / n;
    const normal = add(scale(r1, Math.cos(ang)), scale(r2, Math.sin(ang)));
    planes.push({ n: normal, d: dot(normal, cyl.center) + apothem });
  }
  return { faces, planes };
}

export function envelopePolytope(env: Envelope3D): ConvexPolytope {
  return env.kind === "obb" ? obbPolytope(env) : cylinderPolytope(env);
}

/** Ritaglio Sutherland–Hodgman di un poligono convesso contro il semispazio `n·x ≤ d`. */
function clipPolygon(poly: readonly V3[], plane: HalfSpace): V3[] {
  const out: V3[] = [];
  const len = poly.length;
  for (let i = 0; i < len; i++) {
    const a = poly[i] as V3;
    const b = poly[(i + 1) % len] as V3;
    const da = dot(plane.n, a) - plane.d;
    const db = dot(plane.n, b) - plane.d;
    const aIn = da <= 0;
    const bIn = db <= 0;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = da / (da - db);
      out.push(add(a, scale(sub(b, a), t)));
    }
  }
  return out;
}

function clipFaces(
  faces: readonly (readonly V3[])[],
  planes: readonly HalfSpace[],
  sink: V3[],
): void {
  for (const face of faces) {
    let poly: V3[] = [...face];
    for (const plane of planes) {
      poly = clipPolygon(poly, plane);
      if (poly.length === 0) break;
    }
    for (const p of poly) sink.push(p);
  }
}

/** Vertici di `A ∩ B` (vuoto se i due poliedri non si intersecano). */
export function intersectionVertices(a: ConvexPolytope, b: ConvexPolytope): V3[] {
  const pts: V3[] = [];
  clipFaces(a.faces, b.planes, pts);
  clipFaces(b.faces, a.planes, pts);
  return pts;
}

/** Distanza (mm) di cui il punto `p` sporge fuori dall'inviluppo convesso `env` (`≤ 0` se dentro). */
export function pointExcessOutside(p: V3, env: Envelope3D): number {
  const d = sub(p, env.center);
  if (env.kind === "obb") {
    let ex = -Infinity;
    for (let k = 0; k < 3; k++) {
      const e = Math.abs(dot(d, env.axes[k] as V3)) - (env.halfExtents[k] ?? 0);
      if (e > ex) ex = e;
    }
    return ex;
  }
  const axial = dot(d, env.axis);
  const radial = Math.hypot(...sub(d, scale(env.axis, axial)));
  return Math.max(Math.abs(axial) - env.halfHeight, radial - env.radius);
}
