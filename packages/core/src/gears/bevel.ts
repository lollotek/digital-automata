/**
 * Coppia conica a denti diritti a 90° (D004): solo cinematica e ingombro in M1–M5;
 * i solidi dentati arrivano dal backend in M7 (architecture.md §3).
 *
 * Grandezze riferite al **tallone** (estremità esterna dei denti). Le verifiche di
 * sottotaglio e ricoprimento usano le ruote cilindriche virtuali di Tredgold
 * (`zv = z / cos δ`).
 */
import { deg, rad } from "./involute";
import { ADDENDUM_COEF, spurPairGeometry } from "./spur";

/** Larghezza di fascia massima consigliata, in frazioni della generatrice. */
export const MAX_FACE_WIDTH_RATIO = 1 / 3;

export interface BevelPairInput {
  module: number;
  pressureAngleDeg: number;
  faceWidth: number;
  teeth: readonly [number, number];
}

export interface BevelGearGeometry {
  teeth: number;
  /** Semi-angolo del cono primitivo. */
  pitchAngleDeg: number;
  /** Raggio primitivo al tallone (mm). */
  pitchRadius: number;
  /** Raggio di testa al tallone (mm). */
  tipRadius: number;
  /** Raggio di testa all'estremità interna della fascia (mm). */
  innerTipRadius: number;
  /** Distanza dal vertice del piano del cerchio primitivo al tallone (mm). */
  heelDistance: number;
  /** Ingombro assiale della fascia dentata dal piano del tallone verso il vertice (mm). */
  faceAxialLength: number;
  /** Denti della ruota cilindrica virtuale di Tredgold. */
  virtualTeeth: number;
  undercut: boolean;
}

export interface BevelPairGeometry {
  module: number;
  /** Generatrice del cono primitivo (distanza vertice–tallone, mm). */
  coneDistance: number;
  faceWidth: number;
  gears: readonly [BevelGearGeometry, BevelGearGeometry];
  /** Ricoprimento delle ruote virtuali. */
  contactRatio: number;
  /** `faceWidth > coneDistance / 3`. */
  faceTooWide: boolean;
  /** `faceWidth ≥ coneDistance`: la fascia arriverebbe al vertice dei coni. */
  faceExceedsCone: boolean;
}

/**
 * `tan δ1 = z1/z2`, `δ2 = 90° − δ1`; `R = (m/2)·√(z1² + z2²)`.
 * Il piano del primitivo al tallone della ruota 1 dista `R·cos δ1 = m·z2/2` dal vertice.
 */
export function bevelPairGeometry(input: BevelPairInput): BevelPairGeometry {
  const { module: m, faceWidth: b, teeth } = input;
  const [z1, z2] = teeth;
  const delta1 = Math.atan2(z1, z2);
  const R = (m / 2) * Math.hypot(z1, z2);
  const virtual = spurPairGeometry({
    module: m,
    pressureAngleDeg: input.pressureAngleDeg,
    teeth: [z1 / Math.cos(delta1), z2 / Math.sin(delta1)],
    profileShift: [0, 0],
  });

  const gear = (z: number, delta: number, i: 0 | 1): BevelGearGeometry => {
    const r = (m * z) / 2;
    const ra = r + ADDENDUM_COEF * m * Math.cos(delta);
    const shrink = (R - b) / R;
    const v = virtual.gears[i];
    return {
      teeth: z,
      pitchAngleDeg: deg(delta),
      pitchRadius: r,
      tipRadius: ra,
      innerTipRadius: Math.max(0, ra * shrink),
      heelDistance: R * Math.cos(delta),
      faceAxialLength: b * Math.cos(delta),
      virtualTeeth: v.teeth,
      undercut: v.undercut,
    };
  };
  return {
    module: m,
    coneDistance: R,
    faceWidth: b,
    gears: [gear(z1, delta1, 0), gear(z2, rad(90) - delta1, 1)],
    contactRatio: virtual.contactRatio,
    faceTooWide: b > R * MAX_FACE_WIDTH_RATIO + 1e-9,
    faceExceedsCone: b >= R,
  };
}
