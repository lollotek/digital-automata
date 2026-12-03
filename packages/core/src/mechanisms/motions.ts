/**
 * Confronto tra i moti desiderati (`motions[]`) e quelli ottenuti dai meccanismi
 * (docs/schema_json.md §2 "Moti desiderati"). Il risultato è un report: lo
 * scostamento massimo e il θ in cui si ha, mai salvati nel progetto.
 *
 * - `keys`: valori **assoluti** del membro; la `law` della chiave `j` raccorda il
 *   tratto `j−1 → j`; fuori dall'intervallo delle chiavi vale la chiave più vicina.
 * - `params`: forma d'onda a media nulla confrontata con `ottenuto − valore medio`
 *   (`oscillate`, `translate`) o rotazione `ratio·θ` confrontata con
 *   `ottenuto − ottenuto(0)` (`rotate`).
 */
import type { Automa } from "@da/schema";
import type { Diagnostic } from "../diagnostics";
import type { KinematicGraph } from "../graph";
import { toNumber } from "../rational";
import { crankAngleDeg, unwrapDeg } from "./analyze";
import type { V2 } from "./plane";
import { PLANAR_KINDS, type PlanarKind, solvePlanar } from "./solvers";

type Motion = Automa["motions"][number];
type MotionKey = NonNullable<Motion["keys"]>[number];
type Law = NonNullable<MotionKey["law"]>;

export type MemberKind = "angle" | "length" | "point";

/** Grandezza del valore scalare di ogni membro collegabile. */
export const MEMBER_KINDS: Record<string, MemberKind> = {
  crank: "angle",
  coupler: "angle",
  rocker: "angle",
  lever: "angle",
  rod: "angle",
  slider: "length",
  follower: "length",
  coupler_point: "point",
};

const MOTION_MEMBER_KIND: Record<Motion["kind"], MemberKind> = {
  rotate: "angle",
  oscillate: "angle",
  translate: "length",
  path: "point",
};

export interface MotionDerived {
  id: string;
  /** `pending`: il membro è di un meccanismo risolto in M2; `unavailable`: meccanismo non valutabile. */
  status: "ok" | "pending" | "unavailable";
  unit: "deg" | "mm" | null;
  /** Scostamento massimo tra desiderato e ottenuto (gradi, mm o distanza in mm per `path`). */
  max_deviation: number | null;
  theta_deg: number | null;
  /** Escursione picco-picco desiderata e ottenuta (`null` per `path` e `rotate`). */
  amplitude_desired: number | null;
  amplitude_obtained: number | null;
}

export interface MotionsAnalysis {
  diagnostics: Diagnostic[];
  derived: MotionDerived[];
}

export const MOTION_RULES = [
  "moti: tipo coerente con il membro, parametri completi, chiavi sull'intero periodo e cicliche",
  "moti: scostamento tra moto desiderato e ottenuto (report)",
] as const;

const EPS = 1e-9;
/**
 * Avanzamento massimo della manovella tra due campioni (gradi): con alberi veloci o
 * `base_step_deg` grosso il passo in θ si riduce, così gli angoli si seguono oltre
 * ±180° senza saltare giri e gli estremi dei membri non si perdono.
 */
export const MAX_CRANK_STEP_DEG = 1;
const mod = (x: number, T: number): number => ((x % T) + T) % T;

/** Avanzamento normalizzato `[0, 1] → [0, 1]` di una legge di raccordo. */
export function lawProgress(law: Law, t: number): number {
  switch (law) {
    case "linear":
      return t;
    case "smooth":
      return t - Math.sin(2 * Math.PI * t) / (2 * Math.PI);
    case "fast":
      return t * t;
    case "hold":
      return t >= 1 ? 1 : 0;
  }
}

