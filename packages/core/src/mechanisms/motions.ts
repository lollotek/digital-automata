/**
 * Confronto tra i moti desiderati (`motions[]`) e quelli ottenuti dai meccanismi
 * (docs/schema_json.md §2 "Moti desiderati"). Il risultato è un report: lo
 * scostamento massimo e il θ in cui si ha, mai salvati nel progetto.
 *
 * - `keys`: valori **assoluti** del membro; la `law` della chiave `j` raccorda il
 *   tratto `j−1 → j`; fuori dall'intervallo delle chiavi vale la chiave più vicina.
 * - `params`: forma d'onda a media nulla confrontata con `ottenuto − punto medio`
 *   (`oscillate`, `translate`) o rotazione `ratio·θ` confrontata con
 *   `ottenuto − ottenuto(0)` (`rotate`).
 */
import { type Automa, WAVE_SEGMENT_RE } from "@da/schema";
import { solveRadialCam } from "../cams/profile";
import type { Diagnostic } from "../diagnostics";
import { rackDisplacementFromAngle } from "../gears/rack";
import { type KinematicGraph, resolveShaftDeltaAngleDeg } from "../graph";
import { toNumber } from "../rational";
import { crankAngleDeg, unwrapDeg } from "./analyze";
import type { V2 } from "./plane";
import { PLANAR_KINDS, type PlanarKind, solvePlanar } from "./solvers";
import { parseWaveSegmentIndex, solveWaveSegment } from "./wave";

type Motion = Automa["motions"][number];
type MotionKey = NonNullable<Motion["keys"]>[number];
type Law = NonNullable<MotionKey["law"]>;

export type MemberKind = "angle" | "length" | "point";

/** Grandezza predefinita del valore scalare di ogni membro collegabile. */
export const MEMBER_KINDS: Record<string, MemberKind> = {
  crank: "angle",
  coupler: "angle",
  rocker: "angle",
  lever: "angle",
  rod: "angle",
  slider: "length",
  follower: "length",
  rack: "length",
  coupler_point: "point",
};

/**
 * Grandezza del membro a cui punta un moto, tenendo conto del meccanismo o della
 * trasmissione: il cedente di una camma oscillante è un angolo; in `multi_phase_wave`
 * uno stadio 4-bar espone `coupler_point` (se definito) altrimenti `rocker`.
 */
export function targetMemberKind(doc: Automa, target: Motion["target"]): MemberKind | null {
  if ("transmission_id" in target) {
    const t = doc.transmissions.find((x) => x.id === target.transmission_id);
    if (t?.kind === "rack_pinion" && target.member === "rack") return "length";
    return MEMBER_KINDS[target.member] ?? null;
  }
  const m = doc.mechanisms.find((x) => x.id === target.mechanism_id);
  if (m?.kind === "radial_cam" && target.member === "follower") {
    return m.follower.motion === "oscillating" ? "angle" : "length";
  }
  if (m?.kind === "multi_phase_wave" && WAVE_SEGMENT_RE.test(target.member)) {
    if (m.stage.kind === "four_bar") {
      return m.stage.coupler_point ? "point" : "angle";
    }
    return "length";
  }
  return MEMBER_KINDS[target.member] ?? null;
}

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
/** Limite di sicurezza sul numero di campioni in `motionSeries` per periodi macchina enormi. */
export const MAX_MOTION_SAMPLES = 36_000;
const mod = (x: number, T: number): number => ((x % T) + T) % T;

