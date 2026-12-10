/**
 * Sintesi numerica deterministica di un quadrilatero articolato (`four_bar`)
 * per inseguire una traiettoria chiusa `path` col `coupler_point` (docs/spec.md §3.2).
 *
 * Per ogni candidato `(a, b, c, gx, gy, phase_offset_deg)` la posizione ottima
 * `(along, normal)` del punto di biella in norma L2 è calcolata in forma chiusa
 * (proiezione lineare), riducendo l'ottimizzazione non lineare a 6 dimensioni.
 * Un PRNG deterministico (Mulberry32) garantisce riproducibilità al 100%.
 */
import type { Mechanism } from "@da/schema";
import type { Diagnostic } from "../diagnostics";
import { keyValue } from "../mechanisms/motions";
import type { V2 } from "../mechanisms/plane";
import { perp2, solveFourBar, unit2 } from "../mechanisms/solvers";
import { resolveEffectiveRatio } from "./linkages";
import type { MotionSpec, ResolvedSynthesisContext, SynthesisCandidate } from "./types";

type FourBarMech = Extract<Mechanism, { kind: "four_bar" }>;

const RAD = 180 / Math.PI;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const mod360 = (x: number): number => ((x % 360) + 360) % 360;

/** PRNG deterministico Mulberry32: nessun `Math.random()`, risultati ripetibili. */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface EvalResult {
  cost: number;
  rms: number;
  maxErr: number;
  along: number;
  normal: number;
  muMin: number;
  muMax: number;
}

const INF_EVAL: EvalResult = {
  cost: 1e12,
  rms: 1e9,
  maxErr: 1e9,
  along: 0,
  normal: 0,
  muMin: 0,
  muMax: 180,
};

/**
 * Valuta un 4-bar `[a, b, c, gx, gy, phaseOffsetDeg]` su una traiettoria `targets`,
 * trovando analiticamente `(along, normal)` ottimi.
 */
function evalCandidate(
  v: readonly number[],
  branch: "open" | "crossed",
  targets: readonly V2[],
  basePhis: readonly number[],
  charRadius: number,
  minMuDeg: number,
): EvalResult {
  const a = v[0] as number;
  const b = v[1] as number;
  const c = v[2] as number;
  const gx = v[3] as number;
  const gy = v[4] as number;
  const phase = v[5] as number;

  const g = Math.hypot(gx, gy);
  const minLink = Math.max(2, charRadius * 0.15);
  const maxLink = Math.max(80, charRadius * 9);
  if (
    !(a >= minLink && b >= minLink && c >= minLink && g >= minLink) ||
    a > maxLink ||
    b > maxLink ||
    c > maxLink ||
    g > maxLink
  ) {
    return INF_EVAL;
  }
  // Grashof manovella-bilanciere stretto: `a` è il più corto e `a + max < altri due`.
  const maxOther = Math.max(b, c, g);
  if (a >= b || a >= c || a >= g) return INF_EVAL;
  const sumOther = b + c + g;
  if (a + maxOther >= sumOther - maxOther - 0.15) return INF_EVAL;
  const dMin = g - a;
  const dMax = g + a;
  if (dMin <= Math.abs(b - c) + 0.1 || dMax >= b + c - 0.1) return INF_EVAL;

  const c1 = (b * b + c * c - dMin * dMin) / (2 * b * c);
  const c2 = (b * b + c * c - dMax * dMax) / (2 * b * c);
  if (Math.abs(c1) >= 0.9999 || Math.abs(c2) >= 0.9999) return INF_EVAL;
  const mu1 = Math.acos(c1) * RAD;
  const mu2 = Math.acos(c2) * RAD;
  const muMin = Math.min(mu1, mu2);
  const muMax = Math.max(mu1, mu2);

  const n = targets.length;
  const mech: FourBarMech = {
    id: "_opt",
    kind: "four_bar",
    enabled: true,
    placement: "external",
    shaft_id: "_s",
    axial_position: 0,
    u_axis: [1, 0, 0],
    crank: a,
    coupler: b,
    rocker: c,
    ground_pivot: [gx, gy],
    assembly_branch: branch,
  };

  const As: V2[] = new Array(n);
  const Us: V2[] = new Array(n);
  const Vs: V2[] = new Array(n);
  let sumAlong = 0;
  let sumNormal = 0;

  for (let i = 0; i < n; i++) {
    const pose = solveFourBar(mech, (basePhis[i] as number) + phase);
    const A = pose.points.A;
    const B = pose.points.B;
    if (!pose.closed || !A || !B) return INF_EVAL;
    const u = unit2([B[0] - A[0], B[1] - A[1]]);
    const w = perp2(u);
    const T = targets[i] as V2;
    const dx = T[0] - A[0];
    const dy = T[1] - A[1];
    As[i] = A;
    Us[i] = u;
    Vs[i] = w;
    sumAlong += dx * u[0] + dy * u[1];
    sumNormal += dx * w[0] + dy * w[1];
  }

  const along = sumAlong / n;
  const normal = sumNormal / n;

  let sumSq = 0;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const A = As[i] as V2;
    const u = Us[i] as V2;
    const w = Vs[i] as V2;
    const T = targets[i] as V2;
    const px = A[0] + along * u[0] + normal * w[0];
    const py = A[1] + along * u[1] + normal * w[1];
    const err = Math.hypot(px - T[0], py - T[1]);
    sumSq += err * err;
    if (err > maxErr) maxErr = err;
  }
  const rms = Math.sqrt(sumSq / n);

  // Penalità morbide: angolo di trasmissione e distanza eccessiva del punto di biella.
  const muWorst = Math.min(muMin, 180 - muMax);
  // Margine di 1° sulla soglia: la penalità è morbida e senza margine l'ottimo cade appena sotto.
  const muTarget = minMuDeg + 1;
  const muPen = muWorst < muTarget ? ((muTarget - muWorst) / 10) ** 2 * charRadius * 0.4 : 0;
  const cpDist = Math.hypot(along, normal);
  const cpLimit = b * 3.0;
  const cpPen = cpDist > cpLimit ? (cpDist - cpLimit) * 0.25 : 0;

  return {
    cost: rms + 0.35 * maxErr + muPen + cpPen,
    rms,
    maxErr,
    along,
    normal,
    muMin,
    muMax,
  };
}

