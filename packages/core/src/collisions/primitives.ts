/**
 * Primitive analitiche 3D (OBB, cilindri orientati, AABB) per il motore collisioni
 * in `packages/core` (TS puro, zero dipendenze da DOM o Three.js — D008).
 */
import { add, cross, dot, norm, scale, sub, unit, type V3 } from "../vec";

/** Tolleranza di contatto (mm): superfici a sfioro (penetrazione ≤ 1 µm) non collidono. */
export const CONTACT_EPS = 1e-3;

export interface Aabb3D {
  readonly min: V3;
  readonly max: V3;
}

export interface Obb3D {
  readonly kind: "obb";
  readonly center: V3;
  /** Terna ortonormale destrorsa `[u, v, w]` nello spazio mondo. */
  readonly axes: readonly [V3, V3, V3];
  readonly halfExtents: V3;
  readonly aabb: Aabb3D;
}

export interface Cyl3D {
  readonly kind: "cylinder";
  readonly center: V3;
  /** Versore dell'asse del cilindro nello spazio mondo. */
  readonly axis: V3;
  readonly radius: number;
  readonly halfHeight: number;
  readonly aabb: Aabb3D;
}

export type Envelope3D = Obb3D | Cyl3D;

// ---------------------------------------------------------------------------
// Costruttori e AABB esatti
// ---------------------------------------------------------------------------

export function makeObb(center: V3, axes: readonly [V3, V3, V3], halfExtents: V3): Obb3D {
  const [u, v, w] = axes;
  const [hx, hy, hz] = halfExtents;
  const ex = Math.abs(u[0]) * hx + Math.abs(v[0]) * hy + Math.abs(w[0]) * hz;
  const ey = Math.abs(u[1]) * hx + Math.abs(v[1]) * hy + Math.abs(w[1]) * hz;
  const ez = Math.abs(u[2]) * hx + Math.abs(v[2]) * hy + Math.abs(w[2]) * hz;
  return {
    kind: "obb",
    center,
    axes,
    halfExtents,
    aabb: {
      min: [center[0] - ex, center[1] - ey, center[2] - ez],
      max: [center[0] + ex, center[1] + ey, center[2] + ez],
    },
  };
}