/** Estremi `[min, max]` senza spread negli argomenti (sicuro anche su serie lunghe). */
function minMax(values: readonly number[]): [number, number] | null {
  if (values.length === 0) return null;
  let lo = values[0] as number;
  let hi = lo;
  for (let i = 1; i < values.length; i++) {
    const v = values[i] as number;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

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
  if (Array.isArray(a.value) && Array.isArray(b.value)) {
    return [a.value[0] + (b.value[0] - a.value[0]) * p, a.value[1] + (b.value[1] - a.value[1]) * p];
  }
  return a.value;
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

    const memberKind = targetMemberKind(doc, mo.target);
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
    if (keys && keys.length >= 2 && graph.machinePeriodDeg !== null) {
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
    const target = mo.target;
    if ("transmission_id" in target) {
      const tid = target.transmission_id;
      const t = doc.transmissions.find((x) => x.id === tid);
      if (t?.kind !== "rack_pinion") return;
    } else {
      const mid = target.mechanism_id;
      const m = doc.mechanisms.find((x) => x.id === mid);
      if (!m) return; // riferimento già segnalato dallo schema
    }
    const series = motionSeries(doc, graph, mo);
    if (!series) return; // meccanismo disattivato, non mosso o che non si chiude: già segnalato
    if (series.capped) {
      diag(
        "warning",
        "motion_sampling_capped",
        `"${mo.id}": campionamento limitato a ${MAX_MOTION_SAMPLES} punti su ${period}°: precisione ridotta`,
      );
    }

    let worst = -1;
    let worstAt = 0;
    series.thetas.forEach((theta, j) => {
      const got = series.obtained[j] as number | V2;
      const want = series.desired[j] as number | V2;
      const dev =
        typeof got === "number" && typeof want === "number"
          ? Math.abs(got - want)
          : typeof got !== "number" && typeof want !== "number"
            ? Math.hypot(got[0] - want[0], got[1] - want[1])
            : 0;
      if (dev > worst + 1e-12) {
        worst = dev;
        worstAt = theta;
      }
    });
    const scalars = series.obtained.filter((v): v is number => typeof v === "number");
    const scalarBounds = minMax(scalars);
    const range = scalarBounds ? scalarBounds[1] - scalarBounds[0] : null;
    if (keys) {
      const values = keys.map((k) => k.value).filter((v): v is number => typeof v === "number");
      const keyBounds = minMax(values);
      if (keyBounds) {
        derived.amplitude_desired = keyBounds[1] - keyBounds[0];
        derived.amplitude_obtained = range;
      }
    } else if (params && mo.kind !== "rotate") {
      const amplitude = (mo.kind === "oscillate" ? params.amplitude_deg : params.amplitude_mm) ?? 0;
      derived.amplitude_desired = Math.abs(amplitude);
      derived.amplitude_obtained = range;
    }
    derived.status = "ok";
    derived.max_deviation = Math.max(0, worst);
    derived.theta_deg = worstAt;
  });
  return out;
}

export interface MotionSeries {
  unit: "deg" | "mm";
  /** Campioni di θ su `[0, periodo macchina]`, estremi compresi. */
  thetas: number[];
  /** Valore ottenuto del membro (angoli srotolati, senza salti di 360°). */
  obtained: (number | V2)[];
  /**
   * Valore desiderato nello stesso riferimento dell'ottenuto, così le due curve si
   * sovrappongono e `|ottenuto − desiderato|` è lo scostamento:
   * - chiavi angolari: riportate al giro dell'ottenuto (differenza in (−180°, 180°]);
   * - `params` di `oscillate` / `translate`: forma d'onda attorno al punto medio `(max + min) / 2` dell'ottenuto;
   * - `rotate`: `ratio·θ` a partire dal valore ottenuto a θ = 0.
   */
  desired: (number | V2)[];
  /** `true` se il campionamento ha raggiunto il tetto `MAX_MOTION_SAMPLES` riducendo la risoluzione. */
  capped: boolean;
}

/**
 * Moto desiderato e ottenuto campionati sul periodo macchina (passo `base_step_deg`,
 * ridotto perché la manovella avanzi al più di `MAX_CRANK_STEP_DEG`). `null` se il
 * moto non è valutabile: membro di tipo diverso, definizione incompleta, meccanismo
 * mancante, risolto in M2, disattivato, non mosso o che non si chiude.
 */
