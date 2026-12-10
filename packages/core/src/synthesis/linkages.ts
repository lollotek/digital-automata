/**
 * Sintesi in forma chiusa dei meccanismi planari (docs/spec.md §3.2):
 * - traslazione: `eccentric`, `scotch_yoke`, `slider_crank`;
 * - oscillazione (anche con ritorno rapido): `slotted_lever`, `four_bar` manovella-bilanciere.
 */
import type { Mechanism } from "@da/schema";
import type { Diagnostic } from "../diagnostics";
import { unwrapDeg } from "../mechanisms/analyze";
import { keyValue, waveform } from "../mechanisms/motions";
import { solveFourBar, solvePlanar, transmissionAngleDeg } from "../mechanisms/solvers";
import { buildSuggestedReduction } from "./gears";
import type {
  MotionSpec,
  ResolvedSynthesisContext,
  SuggestedReduction,
  SynthesisCandidate,
  SynthesisPreview,
} from "./types";

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const mod = (x: number, T: number): number => ((x % T) + T) % T;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export interface ExtractedScalarMotion {
  amplitude: number;
  periodDeg: number;
  phaseDeg: number;
  returnRatio: number;
  minValue: number;
  maxValue: number;
  /** `true` se ci sono pause (`hold`/tratti piatti), cadute (`fast`) o più picchi. */
  hasComplexLaw: boolean;
  /** `true` se la specifica usa `keys` (valori assoluti). */
  fromKeys: boolean;
}

/** Estrae ampiezza, fase, rapporto dei tempi e complessità da un `MotionSpec` scalare. */
export function extractScalarMotion(
  spec: MotionSpec,
  fallbackPeriodDeg: number,
): ExtractedScalarMotion | null {
  if (spec.params) {
    const amp = spec.kind === "oscillate" ? spec.params.amplitude_deg : spec.params.amplitude_mm;
    if (amp === undefined || !(Math.abs(amp) > 1e-6)) return null;
    const absAmp = Math.abs(amp);
    return {
      amplitude: absAmp,
      periodDeg: spec.params.period_deg ?? fallbackPeriodDeg,
      phaseDeg: spec.params.phase_deg ?? 0,
      returnRatio: spec.params.return_ratio ?? 1,
      minValue: -absAmp / 2,
      maxValue: absAmp / 2,
      hasComplexLaw: false,
      fromKeys: false,
    };
  }
  if (spec.keys && spec.keys.length >= 2) {
    const keys = spec.keys;
    const lastTheta = keys[keys.length - 1]?.theta_deg ?? fallbackPeriodDeg;
    const periodDeg = lastTheta > 1e-6 ? lastTheta : fallbackPeriodDeg;
    const n = 180;
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    let thetaMin = 0;
    let thetaMax = periodDeg / 2;
    for (let i = 0; i < n; i++) {
      const th = (periodDeg * i) / n;
      const v = keyValue(keys, th);
      if (typeof v !== "number") return null;
      if (v < minVal) {
        minVal = v;
        thetaMin = th;
      }
      if (v > maxVal) {
        maxVal = v;
        thetaMax = th;
      }
    }
    const amplitude = maxVal - minVal;
    if (!(amplitude > 1e-6)) return null;
    const goSpan = mod(thetaMax - thetaMin, periodDeg);
    const goFrac = Math.max(0.15, Math.min(0.85, goSpan / periodDeg));
    const returnRatio = goFrac / (1 - goFrac);
    let hasComplexLaw = false;
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1];
      const b = keys[i];
      if (!a || !b || typeof a.value !== "number" || typeof b.value !== "number") continue;
      const span = b.theta_deg - a.theta_deg;
      if (b.law === "hold" || b.law === "fast") hasComplexLaw = true;
      if (Math.abs(b.value - a.value) < 1e-6 && span > periodDeg * 0.05) hasComplexLaw = true;
    }
    return {
      amplitude,
      periodDeg,
      phaseDeg: thetaMin,
      returnRatio,
      minValue: minVal,
      maxValue: maxVal,
      hasComplexLaw,
      fromKeys: true,
    };
  }
  return null;
}

