/** Operazioni minime su vettori 3D (mm), senza dipendenze. */

export type V3 = readonly [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: V3): number => Math.hypot(a[0], a[1], a[2]);

/** Versore di `a`, oppure `null` se `a` è (quasi) nullo. */
export function unit(a: V3, eps = 1e-12): V3 | null {
  const n = norm(a);
  return n < eps ? null : scale(a, 1 / n);
}

/** Retta `p + t·d` con `d` versore. */
export interface Line {
  readonly point: V3;
  readonly dir: V3;
}

/**
 * Punti più vicini tra due rette non parallele: parametri `t1`, `t2` e distanza.
 * Restituisce `null` se le rette sono parallele.
 */
export function closestPoints(
  l1: Line,
  l2: Line,
): { t1: number; t2: number; distance: number; p1: V3; p2: V3 } | null {
  const w = sub(l1.point, l2.point);
  const b = dot(l1.dir, l2.dir);
  const denom = 1 - b * b;
  if (denom < 1e-12) return null;
  const d = dot(l1.dir, w);
  const e = dot(l2.dir, w);
  const t1 = (b * e - d) / denom;
  const t2 = (e - b * d) / denom;
  const p1 = add(l1.point, scale(l1.dir, t1));
  const p2 = add(l2.point, scale(l2.dir, t2));
  return { t1, t2, distance: norm(sub(p1, p2)), p1, p2 };
}
