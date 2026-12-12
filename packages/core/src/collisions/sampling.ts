/**
 * Campionamento adattivo sul periodo macchina per le verifiche di volume e collisione
 * (docs/spec.md §3.5, docs/roadmap.md M4):
 * - parte dal passo base `timeline.base_step_deg` (o opzione `baseStepDeg`);
 * - infittisce automaticamente dove gli inviluppi mobili avanzano più di `MAX_LINEAR_STEP_MM`
 *   oppure in corrispondenza di fasi `drop`/`snap` delle camme.
 */
import type { Automa } from "@da/schema";
import type { KinematicGraph } from "../graph";
import { crankAngleDeg } from "../mechanisms/analyze";
import type { TransmissionAnalysis } from "../transmissions";
import { norm, sub } from "../vec";
import { type CollisionBody, collectEnvelopesAt } from "./envelopes";

/** Tetto massimo di campioni sul periodo macchina (evita esplosioni su periodi lunghissimi). */
export const MAX_COLLISION_SAMPLES = 7200;
/** Soglia di spostamento massimo (mm) tra due campioni prima di bisecare l'intervallo. */
export const MAX_LINEAR_STEP_MM = 2.5;
/** Passo minimo consentito dal raffinamento adattivo (gradi). */
export const MIN_ADAPTIVE_STEP_DEG = 0.25;
/** Profondità massima di bisezione ricorsiva per intervallo (`baseStep / 2^depth`). */
export const MAX_ADAPTIVE_DEPTH = 4;

export interface CollisionSample {
  readonly thetaDeg: number;
  readonly bodies: readonly CollisionBody[];
}

export interface AdaptiveSamplingResult {
  readonly samples: readonly CollisionSample[];
  /** Periodo macchina (gradi) su cui i campioni sono distribuiti in `[0, periodDeg)`. */
  readonly periodDeg: number;
  readonly baseStepDeg: number;
  readonly minStepDeg: number;
  readonly maxStepDeg: number;
  readonly adaptiveRefinements: number;
  readonly capped: boolean;
}

/** Stima conservativa dello spostamento massimo (mm) tra due istantanee di inviluppi mobili. */
function maxMovingDisplacement(a: readonly CollisionBody[], b: readonly CollisionBody[]): number {
  const byKey = new Map<string, CollisionBody>();
  for (const body of a) {
    if (!body.isStatic) byKey.set(body.key, body);
  }
  let maxD = 0;
  for (const bodyB of b) {
    if (bodyB.isStatic) continue;
    const bodyA = byKey.get(bodyB.key);
    if (!bodyA) continue;
    const centerShift = norm(sub(bodyB.envelope.center, bodyA.envelope.center));
    // Stima anche la variazione degli estremi AABB (cattura rotazioni pure attorno al centro).
    let cornerShift = 0;
    for (let k = 0; k < 3; k++) {
      const dMin = Math.abs((bodyB.envelope.aabb.min[k] ?? 0) - (bodyA.envelope.aabb.min[k] ?? 0));
      const dMax = Math.abs((bodyB.envelope.aabb.max[k] ?? 0) - (bodyA.envelope.aabb.max[k] ?? 0));
      if (dMin > cornerShift) cornerShift = dMin;
      if (dMax > cornerShift) cornerShift = dMax;
    }
    const d = Math.max(centerShift, cornerShift);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Rileva se nell'intervallo `[thetaA, thetaB]` una camma attiva attraversa una fase `drop` o `snap`. */
function hasFastCamPhase(
  doc: Automa,
  graph: KinematicGraph,
  thetaA: number,
  thetaB: number,
): boolean {
  for (const m of doc.mechanisms) {
    if (!m.enabled || m.kind !== "radial_cam") continue;
    const phiA = crankAngleDeg(graph, m, thetaA, doc);
    const phiB = crankAngleDeg(graph, m, thetaB, doc);
    if (phiA === null || phiB === null) continue;
    const lo = Math.min(phiA, phiB);
    const hi = Math.max(phiA, phiB);
    const fullTurn = hi - lo >= 360;
    const shift = Math.floor(lo / 360) * 360;
    const s0 = lo - shift;
    const s1 = hi - shift;
    for (const ph of m.phases) {
      if (ph.law !== "drop" && ph.law !== "snap") continue;
      if (
        fullTurn ||
        (s0 <= ph.to_deg && s1 >= ph.from_deg) ||
        (s0 <= ph.to_deg + 360 && s1 >= ph.from_deg + 360)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function buildAdaptiveSamples(
  doc: Automa,
  graph: KinematicGraph,
  transmissions: TransmissionAnalysis,
  options: { baseStepDeg?: number; layerStepMm?: number } = {},
): AdaptiveSamplingResult {
  const period = graph.machinePeriodDeg ?? 360;
  const requestedBase = Math.max(
    0.25,
    Math.min(90, options.baseStepDeg ?? doc.timeline.base_step_deg),
  );
  const rawCount = Math.ceil(period / requestedBase);
  const capped = rawCount > MAX_COLLISION_SAMPLES;
  const coarseCount = Math.max(12, Math.min(rawCount, MAX_COLLISION_SAMPLES));
  const coarseStep = period / coarseCount;

  const evalAt = (thetaDeg: number): CollisionSample => ({
    thetaDeg,
    bodies: collectEnvelopesAt(doc, graph, transmissions, thetaDeg, options.layerStepMm),
  });

  // Griglia iniziale su [0, period)
  const coarse: CollisionSample[] = [];
  for (let i = 0; i < coarseCount; i++) {
    coarse.push(evalAt(i * coarseStep));
  }

  const samples: CollisionSample[] = [];
  let refinements = 0;
  let totalCount = coarse.length;
  let minStep = coarseStep;
  let maxStep = coarseStep;

  const refineInterval = (left: CollisionSample, right: CollisionSample, depth: number): void => {
    const dt = right.thetaDeg - left.thetaDeg;
    if (dt < minStep) minStep = dt;
    if (dt > maxStep) maxStep = dt;

    const canSplit =
      depth < MAX_ADAPTIVE_DEPTH &&
      dt / 2 >= MIN_ADAPTIVE_STEP_DEG &&
      totalCount < MAX_COLLISION_SAMPLES;

    if (canSplit) {
      const disp = maxMovingDisplacement(left.bodies, right.bodies);
      const fastCam = depth < 2 && hasFastCamPhase(doc, graph, left.thetaDeg, right.thetaDeg);
      if (disp > MAX_LINEAR_STEP_MM || fastCam) {
        const mid = evalAt((left.thetaDeg + right.thetaDeg) / 2);
        totalCount++;
        refinements++;
        refineInterval(left, mid, depth + 1);
        samples.push(mid);
        refineInterval(mid, right, depth + 1);
      }
    }
  };

  for (let i = 0; i < coarse.length; i++) {
    const cur = coarse[i] as CollisionSample;
    const next: CollisionSample =
      i + 1 < coarse.length
        ? (coarse[i + 1] as CollisionSample)
        : { thetaDeg: period, bodies: (coarse[0] as CollisionSample).bodies };
    samples.push(cur);
    refineInterval(cur, next, 0);
  }

  return {
    samples,
    periodDeg: period,
    baseStepDeg: requestedBase,
    minStepDeg: minStep,
    maxStepDeg: maxStep,
    adaptiveRefinements: refinements,
    capped,
  };
}
