/**
 * Disposizione nello spazio degli alberi di una coppia di ruote (docs/schema_json.md §2):
 * usata dal grafo per i versi e dalle verifiche degli ingranaggi per interassi e vertici.
 *
 * Le quote (`axial_position`, `span`) sono misurate lungo l'`axis` di ciascun albero
 * a partire dalla sua `position`; `axial_position` di una trasmissione si riferisce
 * all'albero motore.
 */
import type { Automa, Transmission } from "@da/schema";
import { add, closestPoints, cross, dot, norm, scale, sub, unit, type V3 } from "../vec";

/** Tolleranza sulle distanze tra assi e sulle quote che devono coincidere (mm). */
export const AXIS_INTERSECTION_TOL_MM = 0.01;
/** Tolleranza su parallelismo e perpendicolarità (seno/coseno dell'angolo). */
export const AXIS_ANGLE_TOL = 1e-6;
/** Sotto questa distanza (mm) una quota coincide con il vertice dei coni. */
export const APEX_TOL_MM = 1e-6;

type ShaftDoc = Automa["shafts"][number];
type Spur = Extract<Transmission, { kind: "spur_pair" }>;
type Bevel = Extract<Transmission, { kind: "bevel_pair_90" }>;

export interface LayoutError {
  ok: false;
  code: string;
  message: string;
}

export interface SpurLayout {
  ok: true;
  /** `axis` dei due alberi concordi (altrimenti opposti). */
  sameSense: boolean;
  /** Distanza reale tra gli assi paralleli (mm). */
  shaftDistance: number;
}

export interface BevelLayout {
  ok: true;
  /** Quote del vertice dei coni lungo gli assi motore e condotto. */
  apexOnDriver: number;
  apexOnDriven: number;
  /** Lato del vertice su cui stanno le ruote, rispetto agli `axis` (+1 / -1). */
  driverSide: 1 | -1;
  drivenSide: 1 | -1;
  /** Lo `span` dell'albero condotto attraversa il vertice: lato scelto per lunghezza. */
  drivenSideAmbiguous: boolean;
  /** Distanza dal vertice del piano del cerchio primitivo esterno della ruota motrice (mm). */
  driverHeelDistance: number;
}

export function spurLayout(
  t: Spur,
  driver: ShaftDoc,
  driven: ShaftDoc,
): SpurLayout | LayoutError | null {
  const a1 = unit(driver.axis);
  const a2 = unit(driven.axis);
  if (!a1 || !a2) return null; // asse nullo: già segnalato da rules.ts
  if (norm(cross(a1, a2)) > AXIS_ANGLE_TOL) {
    return {
      ok: false,
      code: "gear_axes_not_parallel",
      message: `"${t.id}": gli alberi di una spur_pair devono essere paralleli`,
    };
  }
  const d = sub(driven.position, driver.position);
  const shaftDistance = norm(sub(d, scale(a1, dot(d, a1))));
  return { ok: true, sameSense: dot(a1, a2) > 0, shaftDistance };
}

export function bevelLayout(
  t: Bevel,
  driver: ShaftDoc,
  driven: ShaftDoc,
): BevelLayout | LayoutError | null {
  const a1 = unit(driver.axis);
  const a2 = unit(driven.axis);
  if (!a1 || !a2) return null;
  if (Math.abs(dot(a1, a2)) > AXIS_ANGLE_TOL) {
    return {
      ok: false,
      code: "bevel_axes_not_perpendicular",
      message: `"${t.id}": gli assi di una bevel_pair_90 devono formare 90°`,
    };
  }
  const cp = closestPoints(
    { point: driver.position, dir: a1 },
    { point: driven.position, dir: a2 },
  );
  if (!cp || cp.distance > AXIS_INTERSECTION_TOL_MM) {
    return {
      ok: false,
      code: "bevel_axes_not_intersecting",
      message: `"${t.id}": gli assi devono incontrarsi (distanza ${cp?.distance.toFixed(3) ?? "∞"} mm)`,
    };
  }
  const offset = t.axial_position - cp.t1;
  if (Math.abs(offset) < APEX_TOL_MM) {
    return {
      ok: false,
      code: "bevel_gear_at_apex",
      message: `"${t.id}": la ruota motrice non può stare nel vertice dei coni`,
    };
  }
  // Lato della ruota condotta: dove si estende l'albero condotto rispetto al vertice.
  const [lo, hi] = driven.span;
  const below = Math.max(0, cp.t2 - lo);
  const above = Math.max(0, hi - cp.t2);
  return {
    ok: true,
    apexOnDriver: cp.t1,
    apexOnDriven: cp.t2,
    driverSide: offset > 0 ? 1 : -1,
    drivenSide: above >= below ? 1 : -1,
    drivenSideAmbiguous: below > APEX_TOL_MM && above > APEX_TOL_MM,
    driverHeelDistance: Math.abs(offset),
  };
}

/**
 * Piano di una `spur_pair` per le viste 2D: perpendicolare agli alberi alla quota
 * `axial_position` dell'albero motore, origine sull'asse motore, `u` verso l'asse
 * condotto, `v = axis × u`. Il centro della ruota condotta è `[shaftDistance, 0]`.
 * Un angolo positivo nel piano è `ccw` attorno all'`axis` del motore: per l'albero
 * condotto la rotazione attorno al proprio `axis` va moltiplicata per `drivenSense`.
 */
export interface SpurPlane {
  origin: V3;
  u: V3;
  v: V3;
  axis: V3;
  shaftDistance: number;
  drivenSense: 1 | -1;
}

export function spurPairPlane(t: Spur, driver: ShaftDoc, driven: ShaftDoc): SpurPlane | null {
  const layout = spurLayout(t, driver, driven);
  const axis = unit(driver.axis);
  if (!layout?.ok || !axis) return null;
  const d = sub(driven.position, driver.position);
  const u = unit(sub(d, scale(axis, dot(d, axis))));
  if (!u) return null; // alberi coassiali: già segnalato dall'interasse
  return {
    origin: add(driver.position, scale(axis, t.axial_position)),
    u,
    v: cross(axis, u),
    axis,
    shaftDistance: layout.shaftDistance,
    drivenSense: layout.sameSense ? 1 : -1,
  };
}