/** Valuta la curva desiderata sul periodo `T` (centrata sul punto medio di `obtained` se da `params`). */
export function evaluateDesiredCurve(
  spec: MotionSpec,
  thetas: readonly number[],
  obtained: readonly number[],
  periodDeg: number,
  isAngle: boolean,
): number[] {
  if (spec.keys && spec.keys.length >= 2) {
    const keys = spec.keys;
    return thetas.map((th, i) => {
      const want = keyValue(keys, th);
      const got = obtained[i] ?? 0;
      if (typeof want !== "number") return 0;
      if (isAngle) {
        const d = mod(got - want, 360);
        const signed = d > 180 ? d - 360 : d;
        return got - signed;
      }
      return want;
    });
  }
  const p = spec.params;
  const amp = (spec.kind === "oscillate" ? p?.amplitude_deg : p?.amplitude_mm) ?? 0;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of obtained) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const mid = Number.isFinite(lo) ? (lo + hi) / 2 : 0;
  return thetas.map(
    (th) =>
      mid + waveform(amp, p?.period_deg ?? periodDeg, p?.phase_deg ?? 0, p?.return_ratio ?? 1, th),
  );
}

/** Calcola scarto massimo, RMS e ampiezza ottenuta su un meccanismo planare. */
function evaluatePlanarCandidate(
  mech: Extract<
    Mechanism,
    { kind: "eccentric" | "scotch_yoke" | "slider_crank" | "slotted_lever" | "four_bar" }
  >,
  member: string,
  spec: MotionSpec,
  effectiveRatio: number,
  periodDeg: number,
  isAngle: boolean,
): {
  valid: boolean;
  maxDeviation: number;
  rmsDeviation: number;
  amplitudeObtained: number;
  returnRatioObtained: number;
  preview: SynthesisPreview;
} {
  const n = 180;
  const thetas = Array.from({ length: n + 1 }, (_, i) => (periodDeg * i) / n);
  const obtained: number[] = [];
  let prev: number | undefined;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  let idxMin = 0;
  let idxMax = 0;

  for (let i = 0; i <= n; i++) {
    const th = thetas[i] as number;
    const phi = effectiveRatio * th + (mech.phase_offset_deg ?? 0);
    const pose = solvePlanar(mech, phi);
    const raw = pose.members[member]?.value;
    if (!pose.closed || typeof raw !== "number") {
      return {
        valid: false,
        maxDeviation: Number.POSITIVE_INFINITY,
        rmsDeviation: Number.POSITIVE_INFINITY,
        amplitudeObtained: 0,
        returnRatioObtained: 1,
        preview: { unit: isAngle ? "deg" : "mm", thetas: [], desired: [], obtained: [] },
      };
    }
    const val = isAngle && prev !== undefined ? unwrapDeg(prev, raw) : raw;
    prev = val;
    obtained.push(val);
    if (i < n) {
      if (val < lo) {
        lo = val;
        idxMin = i;
      }
      if (val > hi) {
        hi = val;
        idxMax = i;
      }
    }
  }

  const desired = evaluateDesiredCurve(spec, thetas, obtained, periodDeg, isAngle);
  let maxDev = 0;
  let sumSq = 0;
  for (let i = 0; i <= n; i++) {
    const e = Math.abs((obtained[i] as number) - (desired[i] as number));
    if (e > maxDev) maxDev = e;
    sumSq += e * e;
  }
  const goFrac = mod(idxMax - idxMin, n) / n;
  const returnRatioObtained = goFrac > 1e-4 && goFrac < 1 - 1e-4 ? goFrac / (1 - goFrac) : 1;

  return {
    valid: true,
    maxDeviation: maxDev,
    rmsDeviation: Math.sqrt(sumSq / (n + 1)),
    amplitudeObtained: hi - lo,
    returnRatioObtained,
    preview: { unit: isAngle ? "deg" : "mm", thetas, desired, obtained },
  };
}