export function obbFromAabb(box: Aabb3D): Obb3D {
  const center: V3 = [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
  const halfExtents: V3 = [
    Math.max(0, (box.max[0] - box.min[0]) / 2),
    Math.max(0, (box.max[1] - box.min[1]) / 2),
    Math.max(0, (box.max[2] - box.min[2]) / 2),
  ];
  return {
    kind: "obb",
    center,
    axes: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    halfExtents,
    aabb: box,
  };
}

export function makeCylinder(center: V3, axis: V3, radius: number, halfHeight: number): Cyl3D {
  const ax = unit(axis) ?? ([0, 0, 1] as V3);
  const ext = (i: 0 | 1 | 2) => {
    const a = ax[i];
    return Math.abs(a) * halfHeight + radius * Math.sqrt(Math.max(0, 1 - a * a));
  };
  const ex = ext(0);
  const ey = ext(1);
  const ez = ext(2);
  return {
    kind: "cylinder",
    center,
    axis: ax,
    radius,
    halfHeight,
    aabb: {
      min: [center[0] - ex, center[1] - ey, center[2] - ez],
      max: [center[0] + ex, center[1] + ey, center[2] + ez],
    },
  };
}

// ---------------------------------------------------------------------------
// Operazioni AABB
// ---------------------------------------------------------------------------

export function aabbOverlaps(a: Aabb3D, b: Aabb3D, eps = CONTACT_EPS): boolean {
  return (
    a.max[0] > b.min[0] + eps &&
    a.min[0] < b.max[0] - eps &&
    a.max[1] > b.min[1] + eps &&
    a.min[1] < b.max[1] - eps &&
    a.max[2] > b.min[2] + eps &&
    a.min[2] < b.max[2] - eps
  );
}

export function aabbIntersection(a: Aabb3D, b: Aabb3D): Aabb3D | null {
  const min: V3 = [
    Math.max(a.min[0], b.min[0]),
    Math.max(a.min[1], b.min[1]),
    Math.max(a.min[2], b.min[2]),
  ];
  const max: V3 = [
    Math.min(a.max[0], b.max[0]),
    Math.min(a.max[1], b.max[1]),
    Math.min(a.max[2], b.max[2]),
  ];
  if (min[0] >= max[0] || min[1] >= max[1] || min[2] >= max[2]) return null;
  return { min, max };
}

/**
 * Massima sporgenza di `env` fuori da `box` (mm). `0` se contenuto entro `eps`.
 * Esatto per OBB e cilindri finiti perché `env.aabb` è l'inviluppo stretto lungo X, Y, Z.
 */
export function envelopeProtrusionOutsideAabb(
  env: Envelope3D,
  box: Aabb3D,
  eps = CONTACT_EPS,
): number {
  let maxOut = 0;
  for (let i = 0; i < 3; i++) {
    const lo = (box.min[i] ?? 0) - (env.aabb.min[i] ?? 0);
    const hi = (env.aabb.max[i] ?? 0) - (box.max[i] ?? 0);
    if (lo > maxOut) maxOut = lo;
    if (hi > maxOut) maxOut = hi;
  }
  return maxOut > eps ? maxOut : 0;
}

export function envelopeContainedInAabb(env: Envelope3D, box: Aabb3D, eps = CONTACT_EPS): boolean {
  return envelopeProtrusionOutsideAabb(env, box, eps) === 0;
}

export function pointInAabb(p: V3, box: Aabb3D, eps = CONTACT_EPS): boolean {
  return (
    p[0] >= box.min[0] - eps &&
    p[0] <= box.max[0] + eps &&
    p[1] >= box.min[1] - eps &&
    p[1] <= box.max[1] + eps &&
    p[2] >= box.min[2] - eps &&
    p[2] <= box.max[2] + eps
  );
}

export function pointInEnvelope(p: V3, env: Envelope3D, eps = CONTACT_EPS): boolean {
  const d = sub(p, env.center);
  if (env.kind === "obb") {
    return (
      Math.abs(dot(d, env.axes[0])) <= env.halfExtents[0] + eps &&
      Math.abs(dot(d, env.axes[1])) <= env.halfExtents[1] + eps &&
      Math.abs(dot(d, env.axes[2])) <= env.halfExtents[2] + eps
    );
  }
  const axial = dot(d, env.axis);
  if (Math.abs(axial) > env.halfHeight + eps) return false;
  const perp = sub(d, scale(env.axis, axial));
  return norm(perp) <= env.radius + eps;
}

// ---------------------------------------------------------------------------
// Proiezioni su asse generico (SAT)
// ---------------------------------------------------------------------------

function obbProjectRadius(obb: Obb3D, axisUnit: V3): number {
  return (
    Math.abs(dot(axisUnit, obb.axes[0])) * obb.halfExtents[0] +
    Math.abs(dot(axisUnit, obb.axes[1])) * obb.halfExtents[1] +
    Math.abs(dot(axisUnit, obb.axes[2])) * obb.halfExtents[2]
  );
}

function cylProjectRadius(cyl: Cyl3D, axisUnit: V3): number {
  const c = Math.abs(dot(axisUnit, cyl.axis));
  return c * cyl.halfHeight + cyl.radius * Math.sqrt(Math.max(0, 1 - c * c));
}

// ---------------------------------------------------------------------------
// Narrow-phase: OBB vs OBB (SAT 15 assi)
// ---------------------------------------------------------------------------

/** Penetrazione stimata (mm) tra due OBB (`0` se separati entro `eps`). */
export function obbVsObb(a: Obb3D, b: Obb3D, eps = CONTACT_EPS): number {
  if (!aabbOverlaps(a.aabb, b.aabb, eps)) return 0;
  const t = sub(b.center, a.center);
  let minOverlap = Infinity;

  const testAxis = (raw: V3): boolean => {
    const n = norm(raw);
    if (n < 1e-8) return true;
    const L = scale(raw, 1 / n);
    const overlap = obbProjectRadius(a, L) + obbProjectRadius(b, L) - Math.abs(dot(t, L));
    if (overlap <= eps) return false;
    if (overlap < minOverlap) minOverlap = overlap;
    return true;
  };

  for (let i = 0; i < 3; i++) {
    if (!testAxis(a.axes[i] as V3)) return 0;
    if (!testAxis(b.axes[i] as V3)) return 0;
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!testAxis(cross(a.axes[i] as V3, b.axes[j] as V3))) return 0;
    }
  }
  return Number.isFinite(minOverlap) ? minOverlap : 0;
}

