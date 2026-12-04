/**
 * Grafo cinematico: drive → alberi → trasmissioni (docs/schema_json.md §5.2, spec.md §3.1).
 *
 * Ogni albero raggiunto dal drive dell'albero principale riceve un **rapporto con
 * segno** `k`: la sua rotazione, in gradi attorno al proprio vettore `axis`
 * (positiva = `ccw`, regola della mano destra), vale `k · θ`. Per l'albero
 * principale `|k| = 1`, perché `θ` avanza nel verso in cui gira.
 *
 * Il grafo degli alberi deve essere una foresta (niente cicli) e ogni albero
 * deve appartenere all'albero di trasmissione del drive principale.
 */
import { type Automa, DEFAULT_SETTINGS, type Transmission } from "@da/schema";
import type { Diagnostic } from "./diagnostics";
import { bevelLayout, spurLayout } from "./gears/layout";
import {
  abs,
  div,
  formatRational,
  lcm,
  mul,
  neg,
  ONE,
  type Rational,
  rational,
  toNumber,
} from "./rational";

/** Periodo macchina massimo predefinito: lo stesso delle Impostazioni utente. */
export const DEFAULT_MAX_MACHINE_PERIOD_DEG = DEFAULT_SETTINGS.simulation.max_machine_period_deg;

export type RotationDirection = "cw" | "ccw";

export interface ShaftMotion {
  id: string;
  /** Rotazione dell'albero attorno al proprio `axis` per unità di θ (con segno). */
  ratio: Rational;
  /** Verso di rotazione attorno al proprio `axis` quando θ avanza. */
  direction: RotationDirection;
  /** Giri al minuto al regime del drive. */
  rpm: number;
  /** Trasmissione da cui l'albero riceve il moto (`null` per l'albero del drive). */
  via: string | null;
}

export interface KinematicGraph {
  masterShaftId: string;
  /** Drive dell'albero principale, se raggiungibile. */
  driveId: string | null;
  /** Alberi mossi dal drive principale, nell'ordine di visita. */
  shafts: Map<string, ShaftMotion>;
  /** Minimo θ dopo cui tutti gli alberi tornano in fase; `null` se il grafo non è risolto. */
  machinePeriodDeg: number | null;
  diagnostics: Diagnostic[];
}

export interface GraphOptions {
  maxMachinePeriodDeg?: number;
}

/** Collegamento albero → albero ricavato da una trasmissione. */
interface Edge {
  index: number;
  transmission: Extract<Transmission, { driven_shaft_id: string }>;
  /** Rapporto `k_condotto / k_motore` (stesso riferimento: gli `axis` dei due alberi). */
  ratio: Rational;
}

type ShaftDoc = Automa["shafts"][number];