/** Determina il rapporto effettivo e l'eventuale riduzione necessaria per il periodo del moto. */
export function resolveEffectiveRatio(
  motionPeriodDeg: number,
  ctx: ResolvedSynthesisContext,
  existingShafts?: { id: string; ratio: number }[],
): { effectiveRatio: number; targetShaftId: string; suggestedReduction?: SuggestedReduction } {
  const targetAbsRatio = 360 / motionPeriodDeg;
  const currentAbsRatio = Math.abs(ctx.shaftRatio);
  if (Math.abs(targetAbsRatio - currentAbsRatio) / targetAbsRatio < 1e-3) {
    return { effectiveRatio: ctx.shaftRatio, targetShaftId: ctx.shaftId };
  }
  const existing = existingShafts?.find(
    (s) => Math.abs(Math.abs(s.ratio) - targetAbsRatio) / targetAbsRatio < 1e-3,
  );
  if (existing) {
    return {
      effectiveRatio: existing.ratio,
      targetShaftId: existing.id,
      suggestedReduction: buildSuggestedReduction(
        targetAbsRatio / currentAbsRatio,
        ctx,
        existing.id,
      ),
    };
  }
  const rel = targetAbsRatio / currentAbsRatio;
  const reduction = buildSuggestedReduction(rel, ctx);
  // Una coppia cilindrica esterna inverte il verso rispetto all'albero motore.
  const sign = ctx.shaftRatio >= 0 ? -1 : 1;
  return {
    effectiveRatio: sign * targetAbsRatio,
    targetShaftId: ctx.shaftId,
    suggestedReduction: reduction,
  };
}