/** Ottimizzatore Nelder-Mead compatto in `D` dimensioni (deterministico). */
function nelderMead(
  start: number[],
  step: number[],
  objective: (v: readonly number[]) => number,
  maxIter: number,
): { point: number[]; value: number } {
  const d = start.length;
  const simplex: { x: number[]; f: number }[] = [{ x: [...start], f: objective(start) }];
  for (let i = 0; i < d; i++) {
    const p = [...start];
    p[i] = (p[i] as number) + (step[i] as number);
    simplex.push({ x: p, f: objective(p) });
  }

  const centroid = (pts: { x: number[] }[]): number[] => {
    const c = new Array<number>(d).fill(0);
    for (const p of pts) {
      for (let i = 0; i < d; i++) c[i] = (c[i] as number) + (p.x[i] as number);
    }
    for (let i = 0; i < d; i++) c[i] = (c[i] as number) / pts.length;
    return c;
  };
  const combine = (a: readonly number[], b: readonly number[], alpha: number): number[] =>
    a.map((ai, i) => ai + alpha * ((b[i] as number) - ai));

  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((p, q) => p.f - q.f);
    const best = simplex[0] as { x: number[]; f: number };
    const secondWorst = simplex[d - 1] as { x: number[]; f: number };
    const worst = simplex[d] as { x: number[]; f: number };
    if (worst.f - best.f < 1e-6) break;

    const c = centroid(simplex.slice(0, d));
    const xr = combine(c, worst.x, -1);
    const fr = objective(xr);

    if (fr < best.f) {
      const xe = combine(c, xr, 2);
      const fe = objective(xe);
      simplex[d] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr };
    } else if (fr < secondWorst.f) {
      simplex[d] = { x: xr, f: fr };
    } else {
      const xc = fr < worst.f ? combine(c, xr, 0.5) : combine(c, worst.x, 0.5);
      const fc = objective(xc);
      if (fc < Math.min(fr, worst.f)) {
        simplex[d] = { x: xc, f: fc };
      } else {
        for (let i = 1; i <= d; i++) {
          const si = simplex[i] as { x: number[]; f: number };
          const xs = combine(best.x, si.x, 0.5);
          simplex[i] = { x: xs, f: objective(xs) };
        }
      }
    }
  }
  simplex.sort((p, q) => p.f - q.f);
  const top = simplex[0] as { x: number[]; f: number };
  return { point: top.x, value: top.f };
}

