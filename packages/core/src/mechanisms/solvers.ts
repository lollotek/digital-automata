/**
 * Solutori planari in forma chiusa (D006: posizione = funzione dell'angolo, niente
 * integrazione). Ogni solutore riceve i parametri del meccanismo e l'angolo `φ` della
 * manovella nel piano (gradi, da `+u` verso `+v`) e restituisce le pose dei membri
 * collegabili e i giunti per il disegno.
 *
 * Convenzioni (docs/schema_json.md §2 e §3.1):
 * - manovella / eccentrico / perno sull'asse dell'albero, origine del piano;
 * - `direction` (guida) normalizzata; normale della guida `n = rot₉₀(d)`;
 * - valore scalare di un membro: angolo in gradi (`crank`, `coupler`, `rocker`,
 *   `lever`, `rod`), corsa in mm lungo la guida (`slider`, `follower`), punto `[u, v]`
 *   (`coupler_point`).
 */
import type { Automa } from "@da/schema";
import type { V2 } from "./plane";

type Mechanism = Automa["mechanisms"][number];
export type WaveStage = Extract<Mechanism, { kind: "multi_phase_wave" }>["stage"];
export type PlanarKind =
  | "crank_direct"
  | "eccentric"
  | "scotch_yoke"
  | "slider_crank"
  | "slotted_lever"
  | "four_bar";
export type PlanarMechanism = Extract<Mechanism, { kind: PlanarKind }> | WaveStage;

export const PLANAR_KINDS: readonly PlanarKind[] = [
  "crank_direct",
  "eccentric",
  "scotch_yoke",
  "slider_crank",
  "slotted_lever",
  "four_bar",
];

export interface MemberPose {
  /** Origine del frame del membro nel piano. */
  origin: V2;
  /** Orientamento dell'asse `u'` del membro (gradi). */
  angleDeg: number;
  /** Valore scalare (gradi o mm) oppure punto per `coupler_point`. */
  value: number | V2;
}

export interface PlanarPose {
  /** `false` se a questo angolo i vincoli non si chiudono: `members` è vuoto. */
  closed: boolean;
  members: Record<string, MemberPose>;
  /** Giunti e punti notevoli per il disegno: `O` asse, `A` perno di manovella, … */
  points: Record<string, V2>;
}

const DEG = Math.PI / 180;
const polar = (r: number, deg: number): V2 => [r * Math.cos(deg * DEG), r * Math.sin(deg * DEG)];
const angleOf = (p: V2): number => Math.atan2(p[1], p[0]) / DEG;
const sub2 = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const scale2 = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const dot2 = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
const len2 = (a: V2): number => Math.hypot(a[0], a[1]);
/** Versore di una direzione nel piano (le direzioni nulle sono già errori di schema). */
export const unit2 = (a: V2): V2 => scale2(a, 1 / (len2(a) || 1));
/** Rotazione di +90° (da `u` verso `v`). */
export const perp2 = (a: V2): V2 => [-a[1], a[0]];

const ORIGIN: V2 = [0, 0];

/**
 * Tolleranza relativa di chiusura. Un meccanismo esattamente al limite (punto di
 * cambio ramo, biella o leva a misura esatta) dà per arrotondamento radicandi
 * negativi dell'ordine di 1e-14: entro `CLOSURE_TOL · L²` (o `· L` per le
 * lunghezze) si considerano nulli, così la posa resta chiusa dove l'analisi la
 * dichiara valida (soglia assoluta 1e-9 mm, più stretta).
 */
export const CLOSURE_TOL = 1e-8;

/** Radicando quasi nullo riportato a 0; `null` se davvero negativo. */
const clampRadicand = (value: number, scale: number): number | null =>
  value >= 0 ? value : value >= -CLOSURE_TOL * scale * scale ? 0 : null;