// ---------------------------------------------------------------------------
// Narrow-phase: Cilindro vs OBB (distanza esatta segmento-AABB + SAT)
// ---------------------------------------------------------------------------

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Punto più vicino tra il segmento `c + t·d` (`t ∈ [-halfH, halfH]`) e l'AABB `[-h, h]`.
 * Usa la convessità a tratti della distanza quadratica (esatto, O(1)).
 */
function closestSegmentToOriginBox(
  c: V3,
  d: V3,
  halfH: number,
  h: V3,
): { distSq: number; segPt: V3; boxPt: V3 } {
  const ts: number[] = [-halfH, halfH];
  for (let k = 0; k < 3; k++) {
    const dk = d[k] ?? 0;
    if (Math.abs(dk) < 1e-12) continue;
    const ck = c[k] ?? 0;
    const hk = h[k] ?? 0;
    for (const bound of [-hk, hk]) {
      const t = (bound - ck) / dk;
      if (t > -halfH && t < halfH) ts.push(t);
    }
  }
  ts.sort((a, b) => a - b);

  const evalAt = (t: number) => {
    const sx = c[0] + t * d[0];
    const sy = c[1] + t * d[1];
    const sz = c[2] + t * d[2];
    const bx = clamp(sx, -h[0], h[0]);
    const by = clamp(sy, -h[1], h[1]);
    const bz = clamp(sz, -h[2], h[2]);
    const dx = sx - bx;
    const dy = sy - by;
    const dz = sz - bz;
    return {
      distSq: dx * dx + dy * dy + dz * dz,
      segPt: [sx, sy, sz] as V3,
      boxPt: [bx, by, bz] as V3,
    };
  };

  let best = evalAt(-halfH);
  const endEval = evalAt(halfH);
  if (endEval.distSq < best.distSq) best = endEval;

  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i] ?? -halfH;
    const t1 = ts[i + 1] ?? halfH;
    if (t1 - t0 < 1e-12) continue;
    const mid = (t0 + t1) / 2;
    let qa = 0;
    let qb = 0;
    for (let k = 0; k < 3; k++) {
      const ck = c[k] ?? 0;
      const dk = d[k] ?? 0;
      const hk = h[k] ?? 0;
      const pm = ck + mid * dk;
      if (pm < -hk) {
        qa += dk * dk;
        qb += dk * (ck + hk);
      } else if (pm > hk) {
        qa += dk * dk;
        qb += dk * (ck - hk);
      }
    }
    const tStar = qa > 1e-12 ? clamp(-qb / qa, t0, t1) : mid;
    const cand = evalAt(tStar);
    if (cand.distSq < best.distSq) best = cand;
  }
  return best;
}

/** Penetrazione stimata (mm) tra cilindro orientato e OBB (`0` se separati entro `eps`). */
export function cylVsObb(cyl: Cyl3D, obb: Obb3D, eps = CONTACT_EPS): number {
  if (!aabbOverlaps(cyl.aabb, obb.aabb, eps)) return 0;
  const rel = sub(cyl.center, obb.center);
  const cL: V3 = [dot(rel, obb.axes[0]), dot(rel, obb.axes[1]), dot(rel, obb.axes[2])];
  const dL: V3 = [
    dot(cyl.axis, obb.axes[0]),
    dot(cyl.axis, obb.axes[1]),
    dot(cyl.axis, obb.axes[2]),
  ];
  const h = obb.halfExtents;
  let minOverlap = Infinity;

  // 1. I 3 assi delle facce dell'OBB
  for (let k = 0; k < 3; k++) {
    const dk = dL[k] ?? 0;
    const cylExt = Math.abs(dk) * cyl.halfHeight + cyl.radius * Math.sqrt(Math.max(0, 1 - dk * dk));
    const ov = (h[k] ?? 0) + cylExt - Math.abs(cL[k] ?? 0);
    if (ov <= eps) return 0;
    if (ov < minOverlap) minOverlap = ov;
  }

  // 2. Asse del cilindro
  const obbExtD = Math.abs(dL[0]) * h[0] + Math.abs(dL[1]) * h[1] + Math.abs(dL[2]) * h[2];
  const ovD = obbExtD + cyl.halfHeight - Math.abs(dot(cL, dL));
  if (ovD <= eps) return 0;
  if (ovD < minOverlap) minOverlap = ovD;

  // 3. Prodotti vettoriali asse cilindro × assi OBB
  const unitAxes: readonly V3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (const ax of unitAxes) {
    const cr = cross(dL, ax);
    const n = norm(cr);
    if (n < 1e-8) continue;
    const L = scale(cr, 1 / n);
    const obbExt = Math.abs(L[0]) * h[0] + Math.abs(L[1]) * h[1] + Math.abs(L[2]) * h[2];
    // L ⊥ dL → proiezione cilindro = radius
    const ov = obbExt + cyl.radius - Math.abs(dot(cL, L));
    if (ov <= eps) return 0;
    if (ov < minOverlap) minOverlap = ov;
  }

  // 4. Distanza esatta tra segmento asse cilindro e AABB locale
  const closest = closestSegmentToOriginBox(cL, dL, cyl.halfHeight, h);
  const dist = Math.sqrt(closest.distSq);
  if (dist >= cyl.radius - eps) return 0;
  if (dist > 1e-8) {
    const L = scale(sub(closest.segPt, closest.boxPt), 1 / dist);
    const obbExt = Math.abs(L[0]) * h[0] + Math.abs(L[1]) * h[1] + Math.abs(L[2]) * h[2];
    const cosL = Math.abs(dot(L, dL));
    const cylExt = cosL * cyl.halfHeight + cyl.radius * Math.sqrt(Math.max(0, 1 - cosL * cosL));
    const ov = obbExt + cylExt - Math.abs(dot(cL, L));
    if (ov <= eps) return 0;
    if (ov < minOverlap) minOverlap = ov;
  }

  return Math.min(minOverlap, cyl.radius - dist);
}

