/**
 * Verifiche delle trasmissioni (docs/schema_json.md §5, regola 3) e loro valori derivati.
 *
 * Gli errori di disposizione degli assi (paralleli, incidenti, vertice) li segnala
 * il grafo (`graph.ts`): qui si salta la trasmissione se la disposizione non è valida.
 */
import type { Automa, Transmission } from "@da/schema";
import type { Diagnostic } from "./diagnostics";
import { type BevelPairGeometry, bevelPairGeometry } from "./gears/bevel";
import {
  APEX_TOL_MM,
  AXIS_ANGLE_TOL,
  AXIS_INTERSECTION_TOL_MM,
  bevelLayout,
  spurLayout,
} from "./gears/layout";
import {
  type RackPinion,
  type RackPinionGeometry,
  rackEngagementMargin,
  rackOscillatingTravel,
  rackPinionGeometry,
  rackTotalTravel,
} from "./gears/rack";
import {
  isSpurBacklashValid,
  MIN_CONTACT_RATIO,
  MIN_CONTACT_RATIO_ERROR,
  MIN_TIP_THICKNESS_MODULE,
  type SpurGearGeometry,
  type SpurPairGeometry,
  spurPairGeometry,
} from "./gears/spur";
import type { KinematicGraph } from "./graph";
import { formatRational, rational, toNumber } from "./rational";
import { effectiveTolerance } from "./tolerances";
import { closestPoints, dot, unit } from "./vec";

type Spur = Extract<Transmission, { kind: "spur_pair" }>;
type Bevel = Extract<Transmission, { kind: "bevel_pair_90" }>;

export interface SpurDerived {
  id: string;
  kind: "spur_pair";
  /** `z_motore / z_condotto`, ridotto. */
  ratio: string;
  center_distance: number;
  shaft_distance: number;
  working_pressure_angle_deg: number;
  contact_ratio: number;
  tip_radius: [number, number];
  root_radius: [number, number];
  /** Gioco circolare effettivo della coppia (tolleranze, regola 8). */
  backlash_circular: number;
}

export interface BevelDerived {
  id: string;
  kind: "bevel_pair_90";
  ratio: string;
  cone_distance: number;
  pitch_angle_deg: [number, number];
  tip_radius: [number, number];
  contact_ratio: number;
}

export interface RackPinionDerived {
  id: string;
  kind: "rack_pinion";
  /** Passo lineare `π·m` (mm). */
  pitch: number;
  /** Distanza linea primitiva dall'asse del pignone `m·z/2 + x·m` (mm). */
  pitch_line_distance: number;
  contact_ratio: number;
  tip_radius: number;
  root_radius: number;
  backlash_circular: number;
  /** Corsa totale sul periodo macchina (mm), `null` se l'albero non è mosso. */
  total_travel: number | null;
}

export type TransmissionDerived = SpurDerived | BevelDerived | RackPinionDerived;

export interface TransmissionAnalysis {
  diagnostics: Diagnostic[];
  derived: TransmissionDerived[];
  /** Geometrie calcolate, per profili e viste (indice = id della trasmissione). */
  spur: Map<string, SpurPairGeometry>;
  bevel: Map<string, BevelPairGeometry>;
  rack: Map<string, RackPinionGeometry>;
}

/** Margine minimo (mm) tra cerchio di piede della ruota e raggio dell'albero (errore / avviso). */
export const MIN_ROOT_SHAFT_ERROR_MM = 0.5;
export const MIN_ROOT_SHAFT_WARN_MM = 1.5;

export const TRANSMISSION_RULES = [
  "spur_pair: interasse calcolato = distanza tra gli alberi (scarto < 0,01 mm)",
  "ingranaggi: sottotaglio, ricoprimento (errore < 1, avviso < 1,2), spessore in testa, cerchio di piede > raggio albero + margine",
  "bevel_pair_90: tallone della ruota motrice alla distanza m·z2/2 dal vertice, fascia ≤ R/3",
  "rack_pinion: geometria ISO 53 del pignone, ricoprimento, corsa sul periodo rispetto a rack_length",
] as const;

