/**
 * Verifiche dei meccanismi planari (docs/schema_json.md §5, regola 4) e valutazione
 * del progetto a un angolo θ dell'albero principale.
 *
 * L'angolo di manovella di un meccanismo è `φ = k·θ + phase_offset_deg`, con `k` il
 * rapporto con segno del suo albero (`graph.ts`): l'albero gira di `k·θ` attorno al
 * proprio `axis`, cioè da `+u` verso `+v` nel piano.
 */
import { type Automa, DEFAULT_SETTINGS } from "@da/schema";
import { analyzeRadialCam, type CamDerived } from "../cams/analyze";
import { type CamFollowerPose, solveRadialCam } from "../cams/profile";
import type { Diagnostic } from "../diagnostics";
import { rackDisplacementFromAngle } from "../gears/rack";
import {
  type KinematicGraph,
  mechanismInputAngleDeg,
  resolveShaftAngleDeg,
  resolveShaftDeltaAngleDeg,
} from "../graph";
import { toNumber } from "../rational";
import { mechanismPlane, type PlaneFrame, type V2 } from "./plane";
import {
  PLANAR_KINDS,
  type PlanarKind,
  type PlanarMechanism,
  type PlanarPose,
  perp2,
  solvePlanar,
  unit2,
} from "./solvers";
import { solveWave, type WavePose, waveStageAsPlanar, waveStageOutputMember } from "./wave";

type Mechanism = Automa["mechanisms"][number];

export type GrashofClass =
  | "crank_rocker"
  | "double_crank"
  | "double_rocker"
  | "rocker_crank"
  | "non_grashof";

export const GRASHOF_LABELS: Record<GrashofClass, string> = {
  crank_rocker: "manovella-bilanciere",
  double_crank: "doppia manovella",
  double_rocker: "doppio bilanciere",
  rocker_crank: "bilanciere-manovella",
  non_grashof: "non Grashof",
};

export interface FourBarDerived {
  grashof: boolean;
  /** `s + l = p + q`: il quadrilatero può allinearsi e cambiare ramo. */
  change_point: boolean;
  class: GrashofClass;
  /** Angolo di trasmissione minimo e massimo (gradi), se il meccanismo si chiude. */
  transmission_angle_deg: [number, number] | null;
  /** θ in cui si hanno il minimo e il massimo. */
  transmission_angle_theta_deg: [number, number] | null;
}

export interface MemberRange {
  min: number;
  max: number;
  unit: "deg" | "mm";
}

export interface MechanismDerived {
  id: string;
  kind: Mechanism["kind"];
  /** `pending`: tipo risolto nei passi successivi di M2 (onde); `disabled`: `enabled: false`. */
  status: "ok" | "not_closing" | "not_driven" | "disabled" | "pending";
  /** Escursione dei membri a valore scalare su un giro della manovella. */
  members: Record<string, MemberRange>;
  four_bar?: FourBarDerived;
  radial_cam?: CamDerived;
}

export interface MechanismsAnalysis {
  diagnostics: Diagnostic[];
  derived: MechanismDerived[];
}

export interface MechanismOptions {
  /** Soglia predefinita dell'angolo di trasmissione (Impostazioni); il progetto prevale. */
  transmissionAngleMinDeg?: number;
  /** Soglia predefinita di avviso dell'angolo di pressione delle camme (Impostazioni). */
  pressureAngleWarnDeg?: number;
  /** Soglia predefinita critica dell'angolo di pressione delle camme (Impostazioni). */
  pressureAngleCriticalDeg?: number;
}

export const MECHANISM_RULES = [
  "4-bar: chiusura su tutto il giro, angolo di trasmissione, punto di cambio ramo",
  "biella-manovella e glifo oscillante: chiusura e lunghezza della leva",
  "eccentrico: collare che contiene l'albero",
  "camma radiale: chiusura del cedente, angolo di pressione sulle corse spinte, raggio di curvatura",
  "onda multi-fase: verifiche dello stadio e sfasamento dei segmenti",
] as const;

/** Passo di campionamento della manovella per le escursioni dei membri (gradi). */
const RANGE_STEP_DEG = 0.1;
const EPS = 1e-9;