export function buildKinematicGraph(doc: Automa, options: GraphOptions = {}): KinematicGraph {
  const maxPeriod = options.maxMachinePeriodDeg ?? DEFAULT_MAX_MACHINE_PERIOD_DEG;
  const diagnostics: Diagnostic[] = [];
  const error = (code: string, path: string, message: string) =>
    diagnostics.push({ code, severity: "error", path, message });
  const warning = (code: string, path: string, message: string) =>
    diagnostics.push({ code, severity: "warning", path, message });

  const shafts = new Map(doc.shafts.map((s) => [s.id, s]));
  const shaftIndex = new Map(doc.shafts.map((s, i) => [s.id, i]));

  // --- trasmissioni albero → albero ----------------------------------------
  const edges: Edge[] = [];
  doc.transmissions.forEach((t, index) => {
    if (t.kind === "rack_pinion") return; // uscita lineare, nessun albero condotto
    const driver = shafts.get(t.driver_shaft_id);
    const driven = shafts.get(t.driven_shaft_id);
    if (!driver || !driven || driver === driven) return; // già segnalato da rules.ts
    const ratio = transmissionRatio(t, driver, driven, `transmissions[${index}]`, error, warning);
    if (ratio) edges.push({ index, transmission: t, ratio });
  });

  // --- cicli (union-find sugli alberi) -------------------------------------
  const parent = new Map<string, string>(doc.shafts.map((s) => [s.id, s.id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    return r;
  };
  const treeEdges: Edge[] = [];
  for (const e of edges) {
    const a = find(e.transmission.driver_shaft_id);
    const b = find(e.transmission.driven_shaft_id);
    if (a === b) {
      error(
        "transmission_cycle",
        `transmissions[${e.index}]`,
        `"${e.transmission.id}" chiude un ciclo tra alberi già collegati: ogni albero deve ricevere il moto per una sola via`,
      );
      continue;
    }
    parent.set(a, b);
    treeEdges.push(e);
  }

  // --- drive: uno per albero di trasmissione --------------------------------
  const driveOfTree = new Map<string, number>();
  doc.drives.forEach((d, i) => {
    if (!shafts.has(d.shaft_id)) return; // già segnalato da rules.ts
    const root = find(d.shaft_id);
    const first = driveOfTree.get(root);
    if (first === undefined) driveOfTree.set(root, i);
    else {
      error(
        "shaft_multiple_drives",
        `drives[${i}]`,
        `"${d.id}" muove alberi già mossi da "${doc.drives[first]?.id}": ogni albero deve avere un solo drive`,
      );
    }
  });

  const masterShaftId = doc.timeline.master_shaft_id;
  const result: KinematicGraph = {
    masterShaftId,
    driveId: null,
    shafts: new Map(),
    machinePeriodDeg: null,
    diagnostics,
  };
  if (!shafts.has(masterShaftId)) return result; // già segnalato da rules.ts

  const masterRoot = find(masterShaftId);
  const driveIndex = driveOfTree.get(masterRoot);
  const drive = driveIndex === undefined ? undefined : doc.drives[driveIndex];

  // --- alberi non collegati al drive principale -----------------------------
  doc.shafts.forEach((s, i) => {
    const root = find(s.id);
    if (root === masterRoot) return;
    if (driveOfTree.has(root)) {
      error(
        "shaft_not_driven_by_master",
        `shafts[${i}]`,
        drive
          ? `"${s.id}" è mosso da un drive diverso da quello dell'albero principale "${masterShaftId}": la timeline ha un solo θ`
          : `"${s.id}" è mosso da un drive, ma l'albero principale "${masterShaftId}" no: collega il drive all'albero principale o cambia timeline.master_shaft_id`,
      );
    } else {
      error("shaft_not_driven", `shafts[${i}]`, `"${s.id}" non è raggiunto da nessun drive`);
    }
  });
  if (!drive) {
    error(
      "shaft_not_driven",
      `shafts[${shaftIndex.get(masterShaftId)}]`,
      `l'albero principale "${masterShaftId}" non è raggiunto da nessun drive`,
    );
    return result;
  }
  result.driveId = drive.id;

  // --- propagazione dei rapporti dal drive ----------------------------------
  try {
    propagate(drive, treeEdges, result, maxPeriod, warning);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    result.shafts.clear();
    result.machinePeriodDeg = null;
    error(
      "ratio_overflow",
      "transmissions",
      `rapporti troppo complessi per un calcolo esatto (${e.message}): riduci il numero di stadi o usa denti con fattori comuni`,
    );
  }
  return result;
}

function propagate(
  drive: Automa["drives"][number],
  treeEdges: readonly Edge[],
  result: KinematicGraph,
  maxPeriod: number,
  warning: Report,
): void {
  const masterShaftId = result.masterShaftId;
  const raw = new Map<string, { ratio: Rational; via: string | null }>();
  raw.set(drive.shaft_id, { ratio: drive.direction === "ccw" ? ONE : neg(ONE), via: null });
  const queue = [drive.shaft_id];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const k = (raw.get(current) as { ratio: Rational }).ratio;
    for (const e of treeEdges) {
      const t = e.transmission;
      let next: string;
      let kNext: Rational;
      if (t.driver_shaft_id === current) {
        next = t.driven_shaft_id;
        kNext = mul(k, e.ratio);
      } else if (t.driven_shaft_id === current) {
        next = t.driver_shaft_id;
        kNext = div(k, e.ratio);
        if (!raw.has(next)) {
          warning(
            "transmission_reversed",
            `transmissions[${e.index}]`,
            `"${t.id}" riceve il moto dall'albero condotto "${current}": scambia driver_shaft_id e driven_shaft_id`,
          );
        }
      } else continue;
      if (raw.has(next)) continue;
      raw.set(next, { ratio: kNext, via: t.id });
      queue.push(next);
    }
  }

  // θ avanza nel verso dell'albero principale: si normalizza su |k_master| = 1.
  // I giri reali non dipendono da θ: l'albero del drive ha |k| = 1 prima della normalizzazione.
  const masterScale = abs(raw.get(masterShaftId)?.ratio ?? ONE);
  let denominators = 1;
  for (const [id, { ratio, via }] of raw) {
    const k = div(ratio, masterScale);
    denominators = lcm(denominators, k.den);
    result.shafts.set(id, {
      id,
      ratio: k,
      direction: k.num >= 0 ? "ccw" : "cw",
      rpm: drive.rpm * Math.abs(toNumber(ratio)),
      via,
    });
  }

  const period = 360 * denominators;
  if (!Number.isSafeInteger(period)) {
    throw new RangeError("periodo macchina oltre gli interi esatti");
  }
  result.machinePeriodDeg = period;
  if (result.machinePeriodDeg > maxPeriod) {
    warning(
      "machine_period_too_long",
      "transmissions",
      `periodo macchina di ${result.machinePeriodDeg}° (oltre ${maxPeriod}°): rapporti ${[
        ...result.shafts.values(),
      ]
        .map((s) => `${s.id} ${formatRational(s.ratio)}`)
        .join(", ")}`,
    );
  }
}

/** Rotazione di un albero (gradi, attorno al suo `axis`) all'angolo θ dell'albero principale. */
export function shaftAngleDeg(graph: KinematicGraph, shaftId: string, thetaDeg: number): number {
  const s = graph.shafts.get(shaftId);
  if (!s) throw new RangeError(`albero "${shaftId}" non mosso dal drive principale`);
  return toNumber(s.ratio) * thetaDeg;
}

// ---------------------------------------------------------------------------
// Rapporti delle singole trasmissioni
// ---------------------------------------------------------------------------

type Report = (code: string, path: string, message: string) => void;

/**
 * Rapporto `k_condotto / k_motore` riferito agli `axis` dei due alberi.
 *
 * - `spur_pair` (esterna): versi opposti rispetto all'asse comune, quindi
 *   `-z1/z2` con `axis` concordi e `+z1/z2` con `axis` opposti.
 * - `bevel_pair_90`: detti `e1`, `e2` i versori degli assi orientati dal vertice
 *   verso le ruote, il rotolamento dei coni primitivi impone `ω2·e2 = -(z1/z2)·ω1·e1`.
 */
function transmissionRatio(
  t: Extract<Transmission, { driven_shaft_id: string }>,
  driver: ShaftDoc,
  driven: ShaftDoc,
  path: string,
  error: Report,
  warning: Report,
): Rational | null {
  const layout =
    t.kind === "spur_pair" ? spurLayout(t, driver, driven) : bevelLayout(t, driver, driven);
  if (!layout) return null; // asse nullo: già segnalato da rules.ts
  if (!layout.ok) {
    error(layout.code, path, layout.message);
    return null;
  }
  const magnitude = rational(t.teeth_driver, t.teeth_driven);
  if ("sameSense" in layout) return layout.sameSense ? neg(magnitude) : magnitude;
  if (layout.drivenSideAmbiguous) {
    warning(
      "bevel_side_ambiguous",
      path,
      `"${t.id}": l'albero condotto attraversa il vertice dei coni; assunta la ruota sul lato più lungo`,
    );
  }
  return layout.driverSide * layout.drivenSide > 0 ? neg(magnitude) : magnitude;
}