/** Valore desiderato a θ da una serie di chiavi (`theta_deg` crescente). */
export function keyValue(keys: readonly MotionKey[], thetaDeg: number): number | V2 {
  const first = keys[0] as MotionKey;
  const last = keys[keys.length - 1] as MotionKey;
  if (thetaDeg <= first.theta_deg) return first.value;
  if (thetaDeg >= last.theta_deg) return last.value;
  const j = keys.findIndex((k) => k.theta_deg >= thetaDeg);
  const a = keys[j - 1] as MotionKey;
  const b = keys[j] as MotionKey;
  const p = lawProgress(b.law ?? "linear", (thetaDeg - a.theta_deg) / (b.theta_deg - a.theta_deg));
  if (typeof a.value === "number" && typeof b.value === "number")
    return a.value + (b.value - a.value) * p;
  const va = a.value as V2;
  const vb = b.value as V2;
  return [va[0] + (vb[0] - va[0]) * p, va[1] + (vb[1] - va[1]) * p];
}

/**
 * Forma d'onda a media nulla e picco-picco `amplitude`: minimo a θ = `phase`, andata
 * in `r/(1+r)` del periodo e ritorno nel resto (semionde cosinusoidali).
 */
export function waveform(
  amplitude: number,
  periodDeg: number,
  phaseDeg: number,
  returnRatio: number,
  thetaDeg: number,
): number {
  const t = mod(thetaDeg - phaseDeg, periodDeg) / periodDeg;
  const go = returnRatio / (1 + returnRatio);
  const half = amplitude / 2;
  return t < go
    ? -half * Math.cos((Math.PI * t) / go)
    : half * Math.cos((Math.PI * (t - go)) / (1 - go));
}

/** Differenza tra angoli riportata in (−180, 180]. */
const angleDiff = (a: number, b: number): number => {
  const d = mod(a - b, 360);
  return d > 180 ? d - 360 : d;
};

