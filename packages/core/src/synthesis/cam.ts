/**
 * Generazione diretta di una camma radiale (`radial_cam`) dalla curva del moto
 * (docs/spec.md §3.2, docs/roadmap.md M6):
 * - supporta sia `translate` (cedente traslante) sia `oscillate` (cedente oscillante);
 * - mappa `keys` (pause, salite, cadute) e `params` (2 fasi armoniche esatte) in `phases[]`;
 * - dimensiona automaticamente `base_radius` verificando chiusura, curvatura e angolo di pressione.
 */
import type { CamFollower, CamPhase, Mechanism } from "@da/schema";
import { analyzeRadialCam } from "../cams/analyze";
import { solveRadialCam } from "../cams/profile";
import type { Diagnostic } from "../diagnostics";
import { unwrapDeg } from "../mechanisms/analyze";
import { cross, dot, unit } from "../vec";
import { evaluateDesiredCurve, extractScalarMotion, resolveEffectiveRatio } from "./linkages";
import type { MotionSpec, ResolvedSynthesisContext, SynthesisCandidate } from "./types";

type RadialCam = Extract<Mechanism, { kind: "radial_cam" }>;

const mod360 = (x: number): number => ((x % 360) + 360) % 360;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Converte la legge di raccordo di una chiave `MotionKey` in `CamPhase["law"]`. */
function mapKeyLawToCamLaw(
  keyLaw: "linear" | "hold" | "smooth" | "fast" | undefined,
  fromLift: number,
  toLift: number,
  camReturn: CamFollower["return"],
): CamPhase["law"] {
  if (Math.abs(toLift - fromLift) < 1e-6) return "dwell";
  const descending = toLift < fromLift;
  switch (keyLaw) {
    case "hold":
      return descending && camReturn !== "positive" ? "snap" : "cycloidal";
    case "fast":
      return descending && camReturn !== "positive" ? "drop" : "polynomial_345";
    case "smooth":
      return "cycloidal";
    case "linear":
    case undefined:
      return "harmonic";
  }
}

/**
 * Converte `MotionSpec` (`keys` o `params`) in `phases[]` contigue su `[0, 360°]`
 * e restituisce l'eventuale `phase_offset_deg` e l'alzata massima.
 */