export function motionSeries(doc: Automa, graph: KinematicGraph, mo: Motion): MotionSeries | null {
  const expected = MOTION_MEMBER_KIND[mo.kind];
  const memberKind = targetMemberKind(doc, mo.target);
  if (memberKind && memberKind !== expected) return null;
  const { keys, params } = mo;
  if (!keys && !params) return null;
  if (keys) {
    if (keys.length < 2) return null;
    const expectPoint = expected === "point";
    if (keys.some((k) => Array.isArray(k.value) !== expectPoint)) return null;
  } else if (params) {
    const complete =
      mo.kind === "oscillate"
        ? params.amplitude_deg !== undefined
        : mo.kind === "translate"
          ? params.amplitude_mm !== undefined
          : mo.kind === "rotate"
            ? params.ratio !== undefined
            : false;
    if (!complete) return null;
  }
  const target = mo.target;
  let shaftRatio: number;
  let evalSample: (theta: number) => number | V2 | null;

  if ("transmission_id" in target) {
    const t = doc.transmissions.find((x) => x.id === target.transmission_id);
    if (t?.kind !== "rack_pinion" || target.member !== "rack") return null;
    const shaft = graph.shafts.get(t.driver_shaft_id);
    if (!shaft) return null;
    shaftRatio = shaft.mode === "continuous" ? toNumber(shaft.ratio) : 1;
    evalSample = (theta) => {
      const da = resolveShaftDeltaAngleDeg(doc, graph, t.driver_shaft_id, theta);
      return da === null ? null : rackDisplacementFromAngle(t, da);
    };
  } else {
    const m = doc.mechanisms.find((x) => x.id === target.mechanism_id);
    if (!m?.enabled) return null;
    const shaft = graph.shafts.get(m.shaft_id);
    if (!shaft) return null;
    shaftRatio = shaft.mode === "continuous" ? toNumber(shaft.ratio) : 1;
    if (m.kind === "radial_cam") {
      if (target.member !== "follower") return null;
      evalSample = (theta) => {
        const phi = crankAngleDeg(graph, m, theta, doc);
        if (phi === null) return null;
        const pose = solveRadialCam(m, phi);
        return pose.valid ? pose.value : null;
      };
    } else if (m.kind === "multi_phase_wave") {
      const segIdx = parseWaveSegmentIndex(target.member, m.segment_count);
      if (segIdx === null) return null;
      evalSample = (theta) => {
        const phi = crankAngleDeg(graph, m, theta, doc);
        if (phi === null) return null;
        const seg = solveWaveSegment(m, phi, segIdx);
        return seg.pose.closed && seg.output ? seg.output.value : null;
      };
    } else if ((PLANAR_KINDS as readonly string[]).includes(m.kind)) {
      const planar = m as Extract<typeof m, { kind: PlanarKind }>;
      evalSample = (theta) => {
        const phi = crankAngleDeg(graph, m, theta, doc);
        if (phi === null) return null;
        return solvePlanar(planar, phi).members[target.member]?.value ?? null;
      };
    } else {
      return null;
    }
  }

  const period = graph.machinePeriodDeg ?? 360;
  const step = Math.min(doc.timeline.base_step_deg, MAX_CRANK_STEP_DEG / Math.abs(shaftRatio));
  const rawSamples = Math.max(1, Math.ceil(period / step - 1e-9));
  const capped = rawSamples > MAX_MOTION_SAMPLES;
  const n = capped ? MAX_MOTION_SAMPLES : rawSamples;
  const thetas = Array.from({ length: n + 1 }, (_, j) => (period * j) / n);
  const obtained: (number | V2)[] = [];
  let prev: number | undefined;
  for (const theta of thetas) {
    let value = evalSample(theta);
    if (value === null) return null; // il meccanismo non si chiude a questo angolo
    if (typeof value === "number" && expected === "angle") {
      value = prev === undefined ? value : unwrapDeg(prev, value);
      prev = value;
    }
    obtained.push(value);
  }
  const scalars = obtained.filter((v): v is number => typeof v === "number");

  let desired: (number | V2)[];
  if (keys) {
    desired = thetas.map((theta, j) => {
      const want = keyValue(keys, theta);
      const got = obtained[j] as number | V2;
      if (typeof want === "number" && typeof got === "number" && expected === "angle") {
        return got - angleDiff(got, want);
      }
      return want;
    });
  } else if (mo.kind === "rotate") {
    const ratio = params?.ratio as number;
    const first = scalars[0] ?? 0;
    const sign = (scalars[scalars.length - 1] ?? 0) < first ? -1 : 1;
    desired = thetas.map((theta) => first + sign * ratio * theta);
  } else {
    const p = params as NonNullable<Motion["params"]>;
    const amplitude = (mo.kind === "oscillate" ? p.amplitude_deg : p.amplitude_mm) as number;
    const bounds = minMax(scalars);
    const mid = bounds ? (bounds[0] + bounds[1]) / 2 : 0;
    desired = thetas.map(
      (theta) =>
        mid +
        waveform(amplitude, p.period_deg ?? 360, p.phase_deg ?? 0, p.return_ratio ?? 1, theta),
    );
  }
  return { unit: expected === "angle" ? "deg" : "mm", thetas, obtained, desired, capped };
}

function sameValue(a: number | V2, b: number | V2, kind: MemberKind): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(kind === "angle" ? angleDiff(a, b) : a - b) < 1e-6;
  }
  if (typeof a !== "number" && typeof b !== "number")
    return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  return false;
}
