/**
 * Validazione completa di un progetto (docs/schema_json.md §5): schema e regole
 * strutturali di `@da/schema`, poi le regole cinematiche del core.
 *
 * Il risultato è un report calcolato: non fa parte di `automa.json`.
 */
import { type Automa, CHECKED_RULES as SCHEMA_RULES, validateAutoma } from "@da/schema";
import { type Diagnostic, hasErrors } from "./diagnostics";
import { buildKinematicGraph, type GraphOptions, type KinematicGraph } from "./graph";
import { formatRational } from "./rational";
import {
  analyzeTransmissions,
  TRANSMISSION_RULES,
  type TransmissionAnalysis,
  type TransmissionDerived,
} from "./transmissions";

export const GRAPH_RULES = [
  "grafo: un solo drive per albero, nessun ciclo, ogni albero mosso dal drive principale",
  "trasmissioni: alberi paralleli (spur_pair), perpendicolari e incidenti (bevel_pair_90)",
  "rapporti, versi di rotazione e periodo macchina entro il massimo",
] as const;

export const CHECKED_RULES = [...SCHEMA_RULES, ...GRAPH_RULES, ...TRANSMISSION_RULES] as const;

/** Regole di schema_json.md §5 non ancora implementate nel core. */
export const PENDING_RULES = [
  "chiusura del 4-bar, angolo di trasmissione (M1)",
  "angolo di pressione e raggio di curvatura delle camme (M2)",
  "pignone-cremagliera (M2)",
  "verifiche di gravità e membri con grado di libertà residuo (M2)",
  "volumi, zone vietate, aperture e collisioni (M4)",
] as const;

export interface DerivedValues {
  master_shaft_id: string;
  drive_id: string | null;
  machine_period_deg: number | null;
  shafts: { id: string; ratio: string; direction: "cw" | "ccw"; rpm: number; via: string | null }[];
  transmissions: TransmissionDerived[];
}

export interface ProjectReport {
  valid: boolean;
  schemaVersion: string | null;
  migratedFrom: string | null;
  /** Problemi di schema e strutturali (sempre errori) e diagnostica del core. */
  issues: Diagnostic[];
  checked: readonly string[];
  notYetChecked: readonly string[];
  /** Valori ricalcolati (mai salvati nel progetto); `null` se lo schema non è valido. */
  derived: DerivedValues | null;
  data: Automa | null;
  graph: KinematicGraph | null;
  transmissions: TransmissionAnalysis | null;
}

export type AnalyzeOptions = GraphOptions;

export function analyzeProject(input: unknown, options: AnalyzeOptions = {}): ProjectReport {
  const base = validateAutoma(input);
  const issues: Diagnostic[] = base.issues.map((i) => ({ ...i, severity: "error" as const }));
  const common = {
    schemaVersion: base.schemaVersion,
    migratedFrom: base.migratedFrom,
    checked: CHECKED_RULES,
    notYetChecked: PENDING_RULES,
  };
  if (!base.data) {
    return {
      ...common,
      valid: false,
      issues,
      derived: null,
      data: null,
      graph: null,
      transmissions: null,
    };
  }

  const graph = buildKinematicGraph(base.data, options);
  const transmissions = analyzeTransmissions(base.data);
  issues.push(...graph.diagnostics, ...transmissions.diagnostics);
  return {
    ...common,
    valid: !hasErrors(issues),
    issues,
    derived: deriveValues(graph, transmissions),
    data: base.data,
    graph,
    transmissions,
  };
}

function deriveValues(graph: KinematicGraph, transmissions: TransmissionAnalysis): DerivedValues {
  return {
    master_shaft_id: graph.masterShaftId,
    drive_id: graph.driveId,
    machine_period_deg: graph.machinePeriodDeg,
    shafts: [...graph.shafts.values()].map((s) => ({
      id: s.id,
      ratio: formatRational(s.ratio),
      direction: s.direction,
      rpm: s.rpm,
      via: s.via,
    })),
    transmissions: transmissions.derived,
  };
}