export function analyzeMotions(doc: Automa, graph: KinematicGraph): MotionsAnalysis {
  const out: MotionsAnalysis = { diagnostics: [], derived: [] };
  const period = graph.machinePeriodDeg ?? 360;
  const baseStep = doc.timeline.base_step_deg;

  doc.motions.forEach((mo, i) => {
    const path = `motions[${i}]`;
    const derived: MotionDerived = {
      id: mo.id,
      status: "unavailable",
      unit: null,
      max_deviation: null,
      theta_deg: null,
      amplitude_desired: null,
      amplitude_obtained: null,
    };
    out.derived.push(derived);
    const diag = (severity: Diagnostic["severity"], code: string, message: string, at = "") =>
      out.diagnostics.push({ code, severity, path: `${path}${at}`, message });

    const memberKind = MEMBER_KINDS[mo.target.member];
    const expected = MOTION_MEMBER_KIND[mo.kind];
    if (memberKind && memberKind !== expected) {
      diag(
        "error",
        "motion_target_kind",
        `"${mo.id}": un moto ${mo.kind} non si applica al membro "${mo.target.member}" (${memberKind === "angle" ? "angolo" : memberKind === "length" ? "corsa" : "punto"})`,
        ".kind",
      );
      return;
    }
    derived.unit = expected === "angle" ? "deg" : "mm";

    // Completezza dei parametri e copertura delle chiavi.
    const params = mo.params;
    if (params) {
      const missing =
        mo.kind === "oscillate" && params.amplitude_deg === undefined
          ? "amplitude_deg"
          : mo.kind === "translate" && params.amplitude_mm === undefined
            ? "amplitude_mm"
            : mo.kind === "rotate" && params.ratio === undefined
              ? "ratio"
              : mo.kind === "path"
                ? "keys"
                : null;
      if (missing) {
        diag(
          "error",
          "motion_params_incomplete",
          mo.kind === "path"
            ? `"${mo.id}": un moto path si definisce con keys (punti [u, v])`
            : `"${mo.id}": manca ${missing} per un moto ${mo.kind}`,
          ".params",
        );
        return;
      }
    }
    const keys = mo.keys;
    if (keys && keys.length >= 2) {
      const first = keys[0] as MotionKey;
      const last = keys[keys.length - 1] as MotionKey;
      if (first.theta_deg > EPS || Math.abs(last.theta_deg - period) > 1e-6) {
        diag(
          "warning",
          "motion_keys_coverage",
          `"${mo.id}": le chiavi coprono ${first.theta_deg}°–${last.theta_deg}°, il periodo macchina è 0°–${period}°`,
          ".keys",
        );
      } else if (!sameValue(first.value, last.value, expected)) {
        diag(
          "warning",
          "motion_not_cyclic",
          `"${mo.id}": il valore a 0° e a ${period}° differisce, il moto non si ripete`,
          ".keys",
        );
      }
    }

    // Valutazione del membro.
    const m = doc.mechanisms.find((x) => x.id === mo.target.mechanism_id);
    if (!m) return; // riferimento già segnalato dallo schema
    if (!(PLANAR_KINDS as readonly string[]).includes(m.kind)) {
      derived.status = "pending";
      return;
    }
    const shaft = graph.shafts.get(m.shaft_id);
    if (!m.enabled || !shaft || (!keys && !params)) return; // definizione già segnalata dallo schema
    const planar = m as Extract<typeof m, { kind: PlanarKind }>;
    const step = Math.min(baseStep, MAX_CRANK_STEP_DEG / Math.abs(toNumber(shaft.ratio)));
    const n = Math.max(1, Math.ceil(period / step - 1e-9));
    const thetas = Array.from({ length: n + 1 }, (_, j) => (period * j) / n);
    const obtained: (number | V2)[] = [];
    let prev: number | undefined;
    for (const theta of thetas) {
      const phi = crankAngleDeg(graph, m, theta) as number;
      const member = solvePlanar(planar, phi).members[mo.target.member];
      if (!member) return; // il meccanismo non si chiude: già segnalato
      let value = member.value;
      if (typeof value === "number" && expected === "angle") {
        value = prev === undefined ? value : unwrapDeg(prev, value);
        prev = value;
      }
      obtained.push(value);
    }

    let worst = -1;
    let worstAt = 0;
    const track = (dev: number, theta: number) => {
      if (dev > worst + 1e-12) {
        worst = dev;
        worstAt = theta;
      }
    };
    const scalars = obtained.filter((v): v is number => typeof v === "number");
    const range = scalars.length ? Math.max(...scalars) - Math.min(...scalars) : null;

    if (keys) {
      thetas.forEach((theta, j) => {
        const want = keyValue(keys, theta);
        const got = obtained[j] as number | V2;
        if (typeof want === "number" && typeof got === "number") {
          track(Math.abs(expected === "angle" ? angleDiff(got, want) : got - want), theta);
        } else if (typeof want !== "number" && typeof got !== "number") {
          track(Math.hypot(got[0] - want[0], got[1] - want[1]), theta);
        }
      });
      const values = keys.map((k) => k.value).filter((v): v is number => typeof v === "number");
      if (values.length) {
        derived.amplitude_desired = Math.max(...values) - Math.min(...values);
        derived.amplitude_obtained = range;
      }
    } else if (params && mo.kind === "rotate") {
      const first = scalars[0] ?? 0;
      const lastValue = scalars[scalars.length - 1] ?? 0;
      const sign = lastValue < first ? -1 : 1;
      thetas.forEach((theta, j) => {
        track(
          Math.abs((obtained[j] as number) - first - sign * (params.ratio as number) * theta),
          theta,
        );
      });
    } else if (params) {
      const amplitude = (
        mo.kind === "oscillate" ? params.amplitude_deg : params.amplitude_mm
      ) as number;
      const mid = range === null ? 0 : (Math.max(...scalars) + Math.min(...scalars)) / 2;
      thetas.forEach((theta, j) => {
        const want = waveform(
          amplitude,
          params.period_deg ?? 360,
          params.phase_deg ?? 0,
          params.return_ratio ?? 1,
          theta,
        );
        track(Math.abs((obtained[j] as number) - mid - want), theta);
      });
      derived.amplitude_desired = Math.abs(amplitude);
      derived.amplitude_obtained = range;
    }
    derived.status = "ok";
    derived.max_deviation = Math.max(0, worst);
    derived.theta_deg = worstAt;
  });
  return out;
}

function sameValue(a: number | V2, b: number | V2, kind: MemberKind): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(kind === "angle" ? angleDiff(a, b) : a - b) < 1e-6;
  }
  if (typeof a !== "number" && typeof b !== "number")
    return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  return false;
}
