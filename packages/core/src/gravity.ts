/**
 * Verifiche analitiche quasi-statiche di gravità e parti non vincolate
 * (D006, docs/spec.md §3.4, docs/schema_json.md §5 regola 5).
 *
 * Il core resta deterministico (niente motore fisico): per ogni `radial_cam`
 * attiva con `follower.return === "gravity"` calcola:
 * - la componente utile di gravità (`g_eff` per traslante, `g_tang` per oscillante);
 * - l'accelerazione richiesta verso il cerchio base lungo il ciclo (escluse le fasi `snap`);
 * - il regime massimo ammesso dell'albero principale (`max_rpm_crank` senza e con `gravity_margin`).
 *
 * Distingue `warning` (accelerazione oltre `(1 − gravity_margin) · g_eff`) da `error`
 * (accelerazione oltre `g_eff`, distacco fisico certo).
 */
import { type Automa, DEFAULT_SETTINGS } from "@da/schema";
import { evaluateCamAt, type RadialCam } from "./cams/profile";
import type { Diagnostic } from "./diagnostics";
import type { KinematicGraph } from "./graph";
import { thetaForCrankAngle } from "./mechanisms/analyze";
import { mechanismPlane } from "./mechanisms/plane";
import { perp2, unit2 } from "./mechanisms/solvers";
import { toNumber } from "./rational";
import { add, dot, scale, unit, type V3 } from "./vec";

export interface GravityCamDerived {
  mechanism_id: string;
  motion: "translating" | "oscillating";
  /** Componente utile di gravità nel punto critico (mm/s²). */
  effective_gravity_mm_s2: number;
  /** Accelerazione massima richiesta verso il cerchio base al regime del drive (mm/s²). */
  required_accel_mm_s2: number;
  /** Limite di distacco dell'albero principale senza margine (rpm), `null` se illimitato. */
  max_rpm_crank: number | null;
  /** Limite consigliato dell'albero principale con `gravity_margin` (rpm), `null` se illimitato. */
  max_rpm_crank_with_margin: number | null;
  /** θ dell'albero principale nel punto critico, `null` se non applicabile. */
  critical_theta_deg: number | null;
}

export interface GravityAnalysis {
  diagnostics: Diagnostic[];
  derived: GravityCamDerived[];
}

export interface GravityOptions {
  /** Margine di sicurezza predefinito sulla gravità (Impostazioni); il progetto prevale. */
  gravityMargin?: number;
}

export const GRAVITY_RULES = [
  "gravità: orientamento del ritorno dei cedenti a gravità e verifica di distacco con rpm massimo",
  "parti non vincolate: giunti running_fit/sliding_fit o collegamento a meccanismo disattivato",
] as const;

const SAMPLE_STEP_DEG = 0.25;
const BOUNDARY_INSET_DEG = 1e-6;
const DEG2RAD = Math.PI / 180;
const EPS = 1e-9;

const fmt = (x: number, digits = 1): string =>
  (Math.round(x * 10 ** digits) / 10 ** digits).toString().replace(".", ",");

