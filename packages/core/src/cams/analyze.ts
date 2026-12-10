/**
 * Verifiche cinematiche delle camme radiali (docs/spec.md §3.3, docs/schema_json.md §5 regola 4):
 * - chiusura geometrica del cedente (offset entro il cerchio di passo, triangolo oscillante);
 * - angolo di pressione sulle corse spinte dalla camma (soglie avviso / critico);
 * - raggio di curvatura (assenza di sottotaglio per rullo e convessità per cedente piatto).
 */
import type { Diagnostic } from "../diagnostics";
import { thetaForCrankAngle, unwrapDeg } from "../mechanisms/analyze";
import { evaluateCamAt, type RadialCam } from "./profile";

export interface CamDerived {
  /** Angolo di pressione massimo sulle corse spinte dalla camma (gradi, ≥ 0). */
  max_pressure_angle_deg: number;
  /** θ dell'albero principale in cui si raggiunge l'angolo di pressione massimo. */
  max_pressure_angle_theta_deg: number | null;
  /** Minimo raggio di curvatura convesso della curva di passo (o profilo piatto) in mm. */
  min_curvature_radius: number | null;
  /** θ dell'albero principale del minimo raggio di curvatura. */
  min_curvature_theta_deg: number | null;
  /** Escursione `[min, max]` dell'alzata (mm per traslante, gradi per oscillante). */
  lift_range: [number, number];
}

export interface CamAnalyzeOptions {
  pressureAngleWarnDeg: number;
  pressureAngleCriticalDeg: number;
}

export interface CamAnalysisResult {
  closes: boolean;
  derived: CamDerived;
  memberRange: { min: number; max: number; unit: "deg" | "mm" } | null;
  diagnostics: Diagnostic[];
}

const SAMPLE_STEP_DEG = 0.25;
const BOUNDARY_INSET_DEG = 1e-6;
const EPS = 1e-9;

const fmt = (x: number): string => (Math.round(x * 100) / 100).toString().replace(".", ",");

/**
 * Analizza una `radial_cam` su un giro completo del suo albero (`[0, 360)`).
 * `k` è il rapporto con segno dell'albero della camma rispetto all'albero principale.
 */