/** Pose dei membri a un angolo di manovella `phiDeg`. */
export function solvePlanar(m: PlanarMechanism, phiDeg: number): PlanarPose {
  switch (m.kind) {
    case "crank_direct": {
      const A = polar(m.radius, phiDeg);
      return {
        closed: true,
        members: { crank: { origin: ORIGIN, angleDeg: phiDeg, value: phiDeg } },
        points: { O: ORIGIN, A },
      };
    }
    case "eccentric":
    case "scotch_yoke": {
      // Eccentrico: disco con cedente a giogo lungo `direction`; glifo di Scott: perno
      // in una guida a croce. In entrambi la corsa è la proiezione del centro/perno
      // sulla guida: s = e·cos(φ − angolo della guida), moto sinusoidale esatto.
      const radius = m.kind === "eccentric" ? m.eccentricity : m.crank_radius;
      const d = unit2(m.direction);
      const C = polar(radius, phiDeg);
      const s = dot2(C, d);
      const F = scale2(d, s);
      const member = m.kind === "eccentric" ? "follower" : "slider";
      return {
        closed: true,
        members: { [member]: { origin: F, angleDeg: angleOf(d), value: s } },
        points: { O: ORIGIN, A: C, F },
      };
    }
    case "slider_crank": {
      const d = unit2(m.direction);
      const n = perp2(d);
      const A = polar(m.crank, phiDeg);
      const across = m.guide_offset - dot2(A, n);
      const disc = clampRadicand(m.rod * m.rod - across * across, m.rod);
      if (disc === null) return { closed: false, members: {}, points: { O: ORIGIN, A } };
      // Cursore sul lato +d della guida rispetto al perno di manovella.
      const s = dot2(A, d) + Math.sqrt(disc);
      const B = add2(scale2(d, s), scale2(n, m.guide_offset));
      const rodAngle = angleOf(sub2(B, A));
      return {
        closed: true,
        members: {
          slider: { origin: B, angleDeg: angleOf(d), value: s },
          rod: { origin: A, angleDeg: rodAngle, value: rodAngle },
        },
        points: { O: ORIGIN, A, B },
      };
    }
    case "slotted_lever": {
      const A = polar(m.crank, phiDeg);
      const P = m.lever_pivot;
      const toPin = sub2(A, P);
      const reach = len2(toPin);
      if (reach < 1e-9 || reach > m.lever_length * (1 + CLOSURE_TOL)) {
        return { closed: false, members: {}, points: { O: ORIGIN, A, P } };
      }
      const psi = angleOf(toPin);
      return {
        closed: true,
        members: { lever: { origin: P, angleDeg: psi, value: psi } },
        points: { O: ORIGIN, A, P, L: add2(P, polar(m.lever_length, psi)) },
      };
    }
    case "four_bar":
      return solveFourBar(m, phiDeg);
  }
}

type FourBarParams = Extract<PlanarMechanism, { kind: "four_bar" }>;

/**
 * Quadrilatero: manovella `crank` sull'origine, bilanciere `rocker` sul perno `G`,
 * biella `coupler` tra i perni `A` e `B`. Ramo `open`: `B` a sinistra del vettore
 * `A → G` (verso `+v` quando `G` sta su `+u`); `crossed`: a destra.
 */
export function solveFourBar(m: FourBarParams, phiDeg: number): PlanarPose {
  const A = polar(m.crank, phiDeg);
  const G = m.ground_pivot;
  const AG = sub2(G, A);
  const dist = len2(AG);
  const x = (m.coupler * m.coupler - m.rocker * m.rocker + dist * dist) / (2 * dist);
  const h2 = clampRadicand(m.coupler * m.coupler - x * x, m.coupler);
  if (!(dist > 1e-12) || h2 === null) {
    return { closed: false, members: {}, points: { O: ORIGIN, A, G } };
  }
  const e = scale2(AG, 1 / dist);
  const sigma = m.assembly_branch === "open" ? 1 : -1;
  const B = add2(A, add2(scale2(e, x), scale2(perp2(e), sigma * Math.sqrt(h2))));
  const couplerAngle = angleOf(sub2(B, A));
  const rockerAngle = angleOf(sub2(B, G));
  const members: Record<string, MemberPose> = {
    crank: { origin: ORIGIN, angleDeg: phiDeg, value: phiDeg },
    coupler: { origin: A, angleDeg: couplerAngle, value: couplerAngle },
    rocker: { origin: G, angleDeg: rockerAngle, value: rockerAngle },
  };
  const points: Record<string, V2> = { O: ORIGIN, A, B, G };
  if (m.coupler_point) {
    const u = unit2(sub2(B, A));
    const P = add2(
      A,
      add2(scale2(u, m.coupler_point.along), scale2(perp2(u), m.coupler_point.normal)),
    );
    members.coupler_point = { origin: P, angleDeg: couplerAngle, value: P };
    points.P = P;
  }
  return { closed: true, members, points };
}

/** Pose su un giro completo della manovella, da 0° a 360° esclusi (traiettorie, ingombri). */
export function crankCycle(m: PlanarMechanism, stepDeg = 1): PlanarPose[] {
  const n = Math.max(1, Math.round(360 / stepDeg));
  return Array.from({ length: n }, (_, i) => solvePlanar(m, (360 * i) / n));
}

/**
 * Angolo di trasmissione del quadrilatero nella posa data: angolo in `B` tra biella
 * e bilanciere, in `[0°, 180°]`. `null` se la posa non è chiusa o non è un 4-bar.
 */
export function transmissionAngleDeg(pose: PlanarPose): number | null {
  const { A, B, G } = pose.points;
  if (!pose.closed || !A || !B || !G) return null;
  const ba = sub2(A, B);
  const bg = sub2(G, B);
  const c = dot2(ba, bg) / (len2(ba) * len2(bg) || 1);
  return (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI;
}