export function analyzeGravity(
  doc: Automa,
  graph: KinematicGraph,
  options: GravityOptions = {},
): GravityAnalysis {
  const out: GravityAnalysis = { diagnostics: [], derived: [] };
  const margin =
    doc.simulation_overrides?.gravity_margin ??
    options.gravityMargin ??
    DEFAULT_SETTINGS.simulation.gravity_margin;

  const gDir = unit(doc.world.gravity.direction);
  const gWorld: V3 | null = gDir ? scale(gDir, doc.world.gravity.magnitude_mm_s2) : null;

  if (gWorld) {
    doc.mechanisms.forEach((m, i) => {
      if (!m.enabled || m.kind !== "radial_cam" || m.follower.return !== "gravity") return;
      const shaft = graph.shafts.get(m.shaft_id);
      if (shaft?.mode !== "continuous") return;
      const frame = mechanismPlane(doc, m);
      if (!frame) return;
      const path = `mechanisms[${i}]`;
      const k = toNumber(shaft.ratio);
      const omegaCam = (2 * Math.PI * shaft.rpm) / 60;
      if (m.follower.motion === "translating") {
        checkTranslatingGravity(m, frame.u, frame.v, gWorld, k, omegaCam, margin, path, out);
      } else {
        checkOscillatingGravity(m, frame.u, frame.v, gWorld, k, omegaCam, margin, path, out);
      }
    });
  }

  // Parti non vincolate (schema_json.md §5 regola 5).
  const mechanisms = new Map(doc.mechanisms.map((m) => [m.id, m]));
  doc.parts.forEach((p, i) => {
    const path = `parts[${i}]`;
    if (p.joint_type === "running_fit" || p.joint_type === "sliding_fit") {
      out.diagnostics.push({
        code: "unconstrained_part",
        severity: "warning",
        path: `${path}.joint_type`,
        message: `"${p.id}": giunto ${p.joint_type} senza vincolo completo (grado di libertà residuo)`,
      });
      return;
    }
    if ("mechanism_id" in p.attach) {
      const m = mechanisms.get(p.attach.mechanism_id);
      if (m && !m.enabled) {
        out.diagnostics.push({
          code: "unconstrained_part",
          severity: "warning",
          path: `${path}.attach`,
          message: `"${p.id}": collegata al meccanismo disattivato "${m.id}"`,
        });
      }
    }
  });

  return out;
}

function checkTranslatingGravity(
  cam: RadialCam,
  u3: V3,
  v3: V3,
  gWorld: V3,
  k: number,
  omegaCam: number,
  margin: number,
  path: string,
  out: GravityAnalysis,
): void {
  const f = cam.follower as Extract<RadialCam["follower"], { motion: "translating" }>;
  const d2 = unit2(f.direction);
  const dWorld = add(scale(u3, d2[0]), scale(v3, d2[1]));
  const gEff = -dot(gWorld, dWorld);
  const phaseOffset = cam.phase_offset_deg ?? 0;
  const at = (psiDeg: number) => thetaForCrankAngle(k, phaseOffset, psiDeg);

  if (gEff <= EPS) {
    out.diagnostics.push({
      code: "gravity_return_impossible",
      severity: "error",
      path: `${path}.follower.return`,
      message: `"${cam.id}": ritorno per gravità impossibile (componente utile ${fmt(gEff)} mm/s² ≤ 0)`,
    });
    out.derived.push({
      mechanism_id: cam.id,
      motion: "translating",
      effective_gravity_mm_s2: gEff,
      required_accel_mm_s2: 0,
      max_rpm_crank: 0,
      max_rpm_crank_with_margin: 0,
      critical_theta_deg: null,
    });
    return;
  }

  let maxInwardAccRad = 0;
  let critPhi: number | null = null;

  for (const ph of cam.phases) {
    if (ph.law === "snap") continue;
    const span = ph.to_deg - ph.from_deg;
    const steps = Math.max(2, Math.ceil(span / SAMPLE_STEP_DEG));
    for (let j = 0; j <= steps; j++) {
      let psi = ph.from_deg + (span * j) / steps;
      if (j === 0 && span > 2 * BOUNDARY_INSET_DEG) psi += BOUNDARY_INSET_DEG;
      else if (j === steps && span > 2 * BOUNDARY_INSET_DEG) psi -= BOUNDARY_INSET_DEG;
      const s = evaluateCamAt(cam, psi);
      if (!s.valid) continue;
      // Accelerazione verso il cerchio base (s'' < 0) richiede che la gravità mantenga il contatto.
      const inward = -s.law.acceleration;
      if (inward > maxInwardAccRad + 1e-12) {
        maxInwardAccRad = inward;
        critPhi = psi;
      }
    }
  }

  const requiredAccel = omegaCam * omegaCam * maxInwardAccRad;
  let maxRpm: number | null = null;
  let maxRpmMargin: number | null = null;
  if (maxInwardAccRad > EPS) {
    const omegaMax = Math.sqrt(gEff / maxInwardAccRad);
    maxRpm = (omegaMax * 60) / (2 * Math.PI * Math.abs(k));
    maxRpmMargin = maxRpm * Math.sqrt(Math.max(0, 1 - margin));
  }

  const critTheta = critPhi !== null ? at(critPhi) : null;
  const allowedWithMargin = (1 - margin) * gEff;

  if (requiredAccel > gEff + EPS) {
    out.diagnostics.push({
      code: "gravity_follower_liftoff",
      severity: "error",
      path,
      message: `"${cam.id}": distacco del cedente (richiesti ${fmt(requiredAccel)} mm/s² > g utile ${fmt(gEff)} mm/s²; max ${fmt(maxRpm ?? 0)} rpm manovella, ${fmt(maxRpmMargin ?? 0)} rpm con margine)`,
      ...(critTheta === null ? {} : { theta_deg: critTheta }),
    });
  } else if (requiredAccel > allowedWithMargin + EPS) {
    out.diagnostics.push({
      code: "gravity_follower_liftoff",
      severity: "warning",
      path,
      message: `"${cam.id}": margine di gravità superato (richiesti ${fmt(requiredAccel)} mm/s² > ${fmt(allowedWithMargin)} mm/s²; consigliato ≤ ${fmt(maxRpmMargin ?? 0)} rpm manovella)`,
      ...(critTheta === null ? {} : { theta_deg: critTheta }),
    });
  }

  out.derived.push({
    mechanism_id: cam.id,
    motion: "translating",
    effective_gravity_mm_s2: gEff,
    required_accel_mm_s2: requiredAccel,
    max_rpm_crank: maxRpm,
    max_rpm_crank_with_margin: maxRpmMargin,
    critical_theta_deg: critTheta,
  });
}