// ---------------------------------------------------------------------------
// Narrow-phase: Cilindro vs Cilindro
// ---------------------------------------------------------------------------

/** Punti più vicini tra due segmenti finiti `c1 ± h1·d1` e `c2 ± h2·d2`. */
function closestSegmentSegment(
  c1: V3,
  d1: V3,
  h1: number,
  c2: V3,
  d2: V3,
  h2: number,
): { p1: V3; p2: V3; dist: number } {
  const r = sub(c1, c2);
  const b = dot(d1, d2);
  const d = dot(d1, r);
  const e = dot(d2, r);
  const denom = 1 - b * b;
  let s = 0;
  let t = 0;
  if (denom > 1e-12) {
    s = clamp((b * e - d) / denom, -h1, h1);
  }
  t = clamp(b * s + e, -h2, h2);
  s = clamp(b * t - d, -h1, h1);
  const p1 = add(c1, scale(d1, s));
  const p2 = add(c2, scale(d2, t));
  return { p1, p2, dist: norm(sub(p1, p2)) };
}

/** Penetrazione stimata (mm) tra due cilindri orientati (`0` se separati entro `eps`). */
export function cylVsCyl(a: Cyl3D, b: Cyl3D, eps = CONTACT_EPS): number {
  if (!aabbOverlaps(a.aabb, b.aabb, eps)) return 0;
  const delta = sub(b.center, a.center);
  const cosA = dot(a.axis, b.axis);

  // Caso assi paralleli (esatto)
  if (Math.abs(cosA) > 1 - 1e-7) {
    const axial = Math.abs(dot(delta, a.axis));
    const ovAx = a.halfHeight + b.halfHeight - axial;
    if (ovAx <= eps) return 0;
    const perp = sub(delta, scale(a.axis, dot(delta, a.axis)));
    const ovRad = a.radius + b.radius - norm(perp);
    if (ovRad <= eps) return 0;
    return Math.min(ovAx, ovRad);
  }

  let minOverlap = Infinity;
  const testAxis = (raw: V3): boolean => {
    const n = norm(raw);
    if (n < 1e-8) return true;
    const L = scale(raw, 1 / n);
    const ov = cylProjectRadius(a, L) + cylProjectRadius(b, L) - Math.abs(dot(delta, L));
    if (ov <= eps) return false;
    if (ov < minOverlap) minOverlap = ov;
    return true;
  };

  if (!testAxis(a.axis)) return 0;
  if (!testAxis(b.axis)) return 0;
  if (!testAxis(cross(a.axis, b.axis))) return 0;

  const closest = closestSegmentSegment(
    a.center,
    a.axis,
    a.halfHeight,
    b.center,
    b.axis,
    b.halfHeight,
  );
  if (closest.dist >= a.radius + b.radius - eps) return 0;
  if (closest.dist > 1e-8 && !testAxis(sub(closest.p2, closest.p1))) return 0;

  return Math.min(minOverlap, a.radius + b.radius - closest.dist);
}

// ---------------------------------------------------------------------------
// Dispatch generale e copertura corridoi `exit_ports`
// ---------------------------------------------------------------------------

