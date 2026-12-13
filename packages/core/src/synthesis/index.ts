/**
 * Entry point della sintesi semplificata "motion-first" (docs/spec.md §3.2, M6):
 * - `synthesizeMotion(spec, ctx)` — genera e ordina i candidati per qualsiasi moto;
 * - `synthesizeFromProjectMotion(doc, motionId)` — sintetizza a partire da un moto del progetto;
 * - `applySynthesisCandidate(doc, candidate, options)` — inserisce il candidato in `Automa` (puro).
 */
import { type Automa, DEFAULT_SETTINGS, validateAutoma } from "@da/schema";
import { buildKinematicGraph } from "../graph";
import { DEFAULT_LAYER_STEP_MM } from "../pose3d";
import { toNumber } from "../rational";
import { dot, unit } from "../vec";
import { synthesizeRadialCam } from "./cam";
import { synthesizeRotation } from "./gears";
import { synthesizeOscillationLinkages, synthesizeTranslationLinkages } from "./linkages";
import { synthesizePathFourBar } from "./pathFourBar";
import type {
  ApplySynthesisOptions,
  ApplySynthesisResult,
  MotionItem,
  MotionSpec,
  ResolvedSynthesisContext,
  ShaftItem,
  SynthesisCandidate,
  SynthesisContext,
  SynthesisResult,
  Vec3,
} from "./types";

export * from "./cam";
export * from "./gears";
export * from "./linkages";
export * from "./pathFourBar";
export * from "./types";

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
/** Gioco assiale aggiuntivo tra ruota di riduzione e meccanismo sintetizzato (mm). */
const REDUCTION_GEAR_GAP_MM = 5;

/** Restituisce un versore perpendicolare ad `axis` (preferendo `+Y` o `+X`). */
function orthogonalUAxis(axis: Vec3): Vec3 {
  const w = unit(axis) ?? [1, 0, 0];
  const pref: Vec3 = Math.abs(dot(w, [0, 1, 0])) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const proj: Vec3 = [
    pref[0] - dot(pref, w) * w[0],
    pref[1] - dot(pref, w) * w[1],
    pref[2] - dot(pref, w) * w[2],
  ];
  const u = unit(proj) ?? [0, 1, 0];
  return [round3(u[0]), round3(u[1]), round3(u[2])];
}

