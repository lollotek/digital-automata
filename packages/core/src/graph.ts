/**
 * Grafo cinematico DAG: drive → alberi continui → meccanismi / alberi oscillanti → trasmissioni / catene
 * (D017/D019, docs/schema_json.md §5.2, spec.md §3.1).
 *
 * - Ogni albero a rotazione continua raggiunto dal drive principale riceve un **rapporto con
 *   segno** `k`: la sua rotazione attorno al proprio `axis` vale `k · θ`.
 * - Gli alberi oscillanti (`shafts[].driven_by`) ricevono l'angolo dal membro sorgente del
 *   meccanismo che li pilota e possono propagarlo a valle tramite trasmissioni (`spur_pair`,
 *   `bevel_pair_90`, `rack_pinion`) o altri meccanismi.
 * - Il grafo combinato (alberi + trasmissioni + `driven_by` + `parent_attach`) deve essere
 *   un DAG aciclico (`evaluationOrder`). Il **periodo macchina** dipende solo dagli alberi
 *   continui (`360° × mcm(q)`, D017 punto 3).
 */
import { type Automa, DEFAULT_SETTINGS, type Transmission } from "@da/schema";
import { solveRadialCam } from "./cams/profile";
import type { Diagnostic } from "./diagnostics";
import { bevelLayout, spurLayout } from "./gears/layout";
import { PLANAR_KINDS, type PlanarKind, solvePlanar } from "./mechanisms/solvers";
import { parseWaveSegmentIndex, solveWaveSegment } from "./mechanisms/wave";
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

export interface ContinuousShaftMotion {
  id: string;
  mode: "continuous";
  /** Rotazione dell'albero attorno al proprio `axis` per unità di θ (con segno). */
  ratio: Rational;
  /** Verso di rotazione attorno al proprio `axis` quando θ avanza. */
  direction: RotationDirection;
  /** Giri al minuto al regime del drive. */
  rpm: number;
  /** Trasmissione da cui l'albero riceve il moto (`null` per l'albero del drive). */
  via: string | null;
}

export interface OscillatingShaftMotion {
  id: string;
  mode: "oscillating";
  /** Sorgente angolare all'origine del ramo oscillante. */
  source: { mechanism_id: string; member: string; angle_offset_deg: number };
  /** Moltiplicatore razionale con segno da eventuali trasmissioni a valle (1 se diretto). */
  transmissionRatio: Rational;
  /** Escursione `[minDeg, maxDeg]` sul periodo macchina (gradi), `null` se non risolvibile. */
  rangeDeg: [number, number] | null;
  /** Angolo dell'albero a `θ = 0` (gradi), usato come riferimento per `rack_pinion`. */
  angleAtZeroDeg: number | null;
  /** Trasmissione da cui l'albero riceve il moto (`null` se pilotato direttamente da `driven_by`). */
  via: string | null;
}

export type ShaftMotion = ContinuousShaftMotion | OscillatingShaftMotion;

export interface KinematicGraph {
  masterShaftId: string;
  /** Drive dell'albero principale, se raggiungibile. */
  driveId: string | null;
  /** Alberi mossi dal drive principale (continui o oscillanti derivati), nell'ordine di visita. */
  shafts: Map<string, ShaftMotion>;
  /** Ordine topologico di valutazione dei meccanismi attivi nel DAG (padre/sorgente prima di figlio). */
  evaluationOrder: string[];
  /** Minimo θ dopo cui tutti gli alberi continui tornano in fase; `null` se il grafo non è risolto. */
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

  // --- cicli nelle trasmissioni (union-find sugli alberi) -------------------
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

  // --- drive e sorgenti oscillanti: una sola sorgente per albero di trasmissione ---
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

  const oscRootOfTree = new Map<string, ShaftDoc>();
  doc.shafts.forEach((s, i) => {
    if (!s.driven_by) return;
    const root = find(s.id);
    if (driveOfTree.has(root)) {
      error(
        "shaft_multiple_drives",
        `shafts[${i}].driven_by`,
        `"${s.id}" è collegato via trasmissione a un ramo già mosso da un drive: separa l'albero oscillante o rimuovi driven_by`,
      );
      return;
    }
    const prev = oscRootOfTree.get(root);
    if (prev) {
      error(
        "shaft_multiple_drives",
        `shafts[${i}].driven_by`,
        `"${s.id}" condivide un ramo di trasmissione con un altro albero oscillante ("${prev.id}")`,
      );
      return;
    }
    oscRootOfTree.set(root, s);
  });