/** Penetrazione stimata (mm) tra due inviluppi (`0` se separati entro `eps`). */
export function envelopesIntersect(a: Envelope3D, b: Envelope3D, eps = CONTACT_EPS): number {
  if (!aabbOverlaps(a.aabb, b.aabb, eps)) return 0;
  if (a.kind === "obb" && b.kind === "obb") return obbVsObb(a, b, eps);
  if (a.kind === "cylinder" && b.kind === "obb") return cylVsObb(a, b, eps);
  if (a.kind === "obb" && b.kind === "cylinder") return cylVsObb(b, a, eps);
  return cylVsCyl(a as Cyl3D, b as Cyl3D, eps);
}

/**
 * Verifica se la porzione di `env` che interseca una parete `slab` del supporto
 * è interamente contenuta nei corridoi `ports` (unione di `exit_ports`).
 * Restituisce `true` se `env` non interseca `slab` oppure se l'intersezione passa
 * interamente dentro i corridoi consentiti.
 */
export function envelopeSlabCoveredByPorts(
  env: Envelope3D,
  slab: Aabb3D,
  ports: readonly Envelope3D[],
  eps = CONTACT_EPS,
): boolean {
  const slabObb = obbFromAabb(slab);
  if (envelopesIntersect(env, slabObb, eps) <= 0) return true;
  if (ports.length === 0) return false;

  const portTol = 0.05;
  const inAnyPort = (p: V3) => ports.some((port) => pointInEnvelope(p, port, portTol));

  // Piccolo margine interno per campionare punti strettamente dentro la parete.
  const innerSlab: Aabb3D = {
    min: [slab.min[0] + eps, slab.min[1] + eps, slab.min[2] + eps],
    max: [slab.max[0] - eps, slab.max[1] - eps, slab.max[2] - eps],
  };
  const useSlab =
    innerSlab.min[0] < innerSlab.max[0] &&
    innerSlab.min[1] < innerSlab.max[1] &&
    innerSlab.min[2] < innerSlab.max[2]
      ? innerSlab
      : slab;

  let tested = 0;
  if (env.kind === "cylinder") {
    // Base ortonormale per gli anelli radiali del cilindro
    const ax = env.axis;
    const ref: V3 = Math.abs(dot(ax, [1, 0, 0])) > 0.9 ? [0, 1, 0] : [1, 0, 0];
    const r1 = unit(sub(ref, scale(ax, dot(ref, ax)))) ?? ([0, 0, 1] as V3);
    const r2 = cross(ax, r1);
    const stepsAxial = 9;
    const stepsAngle = 8;
    for (let ia = 0; ia <= stepsAxial; ia++) {
      const t = -env.halfHeight + (2 * env.halfHeight * ia) / stepsAxial;
      const basePt = add(env.center, scale(ax, t));
      if (pointInAabb(basePt, useSlab, 0)) {
        tested++;
        if (!inAnyPort(basePt)) return false;
      }
      for (let ir = 0; ir < stepsAngle; ir++) {
        const ang = (2 * Math.PI * ir) / stepsAngle;
        const pt = add(
          basePt,
          add(scale(r1, env.radius * Math.cos(ang)), scale(r2, env.radius * Math.sin(ang))),
        );
        if (pointInAabb(pt, useSlab, 0)) {
          tested++;
          if (!inAnyPort(pt)) return false;
        }
      }
    }
  } else {
    const [u, v, w] = env.axes;
    const [hx, hy, hz] = env.halfExtents;
    const grid = [-1, -0.5, 0, 0.5, 1];
    for (const sx of grid) {
      for (const sy of grid) {
        for (const sz of grid) {
          const pt = add(
            env.center,
            add(scale(u, sx * hx), add(scale(v, sy * hy), scale(w, sz * hz))),
          );
          if (pointInAabb(pt, useSlab, 0)) {
            tested++;
            if (!inAnyPort(pt)) return false;
          }
        }
      }
    }
  }

  // Se l'inviluppo interseca lo slab ma la griglia discreta non ha centrato punti interni
  // (es. intersezione molto sottile su uno spigolo), verifica il centro dell'intersezione AABB.
  if (tested === 0) {
    const inter = aabbIntersection(env.aabb, slab);
    if (!inter) return true;
    const mid: V3 = [
      (inter.min[0] + inter.max[0]) / 2,
      (inter.min[1] + inter.max[1]) / 2,
      (inter.min[2] + inter.max[2]) / 2,
    ];
    return inAnyPort(mid);
  }
  return true;
}
