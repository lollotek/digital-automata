/**
 * Raccordi stampabili e primitive 2D per fori calibrati (`d_shaft`, `circlip`,
 * denti a incastro per pannelli) — docs/spec.md §3.6, M5.
 */
import type { Automa, FabricationPartIR, V2 } from "./types";

export interface Bounds2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Bounding box 2D di una `FabricationPartIR` (condiviso da SVG, DXF e test). */
export function partBounds2D(part: FabricationPartIR): Bounds2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (pts: readonly V2[]) => {
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  };
  visit(part.outer);
  for (const h of part.holes) visit(h);
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  return { minX, minY, maxX, maxY };
}

/**
 * Contorno 2D a stadio (biella/leva arrotondata) tra `(0, 0)` e `(length, 0)`
 * con larghezza `width` (raggio estremità = `width / 2`).
 */
export function linkContour2D(length: number, width: number, arcSegments = 16): V2[] {
  const r = width / 2;
  const len = Math.max(0.5, length);
  const pts: V2[] = [];
  // Semicerchio destro centrato in (len, 0) da -π/2 a +π/2
  for (let i = 0; i <= arcSegments; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / arcSegments;
    pts.push([len + r * Math.cos(a), r * Math.sin(a)]);
  }
  // Semicerchio sinistro centrato in (0, 0) da +π/2 a +3π/2
  for (let i = 0; i <= arcSegments; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / arcSegments;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return orientContour2D(pts, true);
}

/** Trasla un contorno 2D di `offset` (mm) mantenendone l'orientamento. */
export function translateContour2D(pts: readonly V2[], offset: V2): V2[] {
  return pts.map(([x, y]) => [x + offset[0], y + offset[1]]);
}

/**
 * Asola (foro a stadio, orientamento orario) lungo `+X` con centri delle estremità in
 * `(x0, 0)` e `(x1, 0)` e larghezza `width`.
 */
export function slotContour2D(x0: number, x1: number, width: number, arcSegments = 12): V2[] {
  const stadium = linkContour2D(Math.max(0, x1 - x0), width, arcSegments);
  return orientContour2D(translateContour2D(stadium, [x0, 0]), false);
}

/** Area con segno di un poligono chiuso (positivo = antiorario / CCW). */
export function signedArea2D(pts: readonly V2[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] as V2;
    const b = pts[(i + 1) % pts.length] as V2;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area;
}

/** Rimuove vertici consecutivi duplicati (entro `eps`) e garantisce almeno 3 punti. */
export function cleanPolygon2D(pts: readonly V2[], eps = 1e-6): V2[] {
  const out: V2[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > eps) {
      out.push([p[0], p[1]]);
    }
  }
  while (out.length > 2) {
    const first = out[0] as V2;
    const last = out[out.length - 1] as V2;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) out.pop();
    else break;
  }
  return out;
}

/** Orienta un contorno in senso antiorario (esterno) o orario (foro). */
export function orientContour2D(pts: readonly V2[], ccw: boolean): V2[] {
  const cleaned = cleanPolygon2D(pts);
  const area = signedArea2D(cleaned);
  if ((ccw && area < 0) || (!ccw && area > 0)) return [...cleaned].reverse();
  return cleaned;
}

/** Cerchio 2D centrato in `(cx, cy)` con raggio `radius` (default CCW). */
export function circleContour2D(
  radius: number,
  segments = 48,
  center: V2 = [0, 0],
  ccw = true,
): V2[] {
  const pts: V2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    pts.push([center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]);
  }
  return orientContour2D(pts, ccw);
}

/** Rettangolo 2D centrato in `(cx, cy)` con dimensioni `[w, h]`. */
export function rectContour2D(w: number, h: number, center: V2 = [0, 0], ccw = true): V2[] {
  const hw = w / 2;
  const hh = h / 2;
  const pts: V2[] = [
    [center[0] - hw, center[1] - hh],
    [center[0] + hw, center[1] - hh],
    [center[0] + hw, center[1] + hh],
    [center[0] - hw, center[1] + hh],
  ];
  return orientContour2D(pts, ccw);
}

/**
 * Sezione 2D a D (cerchio di raggio `radius` tagliato sul lato `+X` a `x = radius - flatDepth`).
 * Usata sia per gli alberi stampati (`d_shaft`, `ccw = true`) sia per i fori a D (`ccw = false`).
 */
export function dProfileContour2D(
  radius: number,
  flatDepth: number,
  segments = 48,
  center: V2 = [0, 0],
  ccw = true,
): V2[] {
  if (!(flatDepth > 0) || flatDepth >= radius * 1.8) {
    return circleContour2D(radius, segments, center, ccw);
  }
  const xCut = radius - flatDepth;
  const alpha = Math.acos(Math.max(-1, Math.min(1, xCut / radius)));
  const yCut = radius * Math.sin(alpha);
  const pts: V2[] = [];
  // Arco da +alpha a (2π - alpha) in senso antiorario, poi segmento piatto verticale a x = xCut
  const arcSteps = Math.max(12, Math.round((segments * (2 * Math.PI - 2 * alpha)) / (2 * Math.PI)));
  for (let i = 0; i <= arcSteps; i++) {
    const a = alpha + ((2 * Math.PI - 2 * alpha) * i) / arcSteps;
    pts.push([center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]);
  }
  // Chiude con il tratto piatto da (xCut, -yCut) a (xCut, +yCut)
  pts.push([center[0] + xCut, center[1] - yCut]);
  pts.push([center[0] + xCut, center[1] + yCut]);
  return orientContour2D(pts, ccw);
}

/** Restituisce la profondità del piatto `d_shaft` attivo su `shaftId` alla quota `axialPos`, se presente. */
export function activeDFlatDepth(doc: Automa, shaftId: string, axialPos: number): number | null {
  for (const r of doc.fasteners.printable_retainers) {
    if (r.kind !== "d_shaft" || r.target_shaft_id !== shaftId) continue;
    if (axialPos >= r.span[0] - 1e-6 && axialPos <= r.span[1] + 1e-6) {
      return r.flat_depth;
    }
  }
  return null;
}

/**
 * Foro calibrato (circolare o a D) per il montaggio di una ruota/camma su un albero.
 * Restituisce un contorno in senso orario (`cw`, foro).
 */
export function calibratedBore2D(
  shaftDiameter: number,
  radialClearance: number,
  dFlatDepth: number | null,
  segments = 48,
): V2[] {
  const r = Math.max(0.5, shaftDiameter / 2 + radialClearance);
  if (dFlatDepth !== null && dFlatDepth > 0) {
    return dProfileContour2D(r, dFlatDepth, segments, [0, 0], false);
  }
  return circleContour2D(r, segments, [0, 0], false);
}

/**
 * Calcola un hash deterministico hex a 64 bit (doppio FNV-1a, senza dipendenze Node)
 * dei parametri di una parte fabbricabile (usato per `params_hash` nell'IR e manifest Blender).
 */
export function stableParamsHash(payload: unknown): string {
  const text = JSON.stringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${hex(h1)}${hex(h2)}`;
}