/** Genera un ID univoco `snake_case` dentro un insieme di ID già occupati. */
function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const clean = base.replace(/[^a-z0-9_]/g, "_").replace(/^_+/, "") || "item";
  if (!taken.has(clean)) return clean;
  const stem = clean.replace(/_\d+$/, "");
  for (let n = 2; ; n++) {
    const id = `${stem}_${n}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * Quota assiale della coppia di riduzione: la ruota condotta sta sullo stesso albero del
 * meccanismo, quindi va scostata dal suo piano di quanto serve a non toccarne i membri
 * (metà fascia + due livelli D017 + spessore camma), restando entro lo `span` dell'albero.
 */
function reductionGearAxialPosition(
  mech: { axial_position: number; layer?: number },
  shaft: ShaftItem,
  faceWidth: number,
): number {
  const clearance =
    faceWidth / 2 + (2 + Math.abs(mech.layer ?? 0)) * DEFAULT_LAYER_STEP_MM + REDUCTION_GEAR_GAP_MM;
  const [lo, hi] = shaft.span;
  const below = mech.axial_position - clearance;
  const above = mech.axial_position + clearance;
  if (below - faceWidth / 2 >= lo) return round3(below);
  if (above + faceWidth / 2 <= hi) return round3(above);
  return round3(below);
}

/** Rimuove eventuali campi non pertinenti e risolve il contesto completo di sintesi. */
function resolveContext(
  spec: MotionSpec,
  ctx: SynthesisContext = {},
): { resolved: ResolvedSynthesisContext; existingShafts: { id: string; ratio: number }[] } {
  const doc = ctx.doc;
  const graph = doc ? buildKinematicGraph(doc) : null;
  const existingShafts: { id: string; ratio: number }[] = [];
  if (graph) {
    for (const [id, s] of graph.shafts) {
      if (s.mode === "continuous") existingShafts.push({ id, ratio: toNumber(s.ratio) });
    }
  }

  const shaftId =
    ctx.shaftId ?? doc?.timeline.master_shaft_id ?? doc?.shafts[0]?.id ?? "shaft_main";
  const shaftObj = doc?.shafts.find((s) => s.id === shaftId);
  const graphShaft = graph?.shafts.get(shaftId);
  const shaftRatio =
    ctx.shaftRatio ?? (graphShaft?.mode === "continuous" ? toNumber(graphShaft.ratio) : 1);
  const shaftDiameter = ctx.shaftDiameter ?? shaftObj?.diameter ?? 8;
  const shaftAxis: Vec3 = shaftObj ? (shaftObj.axis as Vec3) : [1, 0, 0];
  const uAxis = ctx.uAxis ?? orthogonalUAxis(shaftAxis);

  const machinePeriodDeg = ctx.machinePeriodDeg ?? graph?.machinePeriodDeg ?? 360;
  let motionPeriodDeg = machinePeriodDeg;
  if (spec.params?.period_deg) {
    motionPeriodDeg = spec.params.period_deg;
  } else if (spec.keys && spec.keys.length >= 2) {
    const lastTheta = spec.keys[spec.keys.length - 1]?.theta_deg ?? 0;
    if (lastTheta > 1e-6) motionPeriodDeg = lastTheta;
  }

  const sim = doc?.simulation_overrides;
  const defaults = DEFAULT_SETTINGS.simulation;

  return {
    resolved: {
      doc,
      shaftId,
      shaftRatio,
      shaftDiameter,
      shaftAxis,
      uAxis,
      axialPosition: ctx.axialPosition ?? 0,
      placement: ctx.placement ?? (spec.kind === "path" ? "external" : "internal"),
      machinePeriodDeg,
      motionPeriodDeg,
      centerDistance: ctx.centerDistance,
      drivenShaftId: ctx.drivenShaftId,
      gravity: ctx.gravity ??
        doc?.world.gravity ?? { direction: [0, 0, -1], magnitude_mm_s2: 9810 },
      camContact: ctx.camContact ?? "roller",
      camReturn: ctx.camReturn ?? "gravity",
      preferredModules: ctx.preferredModules ?? [1.0, 1.25, 1.5, 2.0],
      transmissionAngleMinDeg:
        ctx.thresholds?.transmissionAngleMinDeg ??
        sim?.transmission_angle_min_deg ??
        defaults.transmission_angle_min_deg,
      pressureAngleWarnDeg:
        ctx.thresholds?.pressureAngleWarnDeg ??
        sim?.pressure_angle_warn_deg ??
        defaults.pressure_angle_warn_deg,
      pressureAngleCriticalDeg:
        ctx.thresholds?.pressureAngleCriticalDeg ??
        sim?.pressure_angle_critical_deg ??
        defaults.pressure_angle_critical_deg,
      gravityMargin:
        ctx.thresholds?.gravityMargin ?? sim?.gravity_margin ?? defaults.gravity_margin,
    },
    existingShafts,
  };
}

/** Soglia minima assoluta di scarto (mm o gradi) sotto cui un candidato è sempre accettabile. */
export const SYNTHESIS_DEVIATION_FLOOR = 0.5;
/** Frazione dell'escursione desiderata ammessa come scarto massimo (`translate`/`oscillate`). */
export const SYNTHESIS_DEVIATION_FRACTION = 0.1;

/**
 * Soglia di scarto massimo con cui un candidato è considerato "equivalente" al moto:
 * - `translate`/`oscillate`: 10% dell'escursione (minimo 0,5 mm o 0,5°);
 * - `rotate`: 2% dell'angolo percorso sul periodo (tolleranza del rapporto degli ingranaggi);
 * - `path`: metà del raggio quadratico medio della traiettoria (risultato approssimato).
 */
export function synthesisDeviationTolerance(
  spec: MotionSpec,
  candidates: readonly SynthesisCandidate[],
): number {
  if (spec.kind === "rotate") {
    const ratio = Math.abs(spec.params?.ratio ?? 1);
    const period = candidates[0]?.preview?.thetas.at(-1) ?? 360;
    return Math.max(SYNTHESIS_DEVIATION_FLOOR, 0.02 * ratio * period);
  }
  if (spec.kind === "path") {
    const pts = (spec.keys ?? [])
      .map((k) => k.value)
      .filter((v): v is [number, number] => Array.isArray(v));
    if (pts.length === 0) return SYNTHESIS_DEVIATION_FLOOR;
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const r = Math.sqrt(
      pts.reduce((s, p) => s + (p[0] - cx) ** 2 + (p[1] - cy) ** 2, 0) / pts.length,
    );
    return Math.max(SYNTHESIS_DEVIATION_FLOOR * 2, 0.5 * r);
  }
  const amplitude = candidates.find((c) => c.metrics.amplitudeDesired !== null)?.metrics
    .amplitudeDesired;
  return Math.max(SYNTHESIS_DEVIATION_FLOOR, SYNTHESIS_DEVIATION_FRACTION * (amplitude ?? 0));
}

/**
 * Inserisce (in copia) il candidato nel documento e applica schema e regole strutturali:
 * ogni problema nuovo rende il candidato non valido, così la UI non propone come valido
 * un meccanismo che, una volta inserito, renderebbe il progetto invalido.
 */
function checkCandidateRules(doc: Automa, candidate: SynthesisCandidate, spec: MotionSpec): void {
  const key = (i: { code: string; path: string; message: string }) =>
    `${i.code}|${i.path}|${i.message}`;
  const before = new Set(validateAutoma(doc).issues.map(key));
  let applied: Automa;
  try {
    applied = applySynthesisCandidate(doc, candidate, spec, { applySuggestedReduction: true }).doc;
  } catch (e) {
    candidate.valid = false;
    candidate.diagnostics.push({
      code: "synthesis_apply_failed",
      severity: "error",
      path: "mechanisms",
      message: `Inserimento del candidato non riuscito: ${e instanceof Error ? e.message : String(e)}`,
    });
    return;
  }
  for (const issue of validateAutoma(applied).issues) {
    if (before.has(key(issue))) continue;
    candidate.valid = false;
    candidate.diagnostics.push({
      code: issue.code,
      severity: "error",
      path: issue.path,
      message: issue.message,
    });
  }
}

/**
 * Propone e dimensiona tutti i candidati adatti a realizzare `spec`, ordinati
 * per validità → semplicità/idoneità (`spec.md` §3.2) → scarto massimo.
 */
export function synthesizeMotion(spec: MotionSpec, ctx: SynthesisContext = {}): SynthesisResult {
  const { resolved, existingShafts } = resolveContext(spec, ctx);
  const candidates: SynthesisCandidate[] = [];
  const notes: string[] = [];

  if (spec.kind === "rotate") {
    const ratio = spec.params?.ratio;
    if (ratio === undefined || !(Math.abs(ratio) > 0)) {
      notes.push("Specifica un rapporto `params.ratio` > 0 per sintetizzare una rotazione.");
    } else {
      candidates.push(...synthesizeRotation(ratio, resolved));
      if (candidates.length === 0) {
        notes.push(
          "Nessuna coppia di ingranaggi trovata entro i limiti di modulo/denti/interasse.",
        );
      }
    }
  } else if (spec.kind === "translate") {
    candidates.push(...synthesizeTranslationLinkages(spec, resolved, existingShafts));
    const cam = synthesizeRadialCam(spec, resolved, existingShafts);
    if (cam) candidates.push(cam);
  } else if (spec.kind === "oscillate") {
    candidates.push(...synthesizeOscillationLinkages(spec, resolved, existingShafts));
    const cam = synthesizeRadialCam(spec, resolved, existingShafts);
    if (cam) candidates.push(cam);
  } else if (spec.kind === "path") {
    candidates.push(...synthesizePathFourBar(spec, resolved, existingShafts));
    if (candidates.length === 0) {
      notes.push("Impossibile sintetizzare un 4-bar valido per la traiettoria indicata.");
    }
  }

  for (const c of candidates) {
    if (c.suggestedReduction && !c.suggestedReduction.existingShaftId) {
      c.diagnostics.push({
        code: "synthesis_new_shaft_placement",
        severity: "warning",
        path: "shafts",
        message: `Serve un albero secondario (riduzione ${c.suggestedReduction.teethDriver}:${c.suggestedReduction.teethDriven}): viene creato a ${c.suggestedReduction.centerDistanceMm} mm dall'albero motore lungo l'asse u, senza verificare volumi e collisioni. Controllane la posizione dopo l'inserimento.`,
      });
    }
  }

  if (resolved.doc) {
    for (const c of candidates) checkCandidateRules(resolved.doc, c, spec);
  }

  const tolerance = synthesisDeviationTolerance(spec, candidates);
  for (const c of candidates) {
    c.withinTolerance = c.metrics.maxDeviation <= tolerance + 1e-9;
    if (!c.withinTolerance) {
      c.diagnostics.push({
        code: "synthesis_deviation_high",
        severity: "warning",
        path: "motions",
        message: `Scarto massimo ${c.metrics.maxDeviation} ${c.metrics.unit} oltre la soglia di sintesi (${round3(tolerance)} ${c.metrics.unit}).`,
      });
    }
  }

  // Validità → entro soglia → semplicità (spec.md §3.2) → scarto. Fuori soglia conta prima lo scarto.
  candidates.sort((a, b) => {
    if (a.valid !== b.valid) return a.valid ? -1 : 1;
    if (a.withinTolerance !== b.withinTolerance) return a.withinTolerance ? -1 : 1;
    if (a.withinTolerance && a.simplicityRank !== b.simplicityRank) {
      return a.simplicityRank - b.simplicityRank;
    }
    if (a.metrics.maxDeviation !== b.metrics.maxDeviation) {
      return a.metrics.maxDeviation - b.metrics.maxDeviation;
    }
    return a.simplicityRank - b.simplicityRank;
  });

  if (spec.kind === "translate" && spec.keys && spec.keys.length >= 2) {
    const values = spec.keys.map((k) => k.value).filter((v): v is number => typeof v === "number");
    const minValue = values.length > 0 ? Math.min(...values) : 0;
    if (Math.abs(minValue) > tolerance) {
      notes.push(
        `Le chiavi partono da ${round3(minValue)} mm invece che da 0: camme e leveraggi producono una corsa a partire dalla posizione di riposo, quindi lo scarto include questo offset costante.`,
      );
    }
  }

  if (candidates[0]?.suggestedReduction) {
    const red = candidates[0].suggestedReduction;
    if (red.existingShaftId) {
      notes.push(
        `Il periodo del moto (${resolved.motionPeriodDeg}°) corrisponde all'albero esistente "${red.existingShaftId}".`,
      );
    } else {
      notes.push(
        `Il periodo del moto (${resolved.motionPeriodDeg}°) richiede una riduzione ${red.teethDriver}:${red.teethDriven} (m=${red.module}, interasse ${red.centerDistanceMm} mm).`,
      );
    }
  }

  return { spec, candidates, notes };
}