export function analyzeTransmissions(
  doc: Automa,
  graph?: KinematicGraph | null,
): TransmissionAnalysis {
  const out: TransmissionAnalysis = {
    diagnostics: [],
    derived: [],
    spur: new Map(),
    bevel: new Map(),
    rack: new Map(),
  };
  const shafts = new Map(doc.shafts.map((s) => [s.id, s]));
  doc.transmissions.forEach((t, i) => {
    const path = `transmissions[${i}]`;
    if (t.kind === "rack_pinion") {
      checkRackPinion(doc, t, graph ?? null, path, out);
      return;
    }
    const driver = shafts.get(t.driver_shaft_id);
    const driven = shafts.get(t.driven_shaft_id);
    if (!driver || !driven || driver === driven) return;
    if (t.kind === "spur_pair") checkSpur(doc, t, driver, driven, path, out);
    else checkBevel(t, driver, driven, path, out);
  });
  return out;
}

type ShaftDoc = Automa["shafts"][number];

function checkSpur(
  doc: Automa,
  t: Spur,
  driver: ShaftDoc,
  driven: ShaftDoc,
  path: string,
  out: TransmissionAnalysis,
): void {
  const layout = spurLayout(t, driver, driven);
  if (!layout?.ok) return;
  const error = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "error", path, message });
  const warning = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "warning", path, message });
  let g: SpurPairGeometry;
  try {
    g = spurPairGeometry({
      module: t.module,
      pressureAngleDeg: t.pressure_angle_deg,
      teeth: [t.teeth_driver, t.teeth_driven],
      profileShift: [t.profile_shift_driver, t.profile_shift_driven],
    });
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    error("gear_profile_shift_invalid", `"${t.id}": la coppia non può ingranare: ${e.message}`);
    return;
  }
  out.spur.set(t.id, g);

  const gap = layout.shaftDistance - g.centerDistance;
  if (Math.abs(gap) > AXIS_INTERSECTION_TOL_MM) {
    const hint =
      t.design_mode === "from_center_distance"
        ? "scegli una combinazione proposta (denti e spostamenti) che chiude l'interasse"
        : "sposta gli alberi o cambia denti, modulo o spostamenti di profilo";
    error(
      "gear_center_distance_mismatch",
      `"${t.id}": interasse ${fmt(g.centerDistance)} mm, ma gli alberi distano ${fmt(layout.shaftDistance)} mm: ${hint}`,
    );
  }
  const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
  checkGearTeeth(t.id, ["motrice", "condotta"], g.gears, t.module, backlash, warning, error);
  checkGearRootVsShaft(t.id, "motrice", g.gears[0].rootRadius, driver.diameter, warning, error);
  checkGearRootVsShaft(t.id, "condotta", g.gears[1].rootRadius, driven.diameter, warning, error);
  checkContactRatio(t.id, g.contactRatio, warning, error);
  out.derived.push({
    id: t.id,
    kind: "spur_pair",
    ratio: formatRational(rational(t.teeth_driver, t.teeth_driven)),
    center_distance: g.centerDistance,
    shaft_distance: layout.shaftDistance,
    working_pressure_angle_deg: g.workingPressureAngleDeg,
    contact_ratio: g.contactRatio,
    tip_radius: [g.gears[0].tipRadius, g.gears[1].tipRadius],
    root_radius: [g.gears[0].rootRadius, g.gears[1].rootRadius],
    backlash_circular: backlash,
  });
}

function checkBevel(
  t: Bevel,
  driver: ShaftDoc,
  driven: ShaftDoc,
  path: string,
  out: TransmissionAnalysis,
): void {
  const layout = bevelLayout(t, driver, driven);
  if (!layout?.ok) return;
  const g = bevelPairGeometry({
    module: t.module,
    pressureAngleDeg: t.pressure_angle_deg,
    faceWidth: t.face_width,
    teeth: [t.teeth_driver, t.teeth_driven],
  });
  out.bevel.set(t.id, g);
  const error = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "error", path, message });
  const warning = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "warning", path, message });

  const heel = g.gears[0].heelDistance;
  if (Math.abs(layout.driverHeelDistance - heel) > AXIS_INTERSECTION_TOL_MM) {
    error(
      "bevel_apex_mismatch",
      `"${t.id}": il tallone della ruota motrice deve distare ${fmt(heel)} mm (m·z2/2) dal vertice dei coni, non ${fmt(layout.driverHeelDistance)} mm: correggi axial_position`,
    );
  }
  g.gears.forEach((gear, i) => {
    if (gear.undercut) {
      warning(
        "gear_undercut",
        `"${t.id}": sottotaglio sulla ruota ${i === 0 ? "motrice" : "condotta"} (${gear.teeth} denti, virtuali ${fmt(gear.virtualTeeth)})`,
      );
    }
  });
  checkContactRatio(t.id, g.contactRatio, warning, error);
  if (g.faceExceedsCone) {
    error(
      "bevel_face_exceeds_cone",
      `"${t.id}": fascia ${fmt(g.faceWidth)} mm non minore della generatrice (${fmt(g.coneDistance)} mm): i denti arriverebbero al vertice`,
    );
  } else if (g.faceTooWide) {
    warning(
      "bevel_face_too_wide",
      `"${t.id}": fascia ${fmt(g.faceWidth)} mm oltre un terzo della generatrice (${fmt(g.coneDistance / 3)} mm)`,
    );
  }
  out.derived.push({
    id: t.id,
    kind: "bevel_pair_90",
    ratio: formatRational(rational(t.teeth_driver, t.teeth_driven)),
    cone_distance: g.coneDistance,
    pitch_angle_deg: [g.gears[0].pitchAngleDeg, g.gears[1].pitchAngleDeg],
    tip_radius: [g.gears[0].tipRadius, g.gears[1].tipRadius],
    contact_ratio: g.contactRatio,
  });
}