const isPlanar = (m: Mechanism): m is Extract<Mechanism, { kind: PlanarKind }> =>
  (PLANAR_KINDS as readonly string[]).includes(m.kind);

const mod = (x: number, T: number): number => ((x % T) + T) % T;
const angleOf = (p: V2): number => (Math.atan2(p[1], p[0]) * 180) / Math.PI;

/**
 * Angolo di manovella `φ` (gradi) del meccanismo a θ, o `null` se l'albero non è mosso.
 * Per alberi oscillanti e meccanismi con `parent_attach` serve `doc` (vedi
 * `mechanismInputAngleDeg`, semantica assoluta D019).
 */
export function crankAngleDeg(
  graph: KinematicGraph,
  m: Mechanism,
  thetaDeg: number,
  doc?: Automa,
): number | null {
  const shaft = graph.shafts.get(m.shaft_id);
  if (!shaft) return null;
  if (shaft.mode === "continuous" && !m.parent_attach) {
    return toNumber(shaft.ratio) * thetaDeg + (m.phase_offset_deg ?? 0);
  }
  if (!doc) return null;
  return mechanismInputAngleDeg(doc, graph, m, thetaDeg);
}

/** Primo θ in `[0, 360/|k|)` in cui la manovella si trova all'angolo `phiDeg`. */
export function thetaForCrankAngle(k: number, phaseDeg: number, phiDeg: number): number {
  const T = 360 / Math.abs(k);
  const theta = mod((phiDeg - phaseDeg) / k, T);
  return Math.abs(theta - T) < 1e-9 ? 0 : theta;
}

/** Riporta `angle` (gradi) al ramo più vicino a `previous`, per seguire le rotazioni oltre ±180°. */
export function unwrapDeg(previous: number, angle: number): number {
  return angle + 360 * Math.round((previous - angle) / 360);
}

export function grashofClass(crank: number, coupler: number, rocker: number, ground: number) {
  const links = [crank, coupler, rocker, ground];
  const sorted = [...links].sort((a, b) => a - b);
  const [s, p, q, l] = sorted as [number, number, number, number];
  const slack = p + q - (s + l);
  const grashof = slack >= -EPS;
  const changePoint = Math.abs(slack) <= EPS;
  let cls: GrashofClass = "non_grashof";
  if (grashof) {
    if (crank <= s + EPS) cls = "crank_rocker";
    else if (ground <= s + EPS) cls = "double_crank";
    else if (coupler <= s + EPS) cls = "double_rocker";
    else cls = "rocker_crank";
  }
  return { grashof, changePoint, class: cls };
}