export function analyzeRadialCam(
  cam: RadialCam,
  k: number,
  path: string,
  options: CamAnalyzeOptions,
): CamAnalysisResult {
  const diagnostics: Diagnostic[] = [];
  if (cam.follower.return === "positive" && cam.follower.contact !== "roller") {
    diagnostics.push({
      code: "cam_positive_requires_roller",
      severity: "error",
      path: `${path}.follower`,
      message: `"${cam.id}": il ritorno positivo (camma a canale) richiede un cedente a rullo ("roller")`,
    });
  }
  const phaseOffset = cam.phase_offset_deg ?? 0;
  const at = (psiDeg: number) => thetaForCrankAngle(k, phaseOffset, psiDeg);
  const kSign = k >= 0 ? 1 : -1;

  let closes = true;
  let offsetErr = false;
  let closingErrPhi: number | null = null;

  let maxPressure = 0;
  let maxPressurePhi: number | null = null;

  let minConvexRho = Number.POSITIVE_INFINITY;
  let minConvexPhi: number | null = null;
  let flatUndercutPhi: number | null = null;
  let flatUndercutRho = Number.POSITIVE_INFINITY;
  let flatOutsideArmPhi: number | null = null;

  let minLift = Number.POSITIVE_INFINITY;
  let maxLift = Number.NEGATIVE_INFINITY;
  let minMember = Number.POSITIVE_INFINITY;
  let maxMember = Number.NEGATIVE_INFINITY;
  let prevAngle: number | undefined;
  const isOscillating = cam.follower.motion === "oscillating";

  for (const ph of cam.phases) {
    const span = ph.to_deg - ph.from_deg;
    const steps = Math.max(2, Math.ceil(span / SAMPLE_STEP_DEG));
    const isSnap = ph.law === "snap";

    for (let j = 0; j <= steps; j++) {
      let psi = ph.from_deg + (span * j) / steps;
      // Arretra di un epsilon agli estremi per valutare la derivata dentro la fase corrente.
      if (j === 0 && span > 2 * BOUNDARY_INSET_DEG) psi += BOUNDARY_INSET_DEG;
      else if (j === steps && span > 2 * BOUNDARY_INSET_DEG) psi -= BOUNDARY_INSET_DEG;

      const s = evaluateCamAt(cam, psi);

      if (s.invalidReason === "offset_exceeds_base") {
        closes = false;
        offsetErr = true;
        break;
      }
      if (s.invalidReason === "follower_not_closing") {
        closes = false;
        if (closingErrPhi === null) closingErrPhi = psi;
        continue;
      }

      minLift = Math.min(minLift, s.law.lift);
      maxLift = Math.max(maxLift, s.law.lift);

      const mVal =
        isOscillating && prevAngle !== undefined
          ? unwrapDeg(prevAngle, s.memberValue)
          : s.memberValue;
      prevAngle = mVal;
      minMember = Math.min(minMember, mVal);
      maxMember = Math.max(maxMember, mVal);

      if (isSnap) continue;

      // Corsa spinta dalla camma: salita nel tempo (v·sign(k) > 0), oppure entrambe con ritorno positive.
      const driving =
        cam.follower.return === "positive"
          ? Math.abs(s.law.velocity) > EPS
          : s.law.velocity * kSign > EPS;

      if (driving) {
        const absAlpha = Math.abs(s.pressureAngleDeg);
        if (absAlpha > maxPressure + 1e-12) {
          maxPressure = absAlpha;
          maxPressurePhi = psi;
        }
      }

      if (cam.follower.contact === "flat") {
        if (!s.valid || s.curvatureRadius <= EPS) {
          if (s.curvatureRadius < flatUndercutRho) {
            flatUndercutRho = s.curvatureRadius;
            flatUndercutPhi = psi;
          }
        } else if (s.curvatureRadius < minConvexRho) {
          minConvexRho = s.curvatureRadius;
          minConvexPhi = psi;
        }
        if (
          cam.follower.motion === "oscillating" &&
          s.flatArmContactDist !== undefined &&
          (s.flatArmContactDist < -EPS || s.flatArmContactDist > cam.follower.arm_length + EPS) &&
          flatOutsideArmPhi === null
        ) {
          flatOutsideArmPhi = psi;
        }
      } else if (Number.isFinite(s.curvatureRadius) && s.curvatureRadius > 0) {
        if (s.curvatureRadius < minConvexRho) {
          minConvexRho = s.curvatureRadius;
          minConvexPhi = psi;
        }
      }
    }
    if (offsetErr) break;
  }

  if (offsetErr) {
    diagnostics.push({
      code: "cam_offset_exceeds_base",
      severity: "error",
      path: `${path}.follower.offset`,
      message: `"${cam.id}": disassamento |offset| ≥ raggio del cerchio di passo: la guida non interseca la camma`,
    });
  } else if (closingErrPhi !== null) {
    diagnostics.push({
      code: "cam_follower_not_closing",
      severity: "error",
      path: `${path}.follower`,
      message: `"${cam.id}": il cedente oscillante non si chiude geometricamente sulla camma`,
      theta_deg: at(closingErrPhi),
    });
  } else {
    // Angolo di pressione sulle corse spinte
    if (maxPressurePhi !== null) {
      if (maxPressure > options.pressureAngleCriticalDeg + EPS) {
        diagnostics.push({
          code: "cam_pressure_angle_critical",
          severity: "error",
          path,
          message: `"${cam.id}": angolo di pressione massimo ${fmt(maxPressure)}° > soglia critica ${fmt(options.pressureAngleCriticalDeg)}°`,
          theta_deg: at(maxPressurePhi),
        });
      } else if (maxPressure > options.pressureAngleWarnDeg + EPS) {
        diagnostics.push({
          code: "cam_pressure_angle_high",
          severity: "warning",
          path,
          message: `"${cam.id}": angolo di pressione massimo ${fmt(maxPressure)}° > soglia di avviso ${fmt(options.pressureAngleWarnDeg)}°`,
          theta_deg: at(maxPressurePhi),
        });
      }
    }

    // Raggio di curvatura / sottotaglio
    if (cam.follower.contact === "roller") {
      const rr = cam.follower.roller_radius ?? 0;
      if (minConvexPhi !== null && minConvexRho <= rr + EPS) {
        diagnostics.push({
          code: "cam_curvature_undercut",
          severity: "error",
          path,
          message: `"${cam.id}": raggio di curvatura minimo ${fmt(minConvexRho)} mm ≤ raggio del rullo (${fmt(rr)} mm): sottotaglio del profilo`,
          theta_deg: at(minConvexPhi),
        });
      }
    } else if (cam.follower.contact === "flat") {
      if (flatUndercutPhi !== null) {
        diagnostics.push({
          code: "cam_curvature_undercut",
          severity: "error",
          path,
          message: `"${cam.id}": profilo non convesso o cuspide (ρ = ${fmt(flatUndercutRho)} mm), incompatibile con cedente piatto`,
          theta_deg: at(flatUndercutPhi),
        });
      }
      if (flatOutsideArmPhi !== null) {
        diagnostics.push({
          code: "cam_flat_contact_outside_arm",
          severity: "warning",
          path: `${path}.follower.arm_length`,
          message: `"${cam.id}": il punto di contatto esce dalla lunghezza del braccio del cedente piatto`,
          theta_deg: at(flatOutsideArmPhi),
        });
      }
    }
  }

  const hasMinRho = Number.isFinite(minConvexRho) && minConvexPhi !== null;
  const derived: CamDerived = {
    max_pressure_angle_deg: maxPressure,
    max_pressure_angle_theta_deg: maxPressurePhi !== null ? at(maxPressurePhi) : null,
    min_curvature_radius: hasMinRho ? minConvexRho : null,
    min_curvature_theta_deg: hasMinRho && minConvexPhi !== null ? at(minConvexPhi) : null,
    lift_range: Number.isFinite(minLift) ? [minLift, maxLift] : [0, 0],
  };

  const memberRange =
    closes && Number.isFinite(minMember)
      ? { min: minMember, max: maxMember, unit: (isOscillating ? "deg" : "mm") as "deg" | "mm" }
      : null;

  return { closes, derived, memberRange, diagnostics };
}