function checkOscillatingGravity(
  cam: RadialCam,
  u3: V3,
  v3: V3,
  gWorld: V3,
  k: number,
  omegaCam: number,
  margin: number,
  path: string,
  out: GravityAnalysis,
): void {
  const f = cam.follower as Extract<RadialCam["follower"], { motion: "oscillating" }>;
  const L = f.arm_length;
  const sigma = f.assembly_branch === "open" ? 1 : -1;
  const phaseOffset = cam.phase_offset_deg ?? 0;
  const at = (psiDeg: number) => thetaForCrankAngle(k, phaseOffset, psiDeg);

  let validSamples = 0;
  let anyPositiveGTang = false;
  // Minimo di g_tang su tutti i campioni validi (anche `snap`): se ≤ 0 la gravità apre il braccio.
  let minGTang = Number.POSITIVE_INFINITY;
  let minGTangPhi: number | null = null;
  let maxRatio = 0; // max(L · (−β'') / g_tang)
  let critPhi: number | null = null;
  let critGTang = 0;
  let critInwardLinearRad = 0;

  for (const ph of cam.phases) {
    const span = ph.to_deg - ph.from_deg;
    const steps = Math.max(2, Math.ceil(span / SAMPLE_STEP_DEG));
    const isSnap = ph.law === "snap";
    for (let j = 0; j <= steps; j++) {
      let psi = ph.from_deg + (span * j) / steps;
      if (j === 0 && span > 2 * BOUNDARY_INSET_DEG) psi += BOUNDARY_INSET_DEG;
      else if (j === steps && span > 2 * BOUNDARY_INSET_DEG) psi -= BOUNDARY_INSET_DEG;
      const s = evaluateCamAt(cam, psi);
      if (!s.valid) continue;
      validSamples++;

      // Direzione di apertura del braccio nel piano: aPerp = −σ · J · aDir
      const ja = perp2(s.followerDirWorld);
      const aPerp2 = [-sigma * ja[0], -sigma * ja[1]] as const;
      const aPerpWorld = add(scale(u3, aPerp2[0]), scale(v3, aPerp2[1]));
      const gTang = -dot(gWorld, aPerpWorld);
      if (gTang > EPS) anyPositiveGTang = true;
      if (gTang < minGTang) {
        minGTang = gTang;
        minGTangPhi = psi;
      }

      if (isSnap) continue;
      const inwardLinearRad = L * (-s.law.acceleration * DEG2RAD);
      if (inwardLinearRad > EPS && gTang > EPS) {
        const ratio = inwardLinearRad / gTang;
        if (ratio > maxRatio + 1e-12) {
          maxRatio = ratio;
          critPhi = psi;
          critGTang = gTang;
          critInwardLinearRad = inwardLinearRad;
        }
      }
    }
  }

  // Geometria non chiudibile: l'errore è già segnalato dall'analisi delle camme.
  if (validSamples === 0) return;

  // g_tang ≤ 0 in un punto qualsiasi: la gravità spinge il braccio ad aprirsi, cioè lontano
  // dalla camma (che può solo spingere), e il cedente si stacca anche da fermo.
  if (minGTang <= EPS) {
    const weakTheta = minGTangPhi === null ? null : at(minGTangPhi);
    out.diagnostics.push({
      code: "gravity_return_impossible",
      severity: "error",
      path: `${path}.follower.return`,
      message: anyPositiveGTang
        ? `"${cam.id}": ritorno per gravità impossibile in parte del ciclo (g tangenziale minima ${fmt(minGTang)} mm/s² ≤ 0: la gravità allontana il braccio dalla camma)`
        : `"${cam.id}": ritorno per gravità impossibile sul cedente oscillante (g tangenziale sempre ≤ 0)`,
      ...(weakTheta === null ? {} : { theta_deg: weakTheta }),
    });
    out.derived.push({
      mechanism_id: cam.id,
      motion: "oscillating",
      effective_gravity_mm_s2: minGTang,
      required_accel_mm_s2: omegaCam * omegaCam * critInwardLinearRad,
      max_rpm_crank: 0,
      max_rpm_crank_with_margin: 0,
      critical_theta_deg: weakTheta,
    });
    return;
  }

  const requiredAccel = omegaCam * omegaCam * critInwardLinearRad;
  let maxRpm: number | null = null;
  let maxRpmMargin: number | null = null;
  if (maxRatio > EPS) {
    const omegaMax = 1 / Math.sqrt(maxRatio);
    maxRpm = (omegaMax * 60) / (2 * Math.PI * Math.abs(k));
    maxRpmMargin = maxRpm * Math.sqrt(Math.max(0, 1 - margin));
  }

  const critTheta = critPhi !== null ? at(critPhi) : null;
  if (critGTang > EPS) {
    const allowedWithMargin = (1 - margin) * critGTang;
    if (requiredAccel > critGTang + EPS) {
      out.diagnostics.push({
        code: "gravity_follower_liftoff",
        severity: "error",
        path,
        message: `"${cam.id}": distacco del cedente oscillante (richiesti ${fmt(requiredAccel)} mm/s² > g tangenziale ${fmt(critGTang)} mm/s²; max ${fmt(maxRpm ?? 0)} rpm manovella, ${fmt(maxRpmMargin ?? 0)} rpm con margine)`,
        ...(critTheta === null ? {} : { theta_deg: critTheta }),
      });
    } else if (requiredAccel > allowedWithMargin + EPS) {
      out.diagnostics.push({
        code: "gravity_follower_liftoff",
        severity: "warning",
        path,
        message: `"${cam.id}": margine di gravità superato sul cedente oscillante (richiesti ${fmt(requiredAccel)} mm/s² > ${fmt(allowedWithMargin)} mm/s²; consigliato ≤ ${fmt(maxRpmMargin ?? 0)} rpm manovella)`,
        ...(critTheta === null ? {} : { theta_deg: critTheta }),
      });
    }
  }

  out.derived.push({
    mechanism_id: cam.id,
    motion: "oscillating",
    // Senza punto critico (nessuna accelerazione verso la camma) riporta la g tangenziale minima.
    effective_gravity_mm_s2: critPhi !== null ? critGTang : minGTang,
    required_accel_mm_s2: requiredAccel,
    max_rpm_crank: maxRpm,
    max_rpm_crank_with_margin: maxRpmMargin,
    critical_theta_deg: critTheta,
  });
}