export function analyzeMechanisms(
  doc: Automa,
  graph: KinematicGraph,
  options: MechanismOptions = {},
): MechanismsAnalysis {
  const out: MechanismsAnalysis = { diagnostics: [], derived: [] };
  const minMu =
    doc.simulation_overrides?.transmission_angle_min_deg ??
    options.transmissionAngleMinDeg ??
    DEFAULT_SETTINGS.simulation.transmission_angle_min_deg;
  const pressureWarn =
    doc.simulation_overrides?.pressure_angle_warn_deg ??
    options.pressureAngleWarnDeg ??
    DEFAULT_SETTINGS.simulation.pressure_angle_warn_deg;
  const pressureCrit =
    doc.simulation_overrides?.pressure_angle_critical_deg ??
    options.pressureAngleCriticalDeg ??
    DEFAULT_SETTINGS.simulation.pressure_angle_critical_deg;

  doc.mechanisms.forEach((m, i) => {
    const path = `mechanisms[${i}]`;
    const derived: MechanismDerived = { id: m.id, kind: m.kind, status: "ok", members: {} };
    out.derived.push(derived);
    if (!m.enabled) {
      derived.status = "disabled";
      return;
    }
    if (m.kind === "radial_cam") {
      const shaft = graph.shafts.get(m.shaft_id);
      if (!shaft) {
        derived.status = "not_driven";
        return;
      }
      const kCam = shaft.mode === "continuous" ? toNumber(shaft.ratio) : 1;
      const res = analyzeRadialCam(m, kCam, path, {
        pressureAngleWarnDeg: pressureWarn,
        pressureAngleCriticalDeg: pressureCrit,
      });
      out.diagnostics.push(...res.diagnostics);
      derived.radial_cam = res.derived;
      if (!res.closes) {
        derived.status = "not_closing";
        return;
      }
      if (res.memberRange) derived.members = { follower: res.memberRange };
      return;
    }
    if (!isPlanar(m) && m.kind !== "multi_phase_wave") {
      derived.status = "pending";
      return;
    }
    const planar: PlanarMechanism = m.kind === "multi_phase_wave" ? waveStageAsPlanar(m) : m;
    const shaft = graph.shafts.get(m.shaft_id);
    if (!shaft) {
      derived.status = "not_driven"; // già segnalato dal grafo
      return;
    }
    if (shaft.mode === "oscillating") {
      analyzePlanarOnOscillatingShaft(doc, graph, m, planar, path, minMu, derived, out);
      return;
    }
    const k = toNumber(shaft.ratio);
    const phase = m.phase_offset_deg ?? 0;
    const diagPath = m.kind === "multi_phase_wave" ? `${path}.stage` : path;
    const at = (phiDeg: number) => thetaForCrankAngle(k, phase, phiDeg);
    const error = (code: string, message: string, phiDeg: number) =>
      out.diagnostics.push({
        code,
        severity: "error",
        path: diagPath,
        message,
        theta_deg: at(phiDeg),
      });
    const warning = (code: string, message: string, phiDeg?: number) =>
      out.diagnostics.push({
        code,
        severity: "warning",
        path: diagPath,
        message,
        ...(phiDeg === undefined ? {} : { theta_deg: at(phiDeg) }),
      });

    let closes = true;
    switch (planar.kind) {
      case "four_bar": {
        const g = Math.hypot(planar.ground_pivot[0], planar.ground_pivot[1]);
        const gAngle = angleOf(planar.ground_pivot);
        const info = grashofClass(planar.crank, planar.coupler, planar.rocker, g);
        // La manovella fa giri completi: la distanza A–G spazia in [|g − a|, g + a]
        // e deve restare in [|b − c|, b + c].
        const tooFar = g + planar.crank - (planar.coupler + planar.rocker);
        const tooNear = Math.abs(planar.coupler - planar.rocker) - Math.abs(g - planar.crank);
        closes = tooFar <= EPS && tooNear <= EPS;
        const fb: FourBarDerived = {
          grashof: info.grashof,
          change_point: info.changePoint,
          class: info.class,
          transmission_angle_deg: null,
          transmission_angle_theta_deg: null,
        };
        derived.four_bar = fb;
        // Caso limite del punto di cambio: con |G| = manovella e biella = bilanciere
        // i perni A e G coincidono a φ = angolo di G e la posizione è indeterminata.
        if (closes && Math.abs(g - planar.crank) <= EPS) {
          closes = false;
          error(
            "four_bar_singular",
            `"${m.id}": perno a terra alla distanza della manovella con biella = bilanciere: i perni coincidono e la posizione è indeterminata`,
            gAngle,
          );
          break;
        }
        if (!closes) {
          error(
            "four_bar_not_closing",
            `"${m.id}" (${GRASHOF_LABELS[info.class]}): la manovella non compie il giro completo, il quadrilatero non si chiude`,
            tooFar > EPS ? gAngle + 180 : gAngle,
          );
          break;
        }
        // μ = acos((b² + c² − d²) / 2bc) cresce con d = |A − G|: estremi con la
        // manovella allineata al telaio, verso G (d minima) e opposta (d massima).
        const mu = (d: number) =>
          (Math.acos(
            Math.min(
              1,
              Math.max(
                -1,
                (planar.coupler ** 2 + planar.rocker ** 2 - d * d) /
                  (2 * planar.coupler * planar.rocker),
              ),
            ),
          ) *
            180) /
          Math.PI;
        const muMin = mu(Math.abs(g - planar.crank));
        const muMax = mu(g + planar.crank);
        fb.transmission_angle_deg = [muMin, muMax];
        fb.transmission_angle_theta_deg = [at(gAngle), at(gAngle + 180)];
        if (muMin < minMu - EPS) {
          warning(
            "four_bar_transmission_angle",
            `"${m.id}": angolo di trasmissione minimo ${fmt(muMin)}° < ${fmt(minMu)}°`,
            gAngle,
          );
        }
        if (muMax > 180 - minMu + EPS) {
          warning(
            "four_bar_transmission_angle",
            `"${m.id}": angolo di trasmissione massimo ${fmt(muMax)}° > ${fmt(180 - minMu)}°`,
            gAngle + 180,
          );
        }
        if (info.changePoint) {
          warning(
            "four_bar_change_point",
            `"${m.id}": s + l = p + q, il quadrilatero si allinea e può cambiare ramo`,
          );
        }
        break;
      }
      case "slider_crank": {
        const reach = planar.crank + Math.abs(planar.guide_offset);
        if (planar.rod < reach - EPS) {
          closes = false;
          const n = perp2(unit2(planar.direction));
          const away = planar.guide_offset >= 0 ? -1 : 1;
          error(
            "slider_crank_not_closing",
            `"${m.id}": biella ${fmt(planar.rod)} mm più corta di manovella + disassamento (${fmt(reach)} mm)`,
            angleOf([n[0] * away, n[1] * away]),
          );
        }
        break;
      }
      case "slotted_lever": {
        const p = Math.hypot(planar.lever_pivot[0], planar.lever_pivot[1]);
        const pAngle = angleOf(planar.lever_pivot);
        if (Math.abs(p - planar.crank) < 1e-6) {
          closes = false;
          error(
            "slotted_lever_singular",
            `"${m.id}": il perno della leva sta sul cerchio della manovella, la leva perde la direzione`,
            pAngle,
          );
        } else if (planar.lever_length < p + planar.crank - EPS) {
          closes = false;
          error(
            "slotted_lever_too_short",
            `"${m.id}": leva ${fmt(planar.lever_length)} mm, ma il perno di manovella arriva a ${fmt(p + planar.crank)} mm dal fulcro`,
            pAngle + 180,
          );
        }
        break;
      }
      case "eccentric": {
        const shaftDoc = doc.shafts.find((s) => s.id === m.shaft_id);
        const needed = planar.eccentricity + (shaftDoc?.diameter ?? 0) / 2;
        if (planar.collar_radius < needed - EPS) {
          warning(
            "eccentric_collar_too_small",
            `"${m.id}": il disco (raggio ${fmt(planar.collar_radius)} mm) non contiene l'albero: serve almeno eccentricità + raggio dell'albero = ${fmt(needed)} mm`,
          );
        }
        break;
      }
      default:
        break;
    }
    if (!closes) {
      derived.status = "not_closing";
      return;
    }
    const ranges = memberRanges(planar);
    if (m.kind === "multi_phase_wave") {
      const outRange = ranges[waveStageOutputMember(m.stage)];
      if (outRange) {
        const segRanges: Record<string, MemberRange> = {};
        for (let seg = 0; seg < m.segment_count; seg++) {
          segRanges[`segment_${seg}`] = { ...outRange };
        }
        derived.members = segRanges;
      }
    } else {
      derived.members = ranges;
    }
  });
  return out;
}