/** Sintetizza uno o due 4-bar (`coupler_point`) che approssimano una traiettoria chiusa `path`. */
export function synthesizePathFourBar(
  spec: MotionSpec,
  ctx: ResolvedSynthesisContext,
  existingShafts?: { id: string; ratio: number }[],
): SynthesisCandidate[] {
  if (spec.kind !== "path" || !spec.keys || spec.keys.length < 2) return [];
  const keys = spec.keys;
  if (keys.some((k) => !Array.isArray(k.value))) return [];

  const lastTheta = keys[keys.length - 1]?.theta_deg ?? ctx.motionPeriodDeg;
  const periodDeg = lastTheta > 1e-6 ? lastTheta : ctx.motionPeriodDeg;
  const { effectiveRatio, targetShaftId, suggestedReduction } = resolveEffectiveRatio(
    periodDeg,
    ctx,
    existingShafts,
  );

  // Campioniamo 36 punti per l'ottimizzazione veloce.
  const nOpt = 36;
  const targetsOpt: V2[] = [];
  const basePhisOpt: number[] = [];
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < nOpt; i++) {
    const th = (periodDeg * i) / nOpt;
    const pt = keyValue(keys, th);
    if (!Array.isArray(pt)) return [];
    const ptV2: V2 = [pt[0], pt[1]];
    targetsOpt.push(ptV2);
    basePhisOpt.push(effectiveRatio * th);
    cx += ptV2[0];
    cy += ptV2[1];
  }
  cx /= nOpt;
  cy /= nOpt;
  let sumR2 = 0;
  for (const p of targetsOpt) {
    sumR2 += (p[0] - cx) ** 2 + (p[1] - cy) ** 2;
  }
  const R = Math.max(5, Math.sqrt(sumR2 / nOpt));
  const D = Math.max(R, Math.hypot(cx, cy));
  const minMu = Math.max(30, ctx.transmissionAngleMinDeg);

  // Generazione deterministica dei seed (template classici + scala su baricentro + quasi-casuali).
  const rng = mulberry32(0x4d36_5041);
  interface Seed {
    x: number[];
    branch: "open" | "crossed";
    cost: number;
  }
  const seeds: Seed[] = [];
  const trySeed = (x: number[], branch: "open" | "crossed") => {
    const ev = evalCandidate(x, branch, targetsOpt, basePhisOpt, Math.max(R, D * 0.6), minMu);
    if (ev.cost < 1e11) seeds.push({ x, branch, cost: ev.cost });
  };

  // Template noti (manovella-bilanciere compatto, camminata Chebyshev-like, ellittico).
  const templates: [number, number, number, number][] = [
    [0.9, 3.0, 2.4, 3.0],
    [1.0, 2.6, 2.6, 2.8],
    [0.7, 2.5, 2.0, 2.6],
    [1.1, 3.5, 2.8, 3.6],
    [0.6, 2.2, 1.8, 2.4],
  ];
  const centerAng = Math.atan2(cy, cx);
  for (const scaleBase of [R, D]) {
    for (const [ka, kb, kc, kg] of templates) {
      for (const offsetDeg of [0, 60, 120, 180, 240, 300]) {
        const ang = centerAng + (offsetDeg * Math.PI) / 180;
        const g = kg * scaleBase;
        const gx = g * Math.cos(ang);
        const gy = g * Math.sin(ang);
        for (const phase of [0, 90, 180, 270]) {
          for (const branch of ["open", "crossed"] as const) {
            trySeed([ka * scaleBase, kb * scaleBase, kc * scaleBase, gx, gy, phase], branch);
          }
        }
      }
    }
  }
  // Seed quasi-casuali deterministici.
  for (let i = 0; i < 80; i++) {
    const s = i % 2 === 0 ? R : D;
    const a = (0.35 + rng() * 1.15) * s;
    const g = (1.6 + rng() * 3.4) * s;
    const b = (1.5 + rng() * 3.2) * s;
    const c = (1.4 + rng() * 3.0) * s;
    const ang = rng() * Math.PI * 2;
    const phase = rng() * 360;
    const branch: "open" | "crossed" = i % 2 === 0 ? "open" : "crossed";
    trySeed([a, b, c, g * Math.cos(ang), g * Math.sin(ang), phase], branch);
  }

  seeds.sort((p, q) => p.cost - q.cost);
  const topSeeds = seeds.slice(0, 8);
  if (topSeeds.length === 0) return [];

  // Raffinamento Nelder-Mead sui migliori 8 seed.
  const evalScale = Math.max(R, D * 0.6);
  const refined: { x: number[]; branch: "open" | "crossed"; ev: EvalResult }[] = [];
  for (const s of topSeeds) {
    const step = [
      evalScale * 0.25,
      evalScale * 0.4,
      evalScale * 0.4,
      evalScale * 0.5,
      evalScale * 0.5,
      25,
    ];
    const opt = nelderMead(
      s.x,
      step,
      (v) => evalCandidate(v, s.branch, targetsOpt, basePhisOpt, evalScale, minMu).cost,
      260,
    );
    const ev = evalCandidate(opt.point, s.branch, targetsOpt, basePhisOpt, evalScale, minMu);
    if (ev.cost < 1e11) {
      refined.push({ x: opt.point, branch: s.branch, ev });
    }
  }
  refined.sort((p, q) => p.ev.cost - q.ev.cost);

  // Scegliamo il migliore assoluto + eventuale migliore sull'altro ramo (se diverso).
  const picked: typeof refined = [];
  for (const r of refined) {
    if (picked.length === 0) {
      picked.push(r);
    } else if (picked.length === 1 && r.branch !== picked[0]?.branch) {
      picked.push(r);
      break;
    }
  }

  // Validazione finale ad alta risoluzione (72 campioni) per preview e metriche esatte.
  const nPreview = 72;
  const thetas = Array.from({ length: nPreview + 1 }, (_, i) => (periodDeg * i) / nPreview);
  const desired = thetas.map((th) => keyValue(keys, th) as V2);

  return picked.map((p, idx) => {
    const [a, b, c, gx, gy, phase] = p.x as [number, number, number, number, number, number];
    const mech: FourBarMech = {
      id: idx === 0 ? "synth_path_4bar" : "synth_path_4bar_alt",
      kind: "four_bar",
      enabled: true,
      placement: ctx.placement,
      shaft_id: targetShaftId,
      axial_position: ctx.axialPosition,
      u_axis: ctx.uAxis,
      layer: 0,
      crank: round3(a),
      coupler: round3(b),
      rocker: round3(c),
      ground_pivot: [round3(gx), round3(gy)],
      assembly_branch: p.branch,
      coupler_point: { along: round3(p.ev.along), normal: round3(p.ev.normal) },
      phase_offset_deg: round3(mod360(phase)),
    };

    const obtained: V2[] = [];
    let valid = true;
    let maxDev = 0;
    let sumSq = 0;
    for (let i = 0; i <= nPreview; i++) {
      const th = thetas[i] as number;
      const phi = effectiveRatio * th + (mech.phase_offset_deg ?? 0);
      const pose = solveFourBar(mech, phi);
      const pt = pose.members.coupler_point?.value;
      if (!pose.closed || !Array.isArray(pt)) {
        valid = false;
        obtained.push([0, 0]);
        continue;
      }
      const ptV2: V2 = [pt[0], pt[1]];
      obtained.push(ptV2);
      const want = desired[i] as V2;
      const err = Math.hypot(ptV2[0] - want[0], ptV2[1] - want[1]);
      if (err > maxDev) maxDev = err;
      sumSq += err * err;
    }

    const diagnostics: Diagnostic[] = [];
    if (
      p.ev.muMin < ctx.transmissionAngleMinDeg ||
      p.ev.muMax > 180 - ctx.transmissionAngleMinDeg
    ) {
      diagnostics.push({
        code: "four_bar_transmission_angle",
        severity: "warning",
        path: "mechanisms",
        message: `Angolo di trasmissione ${round3(p.ev.muMin)}°–${round3(p.ev.muMax)}° fuori dall'intervallo consigliato (${ctx.transmissionAngleMinDeg}°–${180 - ctx.transmissionAngleMinDeg}°).`,
      });
    }

    return {
      id: idx === 0 ? "four_bar_path" : "four_bar_path_alt",
      family: "mechanism",
      kind: "four_bar",
      label:
        idx === 0
          ? "Quadrilatero per traiettoria (4-bar)"
          : `Quadrilatero alternativo (ramo ${p.branch})`,
      summary: `Manovella ${mech.crank} · biella ${mech.coupler} · bilanciere ${mech.rocker} · punto biella (${mech.coupler_point?.along}, ${mech.coupler_point?.normal}) mm · μ min ${round3(p.ev.muMin)}°`,
      simplicityRank: 1 + idx,
      mechanism: mech,
      suggestedReduction,
      outputMember: "coupler_point",
      metrics: {
        unit: "mm",
        maxDeviation: round3(maxDev),
        rmsDeviation: round3(Math.sqrt(sumSq / (nPreview + 1))),
        amplitudeDesired: null,
        amplitudeObtained: null,
        transmissionAngleMinDeg: round3(p.ev.muMin),
        transmissionAngleMaxDeg: round3(p.ev.muMax),
      },
      valid,
      diagnostics,
      preview: { unit: "mm", thetas, desired, obtained },
    };
  });
}