/** Sintetizza `eccentric`, `scotch_yoke` e `slider_crank` per un moto `translate`. */
export function synthesizeTranslationLinkages(
  spec: MotionSpec,
  ctx: ResolvedSynthesisContext,
  existingShafts?: { id: string; ratio: number }[],
): SynthesisCandidate[] {
  const info = extractScalarMotion(spec, ctx.motionPeriodDeg);
  if (!info) return [];
  const { effectiveRatio, targetShaftId, suggestedReduction } = resolveEffectiveRatio(
    info.periodDeg,
    ctx,
    existingShafts,
  );

  const halfStroke = round3(info.amplitude / 2);
  // Con direction = [0, 1], s(φ) = r·sin(φ) ha il minimo a φ = 270°.
  const phaseOffset = round3(mod(270 - effectiveRatio * info.phaseDeg, 360));
  const common = {
    enabled: true as const,
    placement: ctx.placement,
    shaft_id: targetShaftId,
    axial_position: ctx.axialPosition,
    u_axis: ctx.uAxis,
    layer: 0,
    phase_offset_deg: phaseOffset,
  };

  const candidates: SynthesisCandidate[] = [];
  const complexNote: Diagnostic[] = info.hasComplexLaw
    ? [
        {
          code: "synthesis_approximate_waveform",
          severity: "warning",
          path: "mechanisms",
          message:
            "Il moto contiene pause o cadute: un leveraggio a manovella lo approssima soltanto (preferire la camma radiale).",
        },
      ]
    : [];

  // 1. Eccentrico
  const collarRadius = round3(
    Math.max(halfStroke + ctx.shaftDiameter / 2 + 3, halfStroke * 1.6 + 3),
  );
  const eccentricMech: Extract<Mechanism, { kind: "eccentric" }> = {
    ...common,
    id: "synth_eccentric",
    kind: "eccentric",
    eccentricity: halfStroke,
    collar_radius: collarRadius,
    direction: [0, 1],
  };
  const eccEval = evaluatePlanarCandidate(
    eccentricMech,
    "follower",
    spec,
    effectiveRatio,
    info.periodDeg,
    false,
  );
  candidates.push({
    id: "eccentric",
    family: "mechanism",
    kind: "eccentric",
    label: "Eccentrico",
    summary: `Eccentricità ${halfStroke} mm (corsa ${round3(info.amplitude)} mm), collare Ø${round3(collarRadius * 2)} mm`,
    simplicityRank: info.hasComplexLaw ? 11 : 1,
    mechanism: eccentricMech,
    suggestedReduction,
    outputMember: "follower",
    metrics: {
      unit: "mm",
      maxDeviation: round3(eccEval.maxDeviation),
      rmsDeviation: round3(eccEval.rmsDeviation),
      amplitudeDesired: round3(info.amplitude),
      amplitudeObtained: round3(eccEval.amplitudeObtained),
    },
    valid: eccEval.valid,
    diagnostics: [...complexNote],
    preview: eccEval.preview,
  });

  // 2. Glifo di Scott (scotch_yoke)
  const yokeMech: Extract<Mechanism, { kind: "scotch_yoke" }> = {
    ...common,
    id: "synth_scotch_yoke",
    kind: "scotch_yoke",
    crank_radius: halfStroke,
    direction: [0, 1],
  };
  const yokeEval = evaluatePlanarCandidate(
    yokeMech,
    "slider",
    spec,
    effectiveRatio,
    info.periodDeg,
    false,
  );
  candidates.push({
    id: "scotch_yoke",
    family: "mechanism",
    kind: "scotch_yoke",
    label: "Glifo di Scott (Scotch yoke)",
    summary: `Manovella ${halfStroke} mm (traslazione sinusoidale pura, corsa ${round3(info.amplitude)} mm)`,
    simplicityRank: info.hasComplexLaw ? 12 : 2,
    mechanism: yokeMech,
    suggestedReduction,
    outputMember: "slider",
    metrics: {
      unit: "mm",
      maxDeviation: round3(yokeEval.maxDeviation),
      rmsDeviation: round3(yokeEval.rmsDeviation),
      amplitudeDesired: round3(info.amplitude),
      amplitudeObtained: round3(yokeEval.amplitudeObtained),
    },
    valid: yokeEval.valid,
    diagnostics: [...complexNote],
    preview: yokeEval.preview,
  });

  // 3. Biella-manovella (slider_crank)
  const rodLength = round3(Math.max(halfStroke * 4, halfStroke + 12));
  const sliderMech: Extract<Mechanism, { kind: "slider_crank" }> = {
    ...common,
    id: "synth_slider_crank",
    kind: "slider_crank",
    crank: halfStroke,
    rod: rodLength,
    guide_offset: 0,
    direction: [0, 1],
  };
  const scEval = evaluatePlanarCandidate(
    sliderMech,
    "slider",
    spec,
    effectiveRatio,
    info.periodDeg,
    false,
  );
  candidates.push({
    id: "slider_crank",
    family: "mechanism",
    kind: "slider_crank",
    label: "Biella-manovella",
    summary: `Manovella ${halfStroke} mm, biella ${rodLength} mm (λ = ${round3(rodLength / halfStroke)}), corsa ${round3(info.amplitude)} mm`,
    simplicityRank: info.hasComplexLaw ? 13 : 3,
    mechanism: sliderMech,
    suggestedReduction,
    outputMember: "slider",
    metrics: {
      unit: "mm",
      maxDeviation: round3(scEval.maxDeviation),
      rmsDeviation: round3(scEval.rmsDeviation),
      amplitudeDesired: round3(info.amplitude),
      amplitudeObtained: round3(scEval.amplitudeObtained),
    },
    valid: scEval.valid,
    diagnostics: [...complexNote],
    preview: scEval.preview,
  });

  return candidates;
}

/** Trova il `phase_offset_deg` che porta il minimo del membro a `θ = phaseDeg`. */
function alignPhaseToMin(
  mech: Extract<Mechanism, { kind: "slotted_lever" | "four_bar" }>,
  member: string,
  effectiveRatio: number,
  phaseDeg: number,
): number {
  const n = 360;
  let prev: number | undefined;
  let minVal = Number.POSITIVE_INFINITY;
  let phiAtMin = 0;
  for (let i = 0; i < n; i++) {
    const phi = i;
    const pose = solvePlanar(mech, phi);
    const v = pose.members[member]?.value;
    if (!pose.closed || typeof v !== "number") continue;
    const val = prev !== undefined ? unwrapDeg(prev, v) : v;
    prev = val;
    if (val < minVal) {
      minVal = val;
      phiAtMin = phi;
    }
  }
  return round3(mod(phiAtMin - effectiveRatio * phaseDeg, 360));
}