/** Escursione di ogni membro a valore scalare su un giro di manovella (angoli srotolati). */
export function memberRanges(m: PlanarMechanism): Record<string, MemberRange> {
  const ranges: Record<string, MemberRange> = {};
  const last: Record<string, number> = {};
  const steps = Math.round(360 / RANGE_STEP_DEG);
  for (let i = 0; i <= steps; i++) {
    const phi = i * RANGE_STEP_DEG;
    const pose = solvePlanar(m, phi);
    for (const [name, member] of Object.entries(pose.members)) {
      if (typeof member.value !== "number" || name === "crank") continue;
      const isAngle = !(name === "slider" || name === "follower");
      const prev = last[name];
      const value = isAngle && prev !== undefined ? unwrapDeg(prev, member.value) : member.value;
      last[name] = value;
      const r = ranges[name];
      if (!r) ranges[name] = { min: value, max: value, unit: isAngle ? "deg" : "mm" };
      else {
        r.min = Math.min(r.min, value);
        r.max = Math.max(r.max, value);
      }
    }
  }
  return ranges;
}

// ---------------------------------------------------------------------------
// Valutazione a un angolo θ (per la timeline e le viste)
// ---------------------------------------------------------------------------

export interface MechanismState {
  id: string;
  kind: Mechanism["kind"];
  frame: PlaneFrame | null;
  /** Angolo di manovella (gradi), `null` se l'albero non è mosso dal drive principale. */
  crankAngleDeg: number | null;
  /** `null` per i meccanismi disattivati, non mossi o non planari. */
  pose: PlanarPose | null;
  /** Posa del cedente di una `radial_cam` (`null` per gli altri tipi o se non valutabile). */
  camPose?: CamFollowerPose | null;
  /** Pose di tutti gli stadi di una `multi_phase_wave` (`null` se disattivata o non mossa). */
  wavePose?: WavePose | null;
}