export function buildCamPhasesFromMotion(
  spec: MotionSpec,
  motionPeriodDeg: number,
  effectiveRatio: number,
  camReturn: CamFollower["return"],
): { phases: CamPhase[]; phaseOffsetDeg: number; maxLift: number; minValue: number } | null {
  if (spec.params) {
    const rawAmp = spec.kind === "oscillate" ? spec.params.amplitude_deg : spec.params.amplitude_mm;
    if (rawAmp === undefined || !(Math.abs(rawAmp) > 1e-6)) return null;
    const amp = round3(Math.abs(rawAmp));
    const r = spec.params.return_ratio ?? 1;
    const goDeg = round3((360 * r) / (1 + r));
    const phaseDeg = spec.params.phase_deg ?? 0;

    // Se l'albero ruota in senso negativo (`k < 0`), `ψ(θ) = k·θ + phaseOffset` decresce:
    // invertiamo le fasi così il profilo percorso al contrario produce esattamente andata → ritorno.
    const phases: CamPhase[] =
      effectiveRatio >= 0
        ? [
            { from_deg: 0, to_deg: goDeg, law: "harmonic", to_lift: amp },
            { from_deg: goDeg, to_deg: 360, law: "harmonic", to_lift: 0 },
          ]
        : [
            { from_deg: 0, to_deg: round3(360 - goDeg), law: "harmonic", to_lift: amp },
            { from_deg: round3(360 - goDeg), to_deg: 360, law: "harmonic", to_lift: 0 },
          ];
    const phaseOffsetDeg = round3(mod360(-effectiveRatio * phaseDeg));
    return { phases, phaseOffsetDeg, maxLift: amp, minValue: 0 };
  }

  if (!spec.keys || spec.keys.length < 2) return null;
  const keys = spec.keys;
  const values = keys.map((k) => k.value);
  if (values.some((v) => typeof v !== "number")) return null;
  const numValues = values as number[];
  const minValue = Math.min(...numValues);
  const maxValue = Math.max(...numValues);
  const maxLift = maxValue - minValue;
  if (!(maxLift > 1e-6)) return null;

  interface RawSeg {
    from: number;
    to: number;
    fromLift: number;
    toLift: number;
    law: CamPhase["law"];
  }
  const segs: RawSeg[] = [];
  const scale = 360 / motionPeriodDeg;

  // Riempimento iniziale se la prima chiave è dopo θ = 0.
  const firstTheta = keys[0]?.theta_deg ?? 0;
  const firstLift = round3((numValues[0] ?? minValue) - minValue);
  if (firstTheta > 1e-6) {
    segs.push({
      from: 0,
      to: round3(firstTheta * scale),
      fromLift: firstLift,
      toLift: firstLift,
      law: "dwell",
    });
  }

  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (!a || !b) continue;
    const from = round3(a.theta_deg * scale);
    const to = round3(Math.min(360, b.theta_deg * scale));
    if (to <= from + 1e-6) continue;
    const fromLift = round3((numValues[i - 1] ?? minValue) - minValue);
    const toLift = round3((numValues[i] ?? minValue) - minValue);
    segs.push({
      from,
      to,
      fromLift,
      toLift,
      law: mapKeyLawToCamLaw(b.law, fromLift, toLift, camReturn),
    });
  }

  // Riempimento finale fino a 360° se necessario.
  const lastTo = segs[segs.length - 1]?.to ?? 0;
  const lastLift = segs[segs.length - 1]?.toLift ?? firstLift;
  if (lastTo < 360 - 1e-6) {
    segs.push({
      from: lastTo,
      to: 360,
      fromLift: lastLift,
      toLift: firstLift,
      law: Math.abs(firstLift - lastLift) < 1e-6 ? "dwell" : "cycloidal",
    });
  }
  if (segs.length === 0) return null;

  // Assicura chiusura esatta sull'estremo 360°.
  const lastSeg = segs[segs.length - 1] as RawSeg;
  lastSeg.to = 360;

  let phases: CamPhase[];
  if (effectiveRatio >= 0) {
    phases = segs.map((s) => ({
      from_deg: s.from,
      to_deg: s.to,
      law: s.law,
      to_lift: s.toLift,
    }));
  } else {
    // Albero in senso negativo: inversione dell'ordine delle fasi su [0, 360].
    // Un tratto che nel tempo scende diventa in salita lungo φ crescente: `drop`/`snap`
    // (che per regola devono scendere) si sostituiscono con leggi di salita equivalenti,
    // così la camma percorsa al contrario produce comunque una caduta rapida nel tempo.
    phases = [...segs].reverse().map((s) => ({
      from_deg: round3(360 - s.to),
      to_deg: round3(360 - s.from),
      law: s.law === "drop" ? "polynomial_345" : s.law === "snap" ? "cycloidal" : s.law,
      to_lift: s.fromLift,
    }));
  }
  // Rende esattamente contigui gli estremi dopo gli arrotondamenti.
  if (phases[0]) phases[0].from_deg = 0;
  for (let i = 1; i < phases.length; i++) {
    const prev = phases[i - 1] as CamPhase;
    const curr = phases[i] as CamPhase;
    curr.from_deg = prev.to_deg;
  }
  const finalPhase = phases[phases.length - 1];
  if (finalPhase) finalPhase.to_deg = 360;

  return { phases, phaseOffsetDeg: 0, maxLift, minValue };
}

/** Verifica se la direzione locale `[0, 1]` del cedente traslante è compatibile col ritorno a gravità. */
function isGravityCompatible(ctx: ResolvedSynthesisContext): boolean {
  const w = unit(ctx.shaftAxis);
  const u = unit(ctx.uAxis);
  const gDir = unit(ctx.gravity.direction);
  if (!w || !u || !gDir) return false;
  // direction = [0, 1] → asse locale v = axis × u nel mondo.
  const v = unit(cross(w, u));
  if (!v) return false;
  const gEff = -dot(gDir, v) * ctx.gravity.magnitude_mm_s2;
  return gEff > 100;
}