  const masterShaftId = doc.timeline.master_shaft_id;
  const result: KinematicGraph = {
    masterShaftId,
    driveId: null,
    shafts: new Map(),
    evaluationOrder: [],
    machinePeriodDeg: null,
    diagnostics,
  };
  if (!shafts.has(masterShaftId)) return result; // già segnalato da rules.ts

  const masterRoot = find(masterShaftId);
  const driveIndex = driveOfTree.get(masterRoot);
  const drive = driveIndex === undefined ? undefined : doc.drives[driveIndex];

  // --- alberi non collegati al drive principale né a un ramo oscillante -----
  doc.shafts.forEach((s, i) => {
    const root = find(s.id);
    if (root === masterRoot || oscRootOfTree.has(root)) return;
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

  // --- propagazione dei rapporti continui dal drive -------------------------
  try {
    propagateContinuous(drive, treeEdges, result, maxPeriod, warning);
    propagateOscillating(oscRootOfTree, treeEdges, result, warning);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    result.shafts.clear();
    result.machinePeriodDeg = null;
    error(
      "ratio_overflow",
      "transmissions",
      `rapporti troppo complessi per un calcolo esatto (${e.message}): riduci il numero di stadi o usa denti con fattori comuni`,
    );
    return result;
  }

  // --- verifica DAG unificato (alberi + meccanismi + driven_by + parent_attach) ---
  resolveDagAndRanges(doc, result, error);

  return result;
}

function propagateContinuous(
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
  const masterScale = abs(raw.get(masterShaftId)?.ratio ?? ONE);
  let denominators = 1;
  for (const [id, { ratio, via }] of raw) {
    const k = div(ratio, masterScale);
    denominators = lcm(denominators, k.den);
    result.shafts.set(id, {
      id,
      mode: "continuous",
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
        .filter((s): s is ContinuousShaftMotion => s.mode === "continuous")
        .map((s) => `${s.id} ${formatRational(s.ratio)}`)
        .join(", ")}`,
    );
  }
}

function propagateOscillating(
  oscRoots: Map<string, ShaftDoc>,
  treeEdges: readonly Edge[],
  result: KinematicGraph,
  warning: Report,
): void {
  for (const rootShaft of oscRoots.values()) {
    const drivenBy = rootShaft.driven_by;
    if (!drivenBy) continue;
    const source = {
      mechanism_id: drivenBy.mechanism_id,
      member: drivenBy.member,
      angle_offset_deg: drivenBy.angle_offset_deg ?? 0,
    };
    result.shafts.set(rootShaft.id, {
      id: rootShaft.id,
      mode: "oscillating",
      source,
      transmissionRatio: ONE,
      rangeDeg: null,
      angleAtZeroDeg: null,
      via: null,
    });
    const queue = [rootShaft.id];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      const node = result.shafts.get(current);
      if (node?.mode !== "oscillating") continue;
      for (const e of treeEdges) {
        const t = e.transmission;
        let next: string;
        let kNext: Rational;
        if (t.driver_shaft_id === current) {
          next = t.driven_shaft_id;
          kNext = mul(node.transmissionRatio, e.ratio);
        } else if (t.driven_shaft_id === current) {
          next = t.driver_shaft_id;
          kNext = div(node.transmissionRatio, e.ratio);
          if (!result.shafts.has(next)) {
            warning(
              "transmission_reversed",
              `transmissions[${e.index}]`,
              `"${t.id}" riceve il moto dall'albero condotto "${current}": scambia driver_shaft_id e driven_shaft_id`,
            );
          }
        } else continue;
        if (result.shafts.has(next)) continue;
        result.shafts.set(next, {
          id: next,
          mode: "oscillating",
          source,
          transmissionRatio: kNext,
          rangeDeg: null,
          angleAtZeroDeg: null,
          via: t.id,
        });
        queue.push(next);
      }
    }
  }
}