export function evaluateMechanisms(
  doc: Automa,
  graph: KinematicGraph,
  thetaDeg: number,
): MechanismState[] {
  return doc.mechanisms.map((m) => {
    const phi = crankAngleDeg(graph, m, thetaDeg, doc);
    const solvablePlanar = m.enabled && isPlanar(m) && phi !== null;
    const solvableCam = m.enabled && m.kind === "radial_cam" && phi !== null;
    const solvableWave = m.enabled && m.kind === "multi_phase_wave" && phi !== null;
    return {
      id: m.id,
      kind: m.kind,
      frame: mechanismPlane(doc, m),
      crankAngleDeg: phi,
      pose: solvablePlanar ? solvePlanar(m, phi) : null,
      ...(m.kind === "radial_cam" ? { camPose: solvableCam ? solveRadialCam(m, phi) : null } : {}),
      ...(m.kind === "multi_phase_wave"
        ? { wavePose: solvableWave ? solveWave(m, phi) : null }
        : {}),
    };
  });
}

export interface ProjectState {
  thetaDeg: number;
  /** Angolo di ogni albero mosso dal drive principale (gradi, attorno al proprio `axis`). */
  shafts: Map<string, number>;
  /** Traslazione `s(θ)` (mm) di ogni `rack_pinion` con albero mosso. */
  racks: Map<string, number>;
  mechanisms: MechanismState[];
}

/** Stato del progetto all'angolo θ dell'albero principale: alberi, cremagliere e meccanismi. */
export function evaluateAt(doc: Automa, graph: KinematicGraph, thetaDeg: number): ProjectState {
  const angleCache = new Map<string, number | null>();
  const shafts = new Map<string, number>();
  for (const s of graph.shafts.values()) {
    const a = resolveShaftAngleDeg(doc, graph, s.id, thetaDeg, angleCache);
    if (a !== null) shafts.set(s.id, a);
  }
  const racks = new Map<string, number>();
  for (const t of doc.transmissions) {
    if (t.kind !== "rack_pinion") continue;
    const da = resolveShaftDeltaAngleDeg(doc, graph, t.driver_shaft_id, thetaDeg, angleCache);
    if (da !== null) racks.set(t.id, rackDisplacementFromAngle(t, da));
  }
  return { thetaDeg, shafts, racks, mechanisms: evaluateMechanisms(doc, graph, thetaDeg) };
}