/** Sintetizza candidati a partire da un `Motion` già presente in un documento `Automa`. */
export function synthesizeFromProjectMotion(doc: Automa, motionId: string): SynthesisResult {
  const mo = doc.motions.find((m) => m.id === motionId);
  if (!mo) {
    return {
      spec: { kind: "oscillate" },
      candidates: [],
      notes: [`Moto "${motionId}" non trovato nel progetto.`],
    };
  }
  let shaftId: string | undefined;
  let axialPosition: number | undefined;
  let uAxis: Vec3 | undefined;
  let placement: "internal" | "external" | undefined;
  const target = mo.target;
  if ("mechanism_id" in target) {
    const m = doc.mechanisms.find((x) => x.id === target.mechanism_id);
    if (m) {
      shaftId = m.shaft_id;
      axialPosition = m.axial_position;
      uAxis = m.u_axis as Vec3;
      if (m.placement === "internal" || m.placement === "external") {
        placement = m.placement;
      }
    }
  } else {
    const t = doc.transmissions.find((x) => x.id === target.transmission_id);
    if (t) {
      shaftId = t.driver_shaft_id;
      axialPosition = t.axial_position;
    }
  }
  const spec: MotionSpec = {
    kind: mo.kind,
    ...(mo.keys ? { keys: mo.keys } : {}),
    ...(mo.params ? { params: mo.params } : {}),
  };
  return synthesizeMotion(spec, { doc, shaftId, axialPosition, uAxis, placement });
}