/** Sintetizza una `radial_cam` (traslante o oscillante) dimensionando automaticamente il raggio base. */
export function synthesizeRadialCam(
  spec: MotionSpec,
  ctx: ResolvedSynthesisContext,
  existingShafts?: { id: string; ratio: number }[],
): SynthesisCandidate | null {
  if (spec.kind !== "translate" && spec.kind !== "oscillate") return null;
  const info = extractScalarMotion(spec, ctx.motionPeriodDeg);
  if (!info) return null;

  const { effectiveRatio, targetShaftId, suggestedReduction } = resolveEffectiveRatio(
    info.periodDeg,
    ctx,
    existingShafts,
  );

  // Scegliamo un ritorno compatibile con la gravità e il contatto.
  let camReturn = ctx.camReturn;
  const camContact: CamFollower["contact"] = camReturn === "positive" ? "roller" : ctx.camContact;
  if (camReturn === "gravity" && spec.kind === "translate" && !isGravityCompatible(ctx)) {
    camReturn = "spring_external";
  }

  const built = buildCamPhasesFromMotion(spec, info.periodDeg, effectiveRatio, camReturn);
  if (!built) return null;

  const rollerRadius = camContact === "roller" ? 3 : undefined;
  const minBase = Math.max(ctx.shaftDiameter / 2 + 6, 12);

  const makeCam = (baseRadius: number, oscBranch: "open" | "crossed" = "open"): RadialCam => {
    const rBase = round3(baseRadius);
    let follower: CamFollower;
    if (spec.kind === "translate") {
      // Piccolo offset favorevole (2 mm nel segno di rotazione) per ridurre l'angolo di pressione in salita.
      const offset = effectiveRatio >= 0 ? 2 : -2;
      follower = {
        motion: "translating",
        contact: camContact,
        ...(rollerRadius !== undefined ? { roller_radius: rollerRadius } : {}),
        return: camReturn,
        direction: [0, 1],
        offset,
      };
    } else {
      const armLength = round3(Math.max(28, rBase * 2.1));
      const pitchR = rBase + (rollerRadius ?? 0);
      const pivotDist = round3(Math.hypot(armLength, pitchR));
      follower = {
        motion: "oscillating",
        contact: camContact,
        ...(rollerRadius !== undefined ? { roller_radius: rollerRadius } : {}),
        return: camReturn,
        pivot: [pivotDist, 0],
        arm_length: armLength,
        assembly_branch: oscBranch,
      };
    }
    return {
      id: "synth_cam",
      kind: "radial_cam",
      enabled: true,
      placement: ctx.placement,
      shaft_id: targetShaftId,
      axial_position: ctx.axialPosition,
      u_axis: ctx.uAxis,
      layer: 0,
      phase_offset_deg: built.phaseOffsetDeg,
      base_radius: rBase,
      follower,
      phases: built.phases,
    };
  };

  // Per cedente oscillante scegliamo il ramo (`open` vs `crossed`) in cui l'aumento di alzata
  // corrisponde a un aumento dell'angolo del membro (evitando inversione di fase).
  let oscBranch: "open" | "crossed" = "open";
  if (spec.kind === "oscillate") {
    const testCam = makeCam(minBase, "open");
    const p0 = solveRadialCam(testCam, 0);
    const pMid = solveRadialCam(testCam, 90);
    const s0 = p0.valid ? p0.value : 0;
    const sMid = pMid.valid ? unwrapDeg(s0, pMid.value) : 0;
    const lift0 = built.phases[0]?.to_lift ?? 0;
    // Se il membro diminuisce mentre la camma sale, il ramo `crossed` inverte il verso del braccio.
    if (lift0 > 0 && sMid < s0) oscBranch = "crossed";
  }

  // Ricerca del `base_radius` minimo che soddisfa chiusura, curvatura e angolo di pressione ≤ warn.
  const opts = {
    pressureAngleWarnDeg: ctx.pressureAngleWarnDeg,
    pressureAngleCriticalDeg: ctx.pressureAngleCriticalDeg,
  };
  let chosenCam = makeCam(minBase, oscBranch);
  let chosenAnalysis = analyzeRadialCam(chosenCam, effectiveRatio, "mechanisms[0]", opts);

  const isGood = (res: ReturnType<typeof analyzeRadialCam>) =>
    res.closes &&
    !res.diagnostics.some((d) => d.severity === "error") &&
    res.derived.max_pressure_angle_deg <= ctx.pressureAngleWarnDeg;

  if (!isGood(chosenAnalysis)) {
    let lo = minBase;
    let hi = minBase;
    let found = false;
    for (let k = 0; k < 8; k++) {
      hi = round3(hi * 1.45);
      const cand = makeCam(hi, oscBranch);
      const res = analyzeRadialCam(cand, effectiveRatio, "mechanisms[0]", opts);
      if (isGood(res)) {
        chosenCam = cand;
        chosenAnalysis = res;
        found = true;
        break;
      }
      lo = hi;
    }
    if (found) {
      for (let k = 0; k < 10; k++) {
        const mid = round3((lo + hi) / 2);
        const cand = makeCam(mid, oscBranch);
        const res = analyzeRadialCam(cand, effectiveRatio, "mechanisms[0]", opts);
        if (isGood(res)) {
          chosenCam = cand;
          chosenAnalysis = res;
          hi = mid;
        } else {
          lo = mid;
        }
      }
    }
  }

  // Campionamento della curva ottenuta sul periodo del moto per il confronto.
  const isAngle = spec.kind === "oscillate";
  const n = 180;
  const thetas = Array.from({ length: n + 1 }, (_, i) => (info.periodDeg * i) / n);
  const obtained: number[] = [];
  let prev: number | undefined;
  let minGot = Number.POSITIVE_INFINITY;
  let maxGot = Number.NEGATIVE_INFINITY;
  let valid =
    chosenAnalysis.closes && !chosenAnalysis.diagnostics.some((d) => d.severity === "error");

  for (const th of thetas) {
    const phi = effectiveRatio * th + (chosenCam.phase_offset_deg ?? 0);
    const pose = solveRadialCam(chosenCam, phi);
    if (!pose.valid) {
      valid = false;
      obtained.push(0);
      continue;
    }
    const v = isAngle && prev !== undefined ? unwrapDeg(prev, pose.value) : pose.value;
    prev = v;
    obtained.push(v);
    if (v < minGot) minGot = v;
    if (v > maxGot) maxGot = v;
  }

  const desired = evaluateDesiredCurve(spec, thetas, obtained, info.periodDeg, isAngle);
  let maxDev = 0;
  let sumSq = 0;
  for (let i = 0; i <= n; i++) {
    const e = Math.abs((obtained[i] as number) - (desired[i] as number));
    if (e > maxDev) maxDev = e;
    sumSq += e * e;
  }

  const diagnostics: Diagnostic[] = [...chosenAnalysis.diagnostics];
  const returnLabel =
    camReturn === "gravity"
      ? "gravità"
      : camReturn === "positive"
        ? "positivo (canale)"
        : "molla esterna";
  const followerLabel = isAngle ? "cedente oscillante" : "cedente traslante";

  return {
    id: "radial_cam",
    family: "mechanism",
    kind: "radial_cam",
    label: `Camma radiale (${followerLabel})`,
    summary: `Raggio base ${chosenCam.base_radius} mm, ${built.phases.length} fasi, ritorno ${returnLabel}, pressione max ${round3(chosenAnalysis.derived.max_pressure_angle_deg)}°`,
    // Se il moto ha pause/cadute la camma è il candidato #1; altrimenti viene dopo i leveraggi più semplici.
    simplicityRank: info.hasComplexLaw ? 1 : 4,
    mechanism: chosenCam,
    suggestedReduction,
    outputMember: "follower",
    metrics: {
      unit: isAngle ? "deg" : "mm",
      maxDeviation: round3(maxDev),
      rmsDeviation: round3(Math.sqrt(sumSq / (n + 1))),
      amplitudeDesired: round3(info.amplitude),
      amplitudeObtained: Number.isFinite(minGot) ? round3(maxGot - minGot) : 0,
      maxPressureAngleDeg: round3(chosenAnalysis.derived.max_pressure_angle_deg),
      minCurvatureRadiusMm:
        chosenAnalysis.derived.min_curvature_radius !== null
          ? round3(chosenAnalysis.derived.min_curvature_radius)
          : null,
    },
    valid,
    diagnostics,
    preview: { unit: isAngle ? "deg" : "mm", thetas, desired, obtained },
  };
}