/**
 * Verifica l'aciclicità del DAG unificato (alberi continui/oscillanti + meccanismi + `parent_attach`),
 * popola `evaluationOrder` e calcola `rangeDeg` / `angleAtZeroDeg` per ogni albero oscillante.
 */
function resolveDagAndRanges(doc: Automa, result: KinematicGraph, error: Report): void {
  const txById = new Map(doc.transmissions.map((t) => [t.id, t]));
  const mechById = new Map(doc.mechanisms.map((m) => [m.id, m]));
  const shaftIndex = new Map(doc.shafts.map((s, i) => [s.id, i]));
  const mechIndex = new Map(doc.mechanisms.map((m, i) => [m.id, i]));

  type NodeKey = `shaft:${string}` | `mech:${string}`;
  const nodes = new Set<NodeKey>();
  const adj = new Map<NodeKey, NodeKey[]>();
  const indeg = new Map<NodeKey, number>();

  const ensureNode = (k: NodeKey) => {
    if (!nodes.has(k)) {
      nodes.add(k);
      adj.set(k, []);
      indeg.set(k, 0);
    }
  };
  const addDep = (from: NodeKey, to: NodeKey) => {
    ensureNode(from);
    ensureNode(to);
    adj.get(from)?.push(to);
    indeg.set(to, (indeg.get(to) ?? 0) + 1);
  };

  for (const s of result.shafts.values()) {
    ensureNode(`shaft:${s.id}`);
    if (s.mode === "oscillating") {
      const srcMech = mechById.get(s.source.mechanism_id);
      if (!srcMech?.enabled) {
        const idx = shaftIndex.get(s.id) ?? 0;
        error(
          "shaft_not_driven",
          `shafts[${idx}].driven_by`,
          `"${s.id}": il meccanismo sorgente "${s.source.mechanism_id}" è disattivato o assente`,
        );
        result.shafts.delete(s.id);
        continue;
      }
      addDep(`mech:${srcMech.id}`, `shaft:${s.id}`);
    }
  }

  for (const m of doc.mechanisms) {
    if (!m.enabled) continue;
    const mk: NodeKey = `mech:${m.id}`;
    ensureNode(mk);
    if (result.shafts.has(m.shaft_id)) {
      addDep(`shaft:${m.shaft_id}`, mk);
    }
    if (m.parent_attach) {
      if ("mechanism_id" in m.parent_attach) {
        const parentMech = mechById.get(m.parent_attach.mechanism_id);
        if (parentMech?.enabled) {
          addDep(`mech:${parentMech.id}`, mk);
        }
      } else {
        const parentTx = txById.get(m.parent_attach.transmission_id);
        if (parentTx && result.shafts.has(parentTx.driver_shaft_id)) {
          addDep(`shaft:${parentTx.driver_shaft_id}`, mk);
        }
      }
    }
  }

  // Kahn's topological sort
  const queue: NodeKey[] = [];
  for (const [k, d] of indeg) {
    if (d === 0) queue.push(k);
  }
  const visited = new Set<NodeKey>();
  const evalOrder: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift() as NodeKey;
    visited.add(u);
    if (u.startsWith("mech:")) evalOrder.push(u.slice(5));
    for (const v of adj.get(u) ?? []) {
      const nextDeg = (indeg.get(v) ?? 1) - 1;
      indeg.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  if (visited.size < nodes.size) {
    const cyclic: NodeKey[] = [...nodes].filter((k) => !visited.has(k));
    const labels = cyclic.map((k) => k.replace(/^(shaft|mech):/, "")).join(" → ");
    const firstMech = cyclic.find((k) => k.startsWith("mech:"));
    const firstShaft = cyclic.find((k) => k.startsWith("shaft:"));
    const path = firstMech
      ? `mechanisms[${mechIndex.get(firstMech.slice(5)) ?? 0}]`
      : firstShaft
        ? `shafts[${shaftIndex.get(firstShaft.slice(6)) ?? 0}]`
        : "mechanisms";
    error(
      "kinematic_cycle",
      path,
      `ciclo cinematico nel grafo tra: ${labels} (ogni catena driven_by / parent_attach deve essere aciclica)`,
    );
    for (const k of cyclic) {
      if (k.startsWith("shaft:")) result.shafts.delete(k.slice(6));
    }
  }

  result.evaluationOrder = evalOrder;

  // Calcola `rangeDeg` e `angleAtZeroDeg` per ogni albero oscillante valido sul periodo macchina.
  const period = result.machinePeriodDeg ?? 360;
  const oscShafts = [...result.shafts.values()].filter(
    (s): s is OscillatingShaftMotion => s.mode === "oscillating",
  );
  if (oscShafts.length === 0) return;

  const step = Math.max(0.25, Math.min(2, doc.timeline.base_step_deg / 4));
  const steps = Math.max(16, Math.ceil(period / step));
  const dt = period / steps;
  for (const s of oscShafts) {
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    let prev: number | null = null;
    let atZero: number | null = null;
    let valid = true;
    for (let i = 0; i <= steps; i++) {
      const theta = i === steps ? period : i * dt;
      const raw = resolveShaftAngleDeg(doc, result, s.id, theta);
      if (raw === null) {
        valid = false;
        break;
      }
      const val: number = prev === null ? raw : raw + 360 * Math.round((prev - raw) / 360);
      prev = val;
      if (i === 0) atZero = val;
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
    if (valid && atZero !== null && Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      s.angleAtZeroDeg = atZero;
      s.rangeDeg = [minVal, maxVal];
    }
  }
}

/**
 * Rotazione di un albero a rotazione continua (gradi, attorno al suo `axis`) a θ.
 * Per alberi oscillanti usare `resolveShaftAngleDeg(doc, graph, shaftId, thetaDeg)`.
 */
export function shaftAngleDeg(graph: KinematicGraph, shaftId: string, thetaDeg: number): number {
  const s = graph.shafts.get(shaftId);
  if (!s) throw new RangeError(`albero "${shaftId}" non mosso dal drive principale`);
  if (s.mode !== "continuous") {
    throw new RangeError(`albero "${shaftId}" è oscillante: usare resolveShaftAngleDeg`);
  }
  return toNumber(s.ratio) * thetaDeg;
}

/**
 * Rotazione di qualsiasi albero (continuo o oscillante) in gradi attorno al suo `axis` a `thetaDeg`.
 * Restituisce `null` se l'albero non è mosso o se il meccanismo sorgente non si chiude a `thetaDeg`.
 */
export function resolveShaftAngleDeg(
  doc: Automa,
  graph: KinematicGraph,
  shaftId: string,
  thetaDeg: number,
  cache?: Map<string, number | null>,
): number | null {
  if (cache?.has(shaftId)) return cache.get(shaftId) ?? null;
  const node = graph.shafts.get(shaftId);
  if (!node) return null;
  if (node.mode === "continuous") {
    const val = toNumber(node.ratio) * thetaDeg;
    cache?.set(shaftId, val);
    return val;
  }

  const m = doc.mechanisms.find((x) => x.id === node.source.mechanism_id);
  if (!m?.enabled) {
    cache?.set(shaftId, null);
    return null;
  }
  // Angolo del membro sorgente nel sistema mondo (attorno all'asse del suo piano): angolo locale
  // più l'eventuale rotazione del piano portato da un `parent_attach` (semantica assoluta, D019).
  const local = mechanismMemberAngleDeg(doc, graph, m, node.source.member, thetaDeg, undefined, {
    followerValue: true,
  });
  const planeRot = local === null ? null : mechanismPlaneRotationDeg(doc, graph, m, thetaDeg);
  if (local === null || planeRot === null) {
    cache?.set(shaftId, null);
    return null;
  }
  const memberAngle = local + planeRot;
  const val = toNumber(node.transmissionRatio) * (memberAngle + node.source.angle_offset_deg);
  cache?.set(shaftId, val);
  return val;
}

// ---------------------------------------------------------------------------
// Ingresso dei meccanismi e gerarchia mobile `parent_attach` (D019, semantica assoluta)
// ---------------------------------------------------------------------------

type MechanismDoc = Automa["mechanisms"][number];
type ParentAttach = NonNullable<MechanismDoc["parent_attach"]>;

const RAD2DEG = 180 / Math.PI;

/** Angolo (gradi) di `u_axis` nel piano locale `[u, v]` del frame padre (0 se nullo). */
function uAxisAngleInParentDeg(m: MechanismDoc): number {
  const [x, y] = m.u_axis;
  return Math.hypot(x, y) > 1e-9 ? Math.atan2(y, x) * RAD2DEG : 0;
}

/**
 * Asse attorno a cui ruota il piano del meccanismo: l'asse del suo albero se è montato sul
 * telaio, altrimenti l'asse della radice della catena `parent_attach` (meccanismo radice o
 * albero motore della cremagliera). `null` se la catena è ciclica o non risolvibile.
 */
export function mechanismChainAxis(doc: Automa, m: MechanismDoc): [number, number, number] | null {
  let cur: MechanismDoc | undefined = m;
  for (let depth = 0; cur && depth <= doc.mechanisms.length; depth++) {
    const pa: ParentAttach | undefined = cur.parent_attach;
    let shaftId: string | undefined;
    if (!pa) shaftId = cur.shaft_id;
    else if ("transmission_id" in pa) {
      shaftId = doc.transmissions.find((t) => t.id === pa.transmission_id)?.driver_shaft_id;
    } else {
      cur = doc.mechanisms.find((x) => x.id === pa.mechanism_id);
      continue;
    }
    const axis = doc.shafts.find((s) => s.id === shaftId)?.axis;
    if (!axis) return null;
    const n = Math.hypot(axis[0], axis[1], axis[2]);
    return n > 1e-12 ? [axis[0] / n, axis[1] / n, axis[2] / n] : null;
  }
  return null;
}

/** Verso (`±1`) dell'asse dell'albero del meccanismo rispetto all'asse del suo piano. */
function shaftSenseInPlane(doc: Automa, m: MechanismDoc): 1 | -1 {
  if (!m.parent_attach) return 1;
  const chain = mechanismChainAxis(doc, m);
  const axis = doc.shafts.find((s) => s.id === m.shaft_id)?.axis;
  if (!chain || !axis) return 1;
  const d = chain[0] * axis[0] + chain[1] * axis[1] + chain[2] * axis[2];
  return d < 0 ? -1 : 1;
}

/**
 * Angolo d'ingresso `φ` (gradi) del meccanismo nel proprio piano a θ.
 *
 * - Senza `parent_attach`: `φ = α(θ) + phase_offset_deg`, con `α` l'angolo dell'albero.
 * - Con `parent_attach` (semantica **assoluta**, D019): l'albero resta un oggetto del mondo e il
 *   piano del figlio ruota con il padre di `β(θ)`, quindi l'ingresso locale vale
 *   `φ = s · α(θ) + phase_offset_deg − β(θ)` (`s = ±1` verso dell'albero rispetto all'asse del
 *   piano). Una manovella figlia coassiale al perno del padre segue così l'albero 1:1.
 *
 * `null` se l'albero non è mosso, il padre non si chiude o la catena è ciclica.
 */
export function mechanismInputAngleDeg(
  doc: Automa,
  graph: KinematicGraph,
  m: MechanismDoc,
  thetaDeg: number,
  guard?: Set<string>,
): number | null {
  const alpha = resolveShaftAngleDeg(doc, graph, m.shaft_id, thetaDeg);
  if (alpha === null) return null;
  const phase = m.phase_offset_deg ?? 0;
  if (!m.parent_attach) return alpha + phase;
  const g = guard ?? new Set<string>();
  if (g.has(m.id)) return null;
  g.add(m.id);
  const beta = attachRotationDeg(doc, graph, m.parent_attach, thetaDeg, g);
  g.delete(m.id);
  if (beta === null) return null;
  return shaftSenseInPlane(doc, m) * alpha + phase - (beta + uAxisAngleInParentDeg(m));
}

/**
 * Rotazione (gradi) del piano del meccanismo attorno al proprio asse rispetto alla base del
 * piano radice della catena (`0` per i meccanismi montati sul telaio).
 */
export function mechanismPlaneRotationDeg(
  doc: Automa,
  graph: KinematicGraph,
  m: MechanismDoc,
  thetaDeg: number,
  guard?: Set<string>,
): number | null {
  if (!m.parent_attach) return 0;
  const g = guard ?? new Set<string>();
  if (g.has(m.id)) return null;
  g.add(m.id);
  const r = attachRotationDeg(doc, graph, m.parent_attach, thetaDeg, g);
  g.delete(m.id);
  return r === null ? null : r + uAxisAngleInParentDeg(m);
}

/**
 * Rotazione (gradi) del frame di un `parent_attach` attorno al suo asse `w`, misurata dalla base
 * del piano radice della catena. La cremagliera trasla senza ruotare (`0`).
 */
export function attachRotationDeg(
  doc: Automa,
  graph: KinematicGraph,
  attach: ParentAttach,
  thetaDeg: number,
  guard?: Set<string>,
): number | null {
  if ("transmission_id" in attach) return 0;
  const m = doc.mechanisms.find((x) => x.id === attach.mechanism_id);
  if (!m?.enabled) return null;
  const local = mechanismMemberAngleDeg(doc, graph, m, attach.member, thetaDeg, guard);
  if (local === null) return null;
  const plane = mechanismPlaneRotationDeg(doc, graph, m, thetaDeg, guard);
  return plane === null ? null : local + plane;
}

/**
 * Angolo (gradi) di un membro nel piano del suo meccanismo. Per il cedente oscillante di una
 * camma restituisce la direzione del braccio, oppure l'alzata angolare con `followerValue`.
 */
function mechanismMemberAngleDeg(
  doc: Automa,
  graph: KinematicGraph,
  m: MechanismDoc,
  member: string,
  thetaDeg: number,
  guard?: Set<string>,
  opts: { followerValue?: boolean } = {},
): number | null {
  const phi = mechanismInputAngleDeg(doc, graph, m, thetaDeg, guard);
  if (phi === null) return null;
  if (m.kind === "radial_cam") {
    if (member !== "follower") return null;
    const pose = solveRadialCam(m, phi);
    if (!pose.valid) return null;
    if (opts.followerValue) return m.follower.motion === "oscillating" ? pose.value : null;
    return Math.atan2(pose.dir[1], pose.dir[0]) * RAD2DEG;
  }
  if (m.kind === "multi_phase_wave") {
    const segIdx = parseWaveSegmentIndex(member, m.segment_count);
    if (segIdx === null) return null;
    const seg = solveWaveSegment(m, phi, segIdx);
    return seg.pose.closed && seg.output ? seg.output.angleDeg : null;
  }
  if ((PLANAR_KINDS as readonly string[]).includes(m.kind)) {
    const pose = solvePlanar(m as Extract<MechanismDoc, { kind: PlanarKind }>, phi);
    if (!pose.closed) return null;
    return pose.members[member]?.angleDeg ?? null;
  }
  return null;
}

/**
 * Variazione angolare `α(θ) − α(0)` (gradi) di un albero continuo o oscillante.
 * Usata da `rack_pinion` per mantenere `s(0) = 0` su entrambi i tipi di albero.
 */
export function resolveShaftDeltaAngleDeg(
  doc: Automa,
  graph: KinematicGraph,
  shaftId: string,
  thetaDeg: number,
  cache?: Map<string, number | null>,
): number | null {
  const node = graph.shafts.get(shaftId);
  if (!node) return null;
  if (node.mode === "continuous") return toNumber(node.ratio) * thetaDeg;
  const a = resolveShaftAngleDeg(doc, graph, shaftId, thetaDeg, cache);
  const a0 = node.angleAtZeroDeg ?? resolveShaftAngleDeg(doc, graph, shaftId, 0);
  if (a === null || a0 === null) return null;
  return a - a0;
}

// ---------------------------------------------------------------------------
// Rapporti delle singole trasmissioni
// ---------------------------------------------------------------------------

type Report = (code: string, path: string, message: string) => void;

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