function checkRackPinion(
  doc: Automa,
  t: RackPinion,
  graph: KinematicGraph | null,
  path: string,
  out: TransmissionAnalysis,
): void {
  const error = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "error", path, message });
  const warning = (code: string, message: string) =>
    out.diagnostics.push({ code, severity: "warning", path, message });

  let g: RackPinionGeometry;
  try {
    g = rackPinionGeometry({
      module: t.module,
      pressureAngleDeg: t.pressure_angle_deg,
      teethPinion: t.teeth_pinion,
      profileShiftPinion: t.profile_shift_pinion,
      rackLength: t.rack_length,
    });
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    error("gear_profile_shift_invalid", `"${t.id}": pignone non valido: ${e.message}`);
    return;
  }
  out.rack.set(t.id, g);

  const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
  checkSingleGearTooth(t.id, "pignone", g.pinion, t.module, backlash, warning, error);
  const driverShaft = doc.shafts.find((s) => s.id === t.driver_shaft_id);
  if (driverShaft) {
    checkGearRootVsShaft(
      t.id,
      "pignone",
      g.pinion.rootRadius,
      driverShaft.diameter,
      warning,
      error,
    );
  }
  checkContactRatio(t.id, g.contactRatio, warning, error);

  const shaft = graph?.shafts.get(t.driver_shaft_id);
  const period = graph?.machinePeriodDeg ?? null;
  let totalTravel: number | null = null;
  if (shaft) {
    if (shaft.mode === "continuous" && period !== null) {
      totalTravel = rackTotalTravel(t, toNumber(shaft.ratio), period);
    } else if (shaft.mode === "oscillating" && shaft.rangeDeg) {
      totalTravel = rackOscillatingTravel(t, shaft.rangeDeg);
    }
  }
  const margin = rackEngagementMargin(g);
  const usableLength = Math.max(0, t.rack_length - 2 * margin);
  if (totalTravel !== null && totalTravel > usableLength + 1e-6) {
    warning(
      "rack_travel_exceeds_length",
      `"${t.id}": corsa sul periodo (${fmt(totalTravel)} mm) superiore alla corsa utile (${fmt(usableLength)} mm su rack_length ${fmt(t.rack_length)} mm, margine ${fmt(margin)} mm per capo)`,
    );
  }

  out.derived.push({
    id: t.id,
    kind: "rack_pinion",
    pitch: g.pitch,
    pitch_line_distance: g.pitchLineDistance,
    contact_ratio: g.contactRatio,
    tip_radius: g.pinion.tipRadius,
    root_radius: g.pinion.rootRadius,
    backlash_circular: backlash,
    total_travel: totalTravel,
  });
}

function checkGearTeeth(
  id: string,
  names: readonly [string, string],
  gears: readonly [SpurGearGeometry, SpurGearGeometry],
  m: number,
  backlashCircular: number,
  warning: (code: string, message: string) => void,
  error: (code: string, message: string) => void,
): void {
  gears.forEach((gear, i) => {
    checkSingleGearTooth(id, names[i] as string, gear, m, backlashCircular, warning, error);
  });
}