/**
 * Inserisce il candidato scelto nel documento `Automa` in modo puro (pronto per `replaceDoc`
 * con un singolo passo di undo). Se serve una riduzione di periodo senza albero esistente,
 * crea anche il nuovo albero secondario posizionato all'interasse esatto e la `spur_pair`.
 */
export function applySynthesisCandidate(
  doc: Automa,
  candidate: SynthesisCandidate,
  spec: MotionSpec,
  options: ApplySynthesisOptions = {},
): ApplySynthesisResult {
  const next: Automa = structuredClone(doc);
  const shaftIds = new Set(next.shafts.map((s) => s.id));
  const txIds = new Set(next.transmissions.map((t) => t.id));
  const mechIds = new Set(next.mechanisms.map((m) => m.id));
  const motionIds = new Set(next.motions.map((m) => m.id));

  const createSecondaryShaft = (driverId: string, centerDistance: number): ShaftItem => {
    const driver = next.shafts.find((s) => s.id === driverId) ?? next.shafts[0];
    const axis: Vec3 = driver ? (driver.axis as Vec3) : [1, 0, 0];
    const pos: Vec3 = driver ? (driver.position as Vec3) : [0, 0, 20];
    const u = orthogonalUAxis(axis);
    // Posizioniamo l'albero secondario nel piano ortogonale lungo `u`.
    const newPos: Vec3 = [
      round3(pos[0] + u[0] * centerDistance),
      round3(pos[1] + u[1] * centerDistance),
      round3(pos[2] + u[2] * centerDistance),
    ];
    const id = uniqueId(`${driverId}_sec`, shaftIds);
    shaftIds.add(id);
    return {
      id,
      position: newPos,
      axis: [...axis] as Vec3,
      span: driver ? ([...driver.span] as [number, number]) : [-30, 30],
      diameter: Math.min(driver?.diameter ?? 6, 6),
      material: "steel_rod",
      placement: "internal",
    };
  };

  let createdShaftId: string | undefined;
  let createdTxId: string | undefined;
  let createdMechId: string | undefined;
  let motionTarget: MotionItem["target"] | undefined;

  if (candidate.family === "transmission" && candidate.transmission) {
    const tx = structuredClone(candidate.transmission);
    tx.id = uniqueId(options.baseId ?? tx.id, txIds);
    txIds.add(tx.id);
    if (!shaftIds.has(tx.driven_shaft_id)) {
      const cd = candidate.metrics.centerDistanceMm ?? 30;
      const newShaft = createSecondaryShaft(tx.driver_shaft_id, cd);
      next.shafts.push(newShaft);
      tx.driven_shaft_id = newShaft.id;
      createdShaftId = newShaft.id;
    }
    next.transmissions.push(tx);
    createdTxId = tx.id;

    // Aggiungiamo una `crank_direct` sull'albero condotto così il moto `rotate` ha un membro collegabile.
    const drivenShaft = next.shafts.find((s) => s.id === tx.driven_shaft_id);
    const crankId = uniqueId(`${tx.id}_out`, mechIds);
    mechIds.add(crankId);
    next.mechanisms.push({
      id: crankId,
      kind: "crank_direct",
      enabled: true,
      placement: "external",
      shaft_id: tx.driven_shaft_id,
      axial_position: tx.axial_position,
      u_axis: orthogonalUAxis((drivenShaft?.axis as Vec3) ?? [1, 0, 0]),
      layer: 0,
      radius: 12,
    });
    createdMechId = crankId;
    motionTarget = { mechanism_id: crankId, member: "crank" };
  } else if (candidate.mechanism) {
    const mech = structuredClone(candidate.mechanism);
    mech.id = uniqueId(options.baseId ?? mech.id, mechIds);
    mechIds.add(mech.id);

    const red = candidate.suggestedReduction;
    if (red && options.applySuggestedReduction !== false) {
      if (red.existingShaftId && shaftIds.has(red.existingShaftId)) {
        mech.shaft_id = red.existingShaftId;
      } else {
        const driverId = mech.shaft_id;
        const newShaft = createSecondaryShaft(driverId, red.centerDistanceMm);
        next.shafts.push(newShaft);
        createdShaftId = newShaft.id;
        const txId = uniqueId(`gear_${mech.id}`, txIds);
        txIds.add(txId);
        const faceWidth = Math.max(4, round3(red.module * 4));
        next.transmissions.push({
          id: txId,
          kind: "spur_pair",
          driver_shaft_id: driverId,
          driven_shaft_id: newShaft.id,
          axial_position: reductionGearAxialPosition(mech, newShaft, faceWidth),
          design_mode: "from_teeth",
          module: red.module,
          teeth_driver: red.teethDriver,
          teeth_driven: red.teethDriven,
          profile_shift_driver: red.profileShiftDriver,
          profile_shift_driven: red.profileShiftDriven,
          pressure_angle_deg: 20,
          face_width: faceWidth,
        });
        createdTxId = txId;
        mech.shaft_id = newShaft.id;
      }
    }

    next.mechanisms.push(mech);
    createdMechId = mech.id;
    motionTarget = { mechanism_id: mech.id, member: candidate.outputMember };
  }

  let motionId: string | undefined;
  let disabledMechanismId: string | undefined;
  if (motionTarget) {
    if (options.existingMotionId) {
      const existing = next.motions.find((m) => m.id === options.existingMotionId);
      if (existing) {
        const oldTarget = existing.target;
        existing.target = motionTarget;
        motionId = existing.id;
        // Il nuovo meccanismo eredita albero, quota e piano del vecchio bersaglio: se nessun altro
        // moto lo usa, il vecchio meccanismo viene disabilitato (non rimosso) per non sovrapporsi.
        if (options.replaceExistingTarget !== "keep" && "mechanism_id" in oldTarget) {
          const oldId = oldTarget.mechanism_id;
          const stillUsed = next.motions.some(
            (m) =>
              m.id !== existing.id && "mechanism_id" in m.target && m.target.mechanism_id === oldId,
          );
          const old = next.mechanisms.find((m) => m.id === oldId);
          if (old && !stillUsed && old.id !== createdMechId && old.enabled !== false) {
            old.enabled = false;
            disabledMechanismId = old.id;
          }
        }
      }
    }
    if (!motionId) {
      motionId = uniqueId(options.motionId ?? `motion_${candidate.kind}`, motionIds);
      const newMotion: MotionItem = {
        id: motionId,
        target: motionTarget,
        kind: spec.kind,
        ...(spec.keys ? { keys: structuredClone(spec.keys) } : {}),
        ...(spec.params ? { params: structuredClone(spec.params) } : {}),
      };
      next.motions.push(newMotion);
    }
  }

  return {
    doc: next,
    mechanismId: createdMechId,
    transmissionId: createdTxId,
    shaftId: createdShaftId,
    motionId,
    disabledMechanismId,
  };
}
