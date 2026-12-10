/**
 * Entry point della sintesi semplificata "motion-first" (docs/spec.md §3.2, M6):
 * - `synthesizeMotion(spec, ctx)` — genera e ordina i candidati per qualsiasi moto;
 * - `synthesizeFromProjectMotion(doc, motionId)` — sintetizza a partire da un moto del progetto;
 * - `applySynthesisCandidate(doc, candidate, options)` — inserisce il candidato in `Automa` (puro).
 */
import { type Automa, DEFAULT_SETTINGS } from "@da/schema";
import { buildKinematicGraph } from "../graph";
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
      existingShafts.push({ id, ratio: toNumber(s.ratio) });
    }
  }

  const shaftId =
    ctx.shaftId ?? doc?.timeline.master_shaft_id ?? doc?.shafts[0]?.id ?? "shaft_main";
  const shaftObj = doc?.shafts.find((s) => s.id === shaftId);
  const graphShaft = graph?.shafts.get(shaftId);
  const shaftRatio = ctx.shaftRatio ?? (graphShaft ? toNumber(graphShaft.ratio) : 1);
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

  candidates.sort((a, b) => {
    if (a.valid !== b.valid) return a.valid ? -1 : 1;
    if (a.simplicityRank !== b.simplicityRank) return a.simplicityRank - b.simplicityRank;
    return a.metrics.maxDeviation - b.metrics.maxDeviation;
  });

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
        next.transmissions.push({
          id: txId,
          kind: "spur_pair",
          driver_shaft_id: driverId,
          driven_shaft_id: newShaft.id,
          axial_position: mech.axial_position,
          design_mode: "from_teeth",
          module: red.module,
          teeth_driver: red.teethDriver,
          teeth_driven: red.teethDriven,
          profile_shift_driver: red.profileShiftDriver,
          profile_shift_driven: red.profileShiftDriven,
          pressure_angle_deg: 20,
          face_width: Math.max(4, round3(red.module * 4)),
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
  if (motionTarget) {
    if (options.existingMotionId) {
      const existing = next.motions.find((m) => m.id === options.existingMotionId);
      if (existing) {
        existing.target = motionTarget;
        motionId = existing.id;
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
  };
}
