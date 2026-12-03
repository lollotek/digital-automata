/**
 * Piano di un meccanismo (docs/schema_json.md §2): perpendicolare al suo albero,
 * origine sull'asse alla quota `axial_position`, asse `u` da `u_axis`, `v = axis × u`.
 *
 * Un angolo positivo nel piano va da `+u` verso `+v`, cioè `ccw` attorno ad `axis`:
 * lo stesso verso della rotazione positiva dell'albero.
 */
import type { Automa } from "@da/schema";
import { add, cross, dot, scale, sub, unit, type V3 } from "../vec";

export type V2 = readonly [number, number];

export interface PlaneFrame {
  origin: V3;
  u: V3;
  v: V3;
  axis: V3;
}

type Mechanism = Automa["mechanisms"][number];

/** Frame del piano, oppure `null` se l'albero manca o i vettori sono nulli (già segnalato). */
export function mechanismPlane(doc: Automa, mechanism: Mechanism): PlaneFrame | null {
  const shaft = doc.shafts.find((s) => s.id === mechanism.shaft_id);
  if (!shaft) return null;
  const axis = unit(shaft.axis);
  const uRaw = unit(mechanism.u_axis);
  if (!axis || !uRaw) return null;
  // `u_axis` è già perpendicolare (rules.ts, tolleranza 1e-6): si toglie il residuo.
  const u = unit(sub(uRaw, scale(axis, dot(uRaw, axis))));
  if (!u) return null;
  return {
    origin: add(shaft.position, scale(axis, mechanism.axial_position)),
    u,
    v: cross(axis, u),
    axis,
  };
}

/** Punto del piano `[u, v]` nello spazio del progetto. */
export function toWorld(frame: PlaneFrame, p: V2): V3 {
  return add(frame.origin, add(scale(frame.u, p[0]), scale(frame.v, p[1])));
}
