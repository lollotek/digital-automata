/**
 * Coppia conica a denti diritti a 90° (D004): cinematica, ingombro e contorno dei denti
 * al tallone (D008). Il backend M7 costruisce il solido dentato da quel contorno
 * (architecture.md §3).
 *
 * Grandezze riferite al **tallone** (estremità esterna dei denti). Le verifiche di
 * sottotaglio e ricoprimento usano le ruote cilindriche virtuali di Tredgold
 * (`zv = z / cos δ`).
 */
import { deg, rad } from "./involute";
import { ADDENDUM_COEF, type SpurGearGeometry, spurPairGeometry, spurToothPolar } from "./spur";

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
  /** Ruota cilindrica virtuale di Tredgold (raggio primitivo `r / cos δ`). */
  virtual: SpurGearGeometry;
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
      virtual: v,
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

export interface BevelHeelProfileOptions {
  /** Gioco circolare tolto a questa ruota al primitivo del tallone (mm): di solito metà del gioco della coppia. */
  backlash?: number;
  /** Intervalli per fianco a evolvente. */
  flankPoints?: number;
  /** Intervalli per arco di testa e di piede. */
  arcPoints?: number;
}

/**
 * Contorno chiuso dei denti al **tallone** di una ruota conica, sul cono posteriore
 * (approssimazione di Tredgold), come punti 3D `[x, y, z]` in mm, in senso antiorario
 * attorno all'asse `+Z`, senza ripetere il primo punto.
 *
 * Riferimento della ruota: asse `+Z` dal tallone verso il vertice del cono primitivo,
 * cerchio primitivo al tallone sul piano `z = 0` (vertice in `z = heelDistance`), dente 0
 * centrato sull'asse `+X`.
 *
 * Ogni punto `(R, θ)` del dente della ruota cilindrica virtuale (`z_v = z / cos δ`,
 * raggio primitivo `r_v = r / cos δ`) si riporta sul cono posteriore: lo scostamento
 * `ds = R − r_v` si sviluppa lungo la sua generatrice (`ρ = r + ds·cos δ`,
 * `z = ds·sin δ`) e l'angolo diventa `φ = θ / cos δ` (l'arco `r_v·θ` sul cono
 * posteriore sviluppato è l'arco `r·φ` sulla ruota, quindi il passo `2π/z_v` diventa `2π/z`). Ne seguono testa
 * a `ρ = tipRadius`, `z = m·sin δ` e piede a `ρ = r − 1,25·m·cos δ`, `z = −1,25·m·sin δ`.
 */
export function bevelHeelProfile3D(
  pair: BevelPairGeometry,
  index: 0 | 1,
  options: BevelHeelProfileOptions = {},
): [number, number, number][] {
  const { backlash = 0, flankPoints = 5, arcPoints = 2 } = options;
  const gear = pair.gears[index];
  const delta = rad(gear.pitchAngleDeg);
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);
  const rv = gear.virtual.pitchRadius;
  const tooth = spurToothPolar(gear.virtual, { backlash, flankPoints, arcPoints });
  const pitch = (2 * Math.PI) / gear.teeth;
  const pts: [number, number, number][] = [];
  for (let k = 0; k < gear.teeth; k++) {
    for (const [R, theta] of tooth) {
      const ds = R - rv;
      const rho = gear.pitchRadius + ds * cosD;
      const phi = k * pitch + theta / cosD;
      pts.push([rho * Math.cos(phi), rho * Math.sin(phi), ds * sinD]);
    }
  }
  return pts;
}