function checkSingleGearTooth(
  id: string,
  name: string,
  gear: SpurGearGeometry,
  m: number,
  backlashCircular: number,
  warning: (code: string, message: string) => void,
  error: (code: string, message: string) => void,
): void {
  if (gear.undercut) {
    warning(
      "gear_undercut",
      `"${id}": sottotaglio sulla ruota ${name} (${gear.teeth} denti, spostamento ${fmt(gear.profileShift)} < ${fmt(gear.minProfileShift)})`,
    );
  }
  if (gear.tipThickness <= 0) {
    error(
      "gear_tip_pointed",
      `"${id}": i denti della ruota ${name} si appuntiscono prima della testa`,
    );
  } else if (gear.tipThickness < MIN_TIP_THICKNESS_MODULE * m) {
    warning(
      "gear_tip_thin",
      `"${id}": spessore in testa della ruota ${name} ${fmt(gear.tipThickness)} mm (< ${MIN_TIP_THICKNESS_MODULE}·m)`,
    );
  }
  if (!isSpurBacklashValid(gear, backlashCircular / 2)) {
    error(
      "gear_backlash_invalid",
      `"${id}": gioco circolare ${fmt(backlashCircular)} mm incompatibile con i denti della ruota ${name}`,
    );
  }
}

/** Verifica che il cerchio di piede della ruota non intacchi l'albero (M5). */
function checkGearRootVsShaft(
  id: string,
  name: string,
  rootRadius: number,
  shaftDiameter: number,
  warning: (code: string, message: string) => void,
  error: (code: string, message: string) => void,
): void {
  const shaftRadius = shaftDiameter / 2;
  const wall = rootRadius - shaftRadius;
  if (wall <= MIN_ROOT_SHAFT_ERROR_MM) {
    error(
      "gear_root_hits_shaft",
      `"${id}": il cerchio di piede della ruota ${name} (r = ${fmt(rootRadius)} mm) intacca l'albero (r = ${fmt(shaftRadius)} mm, margine ${fmt(wall)} mm ≤ ${fmt(MIN_ROOT_SHAFT_ERROR_MM)} mm)`,
    );
  } else if (wall < MIN_ROOT_SHAFT_WARN_MM) {
    warning(
      "gear_root_margin_thin",
      `"${id}": parete tra piede della ruota ${name} e albero sottile (${fmt(wall)} mm < ${fmt(MIN_ROOT_SHAFT_WARN_MM)} mm)`,
    );
  }
}

/** Ricoprimento: errore sotto 1 (ingranamento discontinuo), avviso sotto 1,2. */
function checkContactRatio(
  id: string,
  contactRatio: number,
  warning: (code: string, message: string) => void,
  error: (code: string, message: string) => void,
): void {
  if (contactRatio < MIN_CONTACT_RATIO_ERROR) {
    error(
      "gear_contact_ratio_insufficient",
      `"${id}": ricoprimento ${fmt(contactRatio)} < ${MIN_CONTACT_RATIO_ERROR}: l'ingranamento è discontinuo`,
    );
  } else if (contactRatio < MIN_CONTACT_RATIO) {
    warning(
      "gear_contact_ratio_low",
      `"${id}": ricoprimento ${fmt(contactRatio)} < ${fmt(MIN_CONTACT_RATIO)} (consigliato per ruote stampate)`,
    );
  }
}

const fmt = (x: number): string => (Math.round(x * 1000) / 1000).toString().replace(".", ",");

/**
 * Quota `axial_position` corretta della ruota motrice di una `bevel_pair_90`: il
 * tallone deve distare `m·z₂/2` dal vertice dei coni (schema_json.md §2). Resta sul
 * lato del vertice in cui si trova ora; se è nel vertice, sceglie il lato in cui
 * l'albero motore si estende di più. `null` se gli assi non sono validi (non
 * perpendicolari o non incidenti: lo segnala il grafo).
 */
export function proposeBevelAxialPosition(doc: Automa, transmissionId: string): number | null {
  const t = doc.transmissions.find((x) => x.id === transmissionId);
  if (t?.kind !== "bevel_pair_90") return null;
  const driver = doc.shafts.find((s) => s.id === t.driver_shaft_id);
  const driven = doc.shafts.find((s) => s.id === t.driven_shaft_id);
  if (!driver || !driven) return null;
  const a1 = unit(driver.axis);
  const a2 = unit(driven.axis);
  if (!a1 || !a2 || Math.abs(dot(a1, a2)) > AXIS_ANGLE_TOL) return null;
  const cp = closestPoints(
    { point: driver.position, dir: a1 },
    { point: driven.position, dir: a2 },
  );
  if (!cp || cp.distance > AXIS_INTERSECTION_TOL_MM) return null;
  const heel = (t.module * t.teeth_driven) / 2;
  const offset = t.axial_position - cp.t1;
  let side = Math.sign(offset);
  if (Math.abs(offset) < APEX_TOL_MM) {
    const [lo, hi] = driver.span;
    side = hi - cp.t1 >= cp.t1 - lo ? 1 : -1;
  }
  return cp.t1 + side * heel;
}