function analyzePlanarOnOscillatingShaft(
  doc: Automa,
  graph: KinematicGraph,
  m: Mechanism,
  planar: PlanarMechanism,
  path: string,
  minMu: number,
  derived: MechanismDerived,
  out: MechanismsAnalysis,
): void {
  const diagPath = m.kind === "multi_phase_wave" ? `${path}.stage` : path;
  const period = graph.machinePeriodDeg ?? 360;
  const step = Math.max(0.5, Math.min(2, doc.timeline.base_step_deg / 4));
  const steps = Math.max(36, Math.ceil(period / step));
  const dt = period / steps;

  let minMuSeen = Number.POSITIVE_INFINITY;
  let maxMuSeen = Number.NEGATIVE_INFINITY;
  let minMuTheta = 0;
  let maxMuTheta = 0;
  const prevAngles = new Map<string, number>();
  const ranges = new Map<string, MemberRange>();

  for (let i = 0; i <= steps; i++) {
    const theta = i === steps ? period : i * dt;
    const phi = crankAngleDeg(graph, m, theta, doc);
    if (phi === null) {
      derived.status = "not_closing";
      out.diagnostics.push({
        code: "mechanism_not_closing",
        severity: "error",
        path: diagPath,
        message: `"${m.id}": l'albero oscillante "${m.shaft_id}" non è risolvibile a θ = ${fmt(theta)}°`,
        theta_deg: theta,
      });
      return;
    }
    const pose = solvePlanar(planar, phi);
    if (!pose.closed) {
      derived.status = "not_closing";
      out.diagnostics.push({
        code: planar.kind === "four_bar" ? "four_bar_not_closing" : "mechanism_not_closing",
        severity: "error",
        path: diagPath,
        message: `"${m.id}": il meccanismo non si chiude lungo l'arco dell'albero oscillante a θ = ${fmt(theta)}°`,
        theta_deg: theta,
      });
      return;
    }
    if (planar.kind === "four_bar" && pose.points.A && pose.points.G) {
      const d = Math.hypot(
        pose.points.A[0] - pose.points.G[0],
        pose.points.A[1] - pose.points.G[1],
      );
      const cosMu =
        (planar.coupler * planar.coupler + planar.rocker * planar.rocker - d * d) /
        (2 * planar.coupler * planar.rocker);
      const mu = (Math.acos(Math.max(-1, Math.min(1, cosMu))) * 180) / Math.PI;
      if (mu < minMuSeen) {
        minMuSeen = mu;
        minMuTheta = theta;
      }
      if (mu > maxMuSeen) {
        maxMuSeen = mu;
        maxMuTheta = theta;
      }
    }
    for (const [name, mem] of Object.entries(pose.members)) {
      if (typeof mem.value !== "number") continue;
      const unit: "deg" | "mm" = name === "slider" || name === "follower" ? "mm" : "deg";
      let val = mem.value;
      if (unit === "deg") {
        const prev = prevAngles.get(name);
        if (prev !== undefined) val = unwrapDeg(prev, val);
        prevAngles.set(name, val);
      }
      const r = ranges.get(name);
      if (!r) ranges.set(name, { min: val, max: val, unit });
      else {
        if (val < r.min) r.min = val;
        if (val > r.max) r.max = val;
      }
    }
  }

  if (planar.kind === "four_bar") {
    const g = Math.hypot(planar.ground_pivot[0], planar.ground_pivot[1]);
    const info = grashofClass(planar.crank, planar.coupler, planar.rocker, g);
    const hasMu = Number.isFinite(minMuSeen) && Number.isFinite(maxMuSeen);
    derived.four_bar = {
      grashof: info.grashof,
      change_point: info.changePoint,
      class: info.class,
      transmission_angle_deg: hasMu ? [minMuSeen, maxMuSeen] : null,
      transmission_angle_theta_deg: hasMu ? [minMuTheta, maxMuTheta] : null,
    };
    if (hasMu && (minMuSeen < minMu || maxMuSeen > 180 - minMu)) {
      out.diagnostics.push({
        code: "transmission_angle_low",
        severity: "warning",
        path: diagPath,
        message: `"${m.id}": angolo di trasmissione fuori [${minMu}°, ${180 - minMu}°] (${fmt(minMuSeen)}°…${fmt(maxMuSeen)}°)`,
        theta_deg: minMuSeen < minMu ? minMuTheta : maxMuTheta,
      });
    }
  }

  if (m.kind === "multi_phase_wave") {
    const outMem = waveStageOutputMember(m.stage);
    const r = ranges.get(outMem);
    if (r) {
      for (let sIdx = 0; sIdx < m.segment_count; sIdx++) {
        derived.members[`segment_${sIdx}`] = { ...r };
      }
    }
  } else {
    for (const [kName, r] of ranges) derived.members[kName] = r;
  }
}

const fmt = (x: number): string => (Math.round(x * 100) / 100).toString().replace(".", ",");
