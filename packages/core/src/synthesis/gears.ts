/**
 * Sintesi per moti di rotazione (`rotate`) e riduzioni di periodo tramite
 * manovella diretta (`crank_direct`) e coppie di ingranaggi cilindrici (`spur_pair`).
 */
import type { Mechanism } from "@da/schema";
import {
  MIN_CONTACT_RATIO,
  MIN_TIP_THICKNESS_MODULE,
  minProfileShift,
  proposeSpurPairs,
  type SpurPairGeometry,
  spurPairGeometry,
} from "../gears/spur";
import type {
  ResolvedSynthesisContext,
  SpurPairTransmission,
  SuggestedReduction,
  SynthesisCandidate,
} from "./types";

const DEFAULT_PRESSURE_ANGLE = 20;
const MIN_ROOT_WALL_MM = 1.5;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export interface GearSearchCandidate {
  module: number;
  teethDriver: number;
  teethDriven: number;
  profileShiftDriver: number;
  profileShiftDriven: number;
  ratio: number;
  ratioError: number;
  geometry: SpurPairGeometry;
}

/**
 * Cerca coppie cilindriche `spur_pair` per un rapporto `targetRatio = z1/z2`
 * senza interasse imposto, scegliendo combinazioni stampabili senza sottotaglio,
 * con ricoprimento ≥ 1,2, teste non sottili e parete piede–albero ≥ 1,5 mm.
 */
