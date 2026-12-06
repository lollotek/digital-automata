/**
 * Leggi di moto per le camme radiali (docs/spec.md §3.3, docs/schema_json.md §2–§3.1).
 *
 * Ogni fase copre `[from_deg, to_deg]` sull'albero della camma in `[0, 360]` e
 * porta il cedente dall'alzata della fase precedente (`from_lift`, con raccordo
 * periodico dall'ultima alla prima fase) a `to_lift` (mm per cedente traslante,
 * gradi per cedente oscillante).
 *
 * Le derivate `velocity` (s') e `acceleration` (s'') sono calcolate rispetto
 * all'angolo di camma ψ in **radianti** (unità: `[lift]/rad` e `[lift]/rad²`).
 */
import type { CamPhase } from "@da/schema";

export type CamLawKind = CamPhase["law"];

export interface CamLawSample {
  /** Fase attiva all'angolo ψ. */
  phase: CamPhase;
  /** Indice della fase in `phases[]`. */
  phaseIndex: number;
  /** Alzata iniziale della fase (mm o gradi). */
  fromLift: number;
  /** Parametro normalizzato `u ∈ [0, 1]` dentro la fase. */
  u: number;
  /** Alzata `s(ψ)` (mm per traslante, gradi per oscillante). */
  lift: number;
  /** Prima derivata `ds/dψ` rispetto a ψ in radianti. */
  velocity: number;
  /** Seconda derivata `d²s/dψ²` rispetto a ψ in radianti. */
  acceleration: number;
}

const DEG2RAD = Math.PI / 180;
const mod360 = (deg: number): number => ((deg % 360) + 360) % 360;

/**
 * Funzione normalizzata `f(u)` e sue derivate `f'(u)`, `f''(u)` su `u ∈ [0, 1]`.
 *
 * - `dwell`: costante (0).
 * - `cycloidal` e `drop`: profilo cicloidale `u − sin(2πu)/(2π)` (zero velocità e
 *   accelerazione agli estremi).
 * - `harmonic`: moto armonico `(1 − cos(πu))/2`.
 * - `polynomial_345`: polinomio 3-4-5 `10u³ − 15u⁴ + 6u⁵` (C² agli estremi).
 * - `snap`: rampa lineare di scarico rapido `u` sull'arco della fase.
 */
export function normalizedCamLaw(
  law: CamLawKind,
  u: number,
): { f: number; df: number; d2f: number } {
  const t = Math.max(0, Math.min(1, u));
  switch (law) {
    case "dwell":
      return { f: 0, df: 0, d2f: 0 };
    case "cycloidal":
    case "drop": {
      const twoPi = 2 * Math.PI;
      return {
        f: t - Math.sin(twoPi * t) / twoPi,
        df: 1 - Math.cos(twoPi * t),
        d2f: twoPi * Math.sin(twoPi * t),
      };
    }
    case "harmonic": {
      const pi = Math.PI;
      return {
        f: 0.5 * (1 - Math.cos(pi * t)),
        df: 0.5 * pi * Math.sin(pi * t),
        d2f: 0.5 * pi * pi * Math.cos(pi * t),
      };
    }
    case "polynomial_345": {
      const t2 = t * t;
      const t3 = t2 * t;
      const om = 1 - t;
      return {
        f: t3 * (10 - 15 * t + 6 * t2),
        df: 30 * t2 * om * om,
        d2f: 60 * t * om * (1 - 2 * t),
      };
    }
    case "snap":
      return { f: t, df: 1, d2f: 0 };
  }
}

/** Alzata iniziale della fase `index` (alzata finale della fase precedente, ciclica). */
export function phaseStartLift(phases: readonly CamPhase[], index: number): number {
  const prev = phases[index === 0 ? phases.length - 1 : index - 1];
  return prev ? prev.to_lift : 0;
}

/**
 * Valuta la legge di moto della camma all'angolo `psiDeg` (gradi, ridotto in `[0, 360)`).
 * Assumiamo `phases` già validate (contigue e a copertura di `[0, 360]`).
 */
export function evaluateCamLaw(phases: readonly CamPhase[], psiDeg: number): CamLawSample {
  const psi = mod360(psiDeg);
  let idx = phases.findIndex((p) => psi >= p.from_deg && psi < p.to_deg);
  if (idx === -1) idx = phases.length - 1;
  const phase = phases[idx] as CamPhase;
  const fromLift = phaseStartLift(phases, idx);
  const spanDeg = phase.to_deg - phase.from_deg;
  const spanRad = spanDeg * DEG2RAD;
  const u = spanDeg > 0 ? Math.max(0, Math.min(1, (psi - phase.from_deg) / spanDeg)) : 0;
  const h = phase.to_lift - fromLift;
  const { f, df, d2f } = normalizedCamLaw(phase.law, u);
  return {
    phase,
    phaseIndex: idx,
    fromLift,
    u,
    lift: fromLift + h * f,
    velocity: spanRad > 0 ? (h / spanRad) * df : 0,
    acceleration: spanRad > 0 ? (h / (spanRad * spanRad)) * d2f : 0,
  };
}