interface FourBarDesign {
  crank: number;
  coupler: number;
  rocker: number;
  ground: number;
  branch: "open" | "crossed";
  muMin: number;
  muMax: number;
}

/** Verifica Grashof manovella-bilanciere e restituisce `[muMin, muMax]` o `null`. */
function evaluateCrankRockerQuality(
  a: number,
  b: number,
  c: number,
  g: number,
): [number, number] | null {
  if (!(a > 0 && b > 0 && c > 0 && g > 0)) return null;
  const maxL = Math.max(a, b, c, g);
  const minL = Math.min(a, b, c, g);
  if (minL !== a || maxL / minL > 15) return null;
  const sum = a + b + c + g;
  // Grashof stretto con margine per evitare punto di cambio ramo.
  if (a + maxL >= sum - a - maxL - 1e-3) return null;
  const dMin = Math.abs(g - a);
  const dMax = g + a;
  if (dMin <= Math.abs(b - c) + 1e-3 || dMax >= b + c - 1e-3) return null;
  const c1 = (b * b + c * c - dMin * dMin) / (2 * b * c);
  const c2 = (b * b + c * c - dMax * dMax) / (2 * b * c);
  if (Math.abs(c1) >= 1 || Math.abs(c2) >= 1) return null;
  const mu1 = Math.acos(c1) * RAD;
  const mu2 = Math.acos(c2) * RAD;
  return [Math.min(mu1, mu2), Math.max(mu1, mu2)];
}

/**
 * Sintesi in forma chiusa di un 4-bar manovella-bilanciere per escursione `swingDeg`
 * e rapporto dei tempi `returnRatio` (Alt / Brodell-Soni), massimizzando l'angolo di trasmissione.
 */
export function designCrankRocker(
  swingDeg: number,
  returnRatio: number,
  groundLength = 40,
): FourBarDesign | null {
  if (!(swingDeg > 1 && swingDeg < 150)) return null;
  const psi = swingDeg * DEG;
  const halfPsi = psi / 2;

  let best: FourBarDesign | null = null;
  let bestScore = -1;

  // Caso 1: ritorno simmetrico (centric crank-rocker, TR = 1).
  if (Math.abs(returnRatio - 1) < 1e-2) {
    for (let i = 0; i <= 20; i++) {
      const cRatio = 0.35 + (0.5 * i) / 20;
      const c = groundLength * cRatio;
      const a = c * Math.sin(halfPsi);
      const bSq = groundLength * groundLength - c * c * Math.cos(halfPsi) ** 2;
      if (bSq <= 0) continue;
      const b = Math.sqrt(bSq);
      const mu = evaluateCrankRockerQuality(a, b, c, groundLength);
      if (!mu) continue;
      const score = Math.min(mu[0], 180 - mu[1]);
      if (score > bestScore) {
        bestScore = score;
        best = {
          crank: round3(a),
          coupler: round3(b),
          rocker: round3(c),
          ground: round3(groundLength),
          branch: "open",
          muMin: mu[0],
          muMax: mu[1],
        };
      }
    }
    return best;
  }

  // Caso 2: ritorno rapido (TR ≠ 1), costruzione di Alt/Brodell-Soni.
  const rEff = returnRatio > 1 ? returnRatio : 1 / returnRatio;
  const alpha = (Math.PI * (rEff - 1)) / (rEff + 1);
  if (!(alpha > 1e-4 && alpha < Math.PI / 2)) return null;
  const sinAlpha = Math.sin(alpha);
  const cUnit = 1 / (2 * Math.sin(halfPsi));
  const gammaMax = (Math.PI - alpha) / 2 - 0.03;

  for (let i = 1; i <= 72; i++) {
    const gamma = 0.03 + ((gammaMax - 0.03) * i) / 72;
    const ob1 = Math.sin(alpha + gamma) / sinAlpha;
    const ob2 = Math.sin(gamma) / sinAlpha;
    const aU = (ob1 - ob2) / 2;
    const bU = (ob1 + ob2) / 2;
    if (!(aU > 0 && bU > aU)) continue;

    for (const sign of [1, -1] as const) {
      const angleOB1G = gamma + sign * (Math.PI / 2 - halfPsi);
      const gSq = ob1 * ob1 + cUnit * cUnit - 2 * ob1 * cUnit * Math.cos(angleOB1G);
      if (!(gSq > 1e-6)) continue;
      const gU = Math.sqrt(gSq);
      const scale = groundLength / gU;
      const a = aU * scale;
      const b = bU * scale;
      const c = cUnit * scale;
      const mu = evaluateCrankRockerQuality(a, b, c, groundLength);
      if (!mu) continue;
      const score = Math.min(mu[0], 180 - mu[1]);
      if (score > bestScore) {
        bestScore = score;
        best = {
          crank: round3(a),
          coupler: round3(b),
          rocker: round3(c),
          ground: round3(groundLength),
          branch: "open",
          muMin: mu[0],
          muMax: mu[1],
        };
      }
    }
  }
  return best;
}