export function findSpurPairsForRatio(
  targetRatio: number,
  options: {
    modules?: readonly number[];
    pressureAngleDeg?: number;
    shaftDiameter?: number;
    minTeeth?: number;
    maxTeeth?: number;
    ratioTolerance?: number;
    limit?: number;
  } = {},
): GearSearchCandidate[] {
  const {
    modules = [1.0, 1.25, 1.5, 2.0],
    pressureAngleDeg = DEFAULT_PRESSURE_ANGLE,
    shaftDiameter = 6,
    minTeeth = 12,
    maxTeeth = 72,
    ratioTolerance = 0.02,
    limit = 6,
  } = options;
  if (!(targetRatio > 0) || !Number.isFinite(targetRatio)) return [];

  const minRoot = shaftDiameter / 2 + MIN_ROOT_WALL_MM;
  const found: GearSearchCandidate[] = [];
  const seen = new Set<string>();

  for (const m of modules) {
    for (let z1 = minTeeth; z1 <= maxTeeth; z1++) {
      const exactZ2 = z1 / targetRatio;
      const z2Low = Math.max(minTeeth, Math.floor(exactZ2));
      const z2High = Math.min(maxTeeth, Math.ceil(exactZ2));
      for (let z2 = z2Low; z2 <= z2High; z2++) {
        const ratio = z1 / z2;
        const ratioError = Math.abs(ratio - targetRatio) / targetRatio;
        if (ratioError > ratioTolerance) continue;
        const key = `${m}:${z1}:${z2}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const x1 = Math.max(0, round3(minProfileShift(z1, pressureAngleDeg)));
        const x2 = Math.max(0, round3(minProfileShift(z2, pressureAngleDeg)));
        let geometry: SpurPairGeometry;
        try {
          geometry = spurPairGeometry({
            module: m,
            pressureAngleDeg,
            teeth: [z1, z2],
            profileShift: [x1, x2],
          });
        } catch (e) {
          if (e instanceof RangeError) continue;
          throw e;
        }
        if (geometry.contactRatio < MIN_CONTACT_RATIO) continue;
        if (
          geometry.gears.some(
            (g) =>
              g.undercut || g.tipThickness < MIN_TIP_THICKNESS_MODULE * m || g.rootRadius < minRoot,
          )
        ) {
          continue;
        }
        found.push({
          module: m,
          teethDriver: z1,
          teethDriven: z2,
          profileShiftDriver: x1,
          profileShiftDriven: x2,
          ratio,
          ratioError,
          geometry,
        });
      }
    }
  }

  found.sort(
    (a, b) =>
      a.ratioError - b.ratioError ||
      Math.abs(a.profileShiftDriver) +
        Math.abs(a.profileShiftDriven) -
        (Math.abs(b.profileShiftDriver) + Math.abs(b.profileShiftDriven)) ||
      a.geometry.centerDistance - b.geometry.centerDistance ||
      a.teethDriver + a.teethDriven - (b.teethDriver + b.teethDriven),
  );
  return found.slice(0, limit);
}

/** Propone una riduzione `spur_pair` (o un albero già esistente) per un rapporto `targetRatio`. */
export function buildSuggestedReduction(
  targetRatio: number,
  ctx: ResolvedSynthesisContext,
  existingShaftId?: string,
): SuggestedReduction | undefined {
  const best = findSpurPairsForRatio(targetRatio, {
    modules: ctx.preferredModules,
    shaftDiameter: ctx.shaftDiameter,
    limit: 1,
  })[0];
  if (!best) return undefined;
  return {
    ratio: best.ratio,
    module: best.module,
    teethDriver: best.teethDriver,
    teethDriven: best.teethDriven,
    profileShiftDriver: best.profileShiftDriver,
    profileShiftDriven: best.profileShiftDriven,
    centerDistanceMm: round3(best.geometry.centerDistance),
    contactRatio: round3(best.geometry.contactRatio),
    existingShaftId,
  };
}

/** Sintetizza candidati per un moto `rotate` con `ratio` desiderato rispetto all'albero principale. */
export function synthesizeRotation(
  desiredRatio: number,
  ctx: ResolvedSynthesisContext,
): SynthesisCandidate[] {
  const candidates: SynthesisCandidate[] = [];
  const absDesired = Math.abs(desiredRatio);
  if (!(absDesired > 0) || !Number.isFinite(absDesired)) return candidates;

  const currentAbsRatio = Math.abs(ctx.shaftRatio);
  const relativeRatio = absDesired / currentAbsRatio;
  const period = ctx.machinePeriodDeg;
  const samples = 72;
  const thetas = Array.from({ length: samples + 1 }, (_, i) => (period * i) / samples);

  // 1. Manovella diretta se il rapporto coincide con quello dell'albero corrente.
  if (Math.abs(relativeRatio - 1) <= 0.02) {
    const crankMech: Extract<Mechanism, { kind: "crank_direct" }> = {
      id: "synth_crank",
      kind: "crank_direct",
      enabled: true,
      placement: ctx.placement,
      shaft_id: ctx.shaftId,
      axial_position: ctx.axialPosition,
      u_axis: ctx.uAxis,
      layer: 0,
      radius: Math.max(10, round3(ctx.shaftDiameter * 2)),
    };
    const desired = thetas.map((t) => absDesired * t);
    const obtained = thetas.map((t) => currentAbsRatio * t);
    const maxDev = Math.abs(absDesired - currentAbsRatio) * period;
    candidates.push({
      id: "crank_direct",
      family: "mechanism",
      kind: "crank_direct",
      label: "Manovella diretta",
      summary: `Collegamento diretto sull'albero ${ctx.shaftId} (rapporto ${round3(currentAbsRatio)}:1, raggio ${crankMech.radius} mm)`,
      simplicityRank: 1,
      mechanism: crankMech,
      outputMember: "crank",
      metrics: {
        unit: "deg",
        maxDeviation: round3(maxDev),
        rmsDeviation: round3(maxDev / Math.sqrt(3)),
        amplitudeDesired: null,
        amplitudeObtained: null,
        gearRatio: currentAbsRatio,
      },
      valid: true,
      diagnostics: [],
      preview: { unit: "deg", thetas, desired, obtained },
    });
  }

  // 2. Coppie di ingranaggi cilindrici `spur_pair`.
  const gearProposals: GearSearchCandidate[] = ctx.centerDistance
    ? proposeSpurPairs({
        centerDistance: ctx.centerDistance,
        ratio: relativeRatio,
        modules: ctx.preferredModules,
        pressureAngleDeg: DEFAULT_PRESSURE_ANGLE,
        limit: 4,
      }).map((p) => ({
        module: p.module,
        teethDriver: p.teeth[0],
        teethDriven: p.teeth[1],
        profileShiftDriver: round3(p.profileShift[0]),
        profileShiftDriven: round3(p.profileShift[1]),
        ratio: p.ratio,
        ratioError: p.ratioError,
        geometry: p.geometry,
      }))
    : findSpurPairsForRatio(relativeRatio, {
        modules: ctx.preferredModules,
        shaftDiameter: ctx.shaftDiameter,
        limit: 4,
      });

  gearProposals.forEach((p, idx) => {
    const achievedRatio = currentAbsRatio * p.ratio;
    const maxDev = Math.abs(achievedRatio - absDesired) * period;
    const tx: SpurPairTransmission = {
      id: `synth_gear_${p.teethDriver}_${p.teethDriven}`,
      kind: "spur_pair",
      driver_shaft_id: ctx.shaftId,
      driven_shaft_id: ctx.drivenShaftId ?? `${ctx.shaftId}_out`,
      axial_position: ctx.axialPosition,
      design_mode: ctx.centerDistance ? "from_center_distance" : "from_teeth",
      module: p.module,
      teeth_driver: p.teethDriver,
      teeth_driven: p.teethDriven,
      profile_shift_driver: p.profileShiftDriver,
      profile_shift_driven: p.profileShiftDriven,
      pressure_angle_deg: DEFAULT_PRESSURE_ANGLE,
      face_width: Math.max(4, round3(p.module * 4)),
    };
    const desired = thetas.map((t) => absDesired * t);
    const obtained = thetas.map((t) => achievedRatio * t);
    candidates.push({
      id: `spur_pair_${p.teethDriver}_${p.teethDriven}_m${p.module}_${idx}`,
      family: "transmission",
      kind: "spur_pair",
      label: `Ingranaggi cilindrici ${p.teethDriver}:${p.teethDriven} (m=${p.module})`,
      summary: `Rapporto ${round3(p.ratio)} (scarto ${round3(p.ratioError * 100)}%), interasse ${round3(p.geometry.centerDistance)} mm, ε = ${round3(p.geometry.contactRatio)}`,
      simplicityRank: 2 + idx * 0.1,
      transmission: tx,
      outputMember: "crank",
      metrics: {
        unit: "deg",
        maxDeviation: round3(maxDev),
        rmsDeviation: round3(maxDev / Math.sqrt(3)),
        amplitudeDesired: null,
        amplitudeObtained: null,
        contactRatio: round3(p.geometry.contactRatio),
        centerDistanceMm: round3(p.geometry.centerDistance),
        gearRatio: round3(achievedRatio),
      },
      valid: true,
      diagnostics: [],
      preview: { unit: "deg", thetas, desired, obtained },
    });
  });

  return candidates;
}