/** Sintetizza `slotted_lever` e `four_bar` per un moto `oscillate`. */
export function synthesizeOscillationLinkages(
  spec: MotionSpec,
  ctx: ResolvedSynthesisContext,
  existingShafts?: { id: string; ratio: number }[],
): SynthesisCandidate[] {
  const info = extractScalarMotion(spec, ctx.motionPeriodDeg);
  if (!info || !(info.amplitude > 1 && info.amplitude < 150)) return [];

  const { effectiveRatio, targetShaftId, suggestedReduction } = resolveEffectiveRatio(
    info.periodDeg,
    ctx,
    existingShafts,
  );
  const candidates: SynthesisCandidate[] = [];
  const complexNote: Diagnostic[] = info.hasComplexLaw
    ? [
        {
          code: "synthesis_approximate_waveform",
          severity: "warning",
          path: "mechanisms",
          message:
            "Il moto contiene pause o cadute: un leveraggio lo approssima soltanto (preferire la camma radiale).",
        },
      ]
    : [];

  // 1. Glifo oscillante (`slotted_lever`): r / d = sin(Δψ / 2).
  if (info.amplitude < 120) {
    const dPivot = round3(Math.max(24, ctx.shaftDiameter * 3.5));
    const rCrank = round3(dPivot * Math.sin((info.amplitude / 2) * DEG));
    const leverLen = round3(dPivot + rCrank + 6);
    const naturalTR = (180 + info.amplitude) / (180 - info.amplitude);
    const baseSlotted: Extract<Mechanism, { kind: "slotted_lever" }> = {
      id: "synth_slotted_lever",
      kind: "slotted_lever",
      enabled: true,
      placement: ctx.placement,
      shaft_id: targetShaftId,
      axial_position: ctx.axialPosition,
      u_axis: ctx.uAxis,
      layer: 0,
      crank: rCrank,
      lever_pivot: [dPivot, 0],
      lever_length: leverLen,
      phase_offset_deg: 0,
    };
    baseSlotted.phase_offset_deg = alignPhaseToMin(
      baseSlotted,
      "lever",
      effectiveRatio,
      info.phaseDeg,
    );
    const evalSlotted = evaluatePlanarCandidate(
      baseSlotted,
      "lever",
      spec,
      effectiveRatio,
      info.periodDeg,
      true,
    );
    candidates.push({
      id: "slotted_lever",
      family: "mechanism",
      kind: "slotted_lever",
      label: "Glifo oscillante",
      summary: `Manovella ${rCrank} mm, perno a ${dPivot} mm, escursione ${round3(evalSlotted.amplitudeObtained)}° (rapporto tempi naturale ${round3(naturalTR)}:1)`,
      simplicityRank: info.hasComplexLaw ? 11 : 1,
      mechanism: baseSlotted,
      suggestedReduction,
      outputMember: "lever",
      metrics: {
        unit: "deg",
        maxDeviation: round3(evalSlotted.maxDeviation),
        rmsDeviation: round3(evalSlotted.rmsDeviation),
        amplitudeDesired: round3(info.amplitude),
        amplitudeObtained: round3(evalSlotted.amplitudeObtained),
        returnRatioObtained: round3(evalSlotted.returnRatioObtained),
      },
      valid: evalSlotted.valid,
      diagnostics: [...complexNote],
      preview: evalSlotted.preview,
    });
  }

  // 2. Quadrilatero articolato manovella-bilanciere (`four_bar`).
  const fbDesign = designCrankRocker(info.amplitude, info.returnRatio, 40);
  if (fbDesign) {
    // Scegliamo il ramo (`open`/`crossed`) che minimizza lo scarto (allineando andata/ritorno al verso dell'albero).
    let bestMech: Extract<Mechanism, { kind: "four_bar" }> | null = null;
    let bestEval: ReturnType<typeof evaluatePlanarCandidate> | null = null;
    for (const branch of ["open", "crossed"] as const) {
      const m: Extract<Mechanism, { kind: "four_bar" }> = {
        id: "synth_four_bar",
        kind: "four_bar",
        enabled: true,
        placement: ctx.placement,
        shaft_id: targetShaftId,
        axial_position: ctx.axialPosition,
        u_axis: ctx.uAxis,
        layer: 0,
        crank: fbDesign.crank,
        coupler: fbDesign.coupler,
        rocker: fbDesign.rocker,
        ground_pivot: [fbDesign.ground, 0],
        assembly_branch: branch,
        phase_offset_deg: 0,
      };
      m.phase_offset_deg = alignPhaseToMin(m, "rocker", effectiveRatio, info.phaseDeg);
      const ev = evaluatePlanarCandidate(m, "rocker", spec, effectiveRatio, info.periodDeg, true);
      if (ev.valid && (!bestEval || ev.maxDeviation < bestEval.maxDeviation)) {
        bestMech = m;
        bestEval = ev;
      }
    }

    if (bestMech && bestEval) {
      // Verifica reale dell'angolo di trasmissione sul ciclo con solveFourBar.
      let muMin = 180;
      let muMax = 0;
      for (let phi = 0; phi < 360; phi += 2) {
        const mu = transmissionAngleDeg(solveFourBar(bestMech, phi));
        if (mu !== null) {
          if (mu < muMin) muMin = mu;
          if (mu > muMax) muMax = mu;
        }
      }
      const diags: Diagnostic[] = [...complexNote];
      if (muMin < ctx.transmissionAngleMinDeg || muMax > 180 - ctx.transmissionAngleMinDeg) {
        diags.push({
          code: "four_bar_transmission_angle",
          severity: "warning",
          path: "mechanisms",
          message: `Angolo di trasmissione ${round3(muMin)}°–${round3(muMax)}° fuori dall'intervallo consigliato (${ctx.transmissionAngleMinDeg}°–${180 - ctx.transmissionAngleMinDeg}°).`,
        });
      }
      candidates.push({
        id: "four_bar",
        family: "mechanism",
        kind: "four_bar",
        label: "Quadrilatero articolato (4-bar)",
        summary: `Manovella ${bestMech.crank} · biella ${bestMech.coupler} · bilanciere ${bestMech.rocker} · telaio ${fbDesign.ground} mm (μ min ${round3(muMin)}°)`,
        simplicityRank: info.hasComplexLaw ? 12 : 2,
        mechanism: bestMech,
        suggestedReduction,
        outputMember: "rocker",
        metrics: {
          unit: "deg",
          maxDeviation: round3(bestEval.maxDeviation),
          rmsDeviation: round3(bestEval.rmsDeviation),
          amplitudeDesired: round3(info.amplitude),
          amplitudeObtained: round3(bestEval.amplitudeObtained),
          returnRatioObtained: round3(bestEval.returnRatioObtained),
          transmissionAngleMinDeg: round3(muMin),
          transmissionAngleMaxDeg: round3(muMax),
        },
        valid: true,
        diagnostics: diags,
        preview: bestEval.preview,
      });
    }
  }

  return candidates;
}
