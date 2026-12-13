/**
 * Validazione completa di un progetto (docs/schema_json.md §5): schema e regole
 * strutturali di `@da/schema`, poi le regole cinematiche del core.
 *
 * Il risultato è un report calcolato: non fa parte di `automa.json`.
 */
import { type Automa, CHECKED_RULES as SCHEMA_RULES, validateAutoma } from "@da/schema";
import {
  analyzeCollisions,
  COLLISION_RULES,
  type CollisionOptions,
  type CollisionsAnalysis,
  type CollisionsDerived,
} from "./collisions/analyze";
import { type Diagnostic, hasErrors } from "./diagnostics";
import { buildKinematicGraph, type GraphOptions, type KinematicGraph } from "./graph";
import {
  analyzeGravity,
  GRAVITY_RULES,
  type GravityAnalysis,
  type GravityCamDerived,
  type GravityOptions,
} from "./gravity";
import {
  analyzeMechanisms,
  MECHANISM_RULES,
  type MechanismDerived,
  type MechanismOptions,
  type MechanismsAnalysis,
} from "./mechanisms/analyze";
import {
  analyzeMotions,
  MOTION_RULES,
  type MotionDerived,
  type MotionsAnalysis,
} from "./mechanisms/motions";
import { checkParentAttachPlacement } from "./pose3d";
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
  "gerarchia mobile (parent_attach): figlio coassiale al proprio albero e dentro il suo span",
] as const;

export const CHECKED_RULES = [
  ...SCHEMA_RULES,
  ...GRAPH_RULES,
  ...TRANSMISSION_RULES,
  ...MECHANISM_RULES,
  ...MOTION_RULES,
  ...GRAVITY_RULES,
  ...COLLISION_RULES,
] as const;

/** Regole di schema_json.md §5 non ancora implementate nel core (tutte coperte da M4). */
export const PENDING_RULES = [] as const;

export interface DerivedShaft {
  id: string;
  mode: "continuous" | "oscillating";
  ratio: string;
  direction: "cw" | "ccw" | "oscillating";
  rpm: number;
  via: string | null;
  range_deg?: [number, number] | null;
  source?: string;
}

export interface DerivedValues {
  master_shaft_id: string;
  drive_id: string | null;
  machine_period_deg: number | null;
  shafts: DerivedShaft[];
  transmissions: TransmissionDerived[];
  mechanisms: MechanismDerived[];
  motions: MotionDerived[];
  gravity: GravityCamDerived[];
  collisions: CollisionsDerived;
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
  mechanisms: MechanismsAnalysis | null;
  motions: MotionsAnalysis | null;
  gravity: GravityAnalysis | null;
  collisions: CollisionsAnalysis | null;
}

export type AnalyzeOptions = GraphOptions & MechanismOptions & GravityOptions & CollisionOptions;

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
      mechanisms: null,
      motions: null,
      gravity: null,
      collisions: null,
    };
  }

  const graph = buildKinematicGraph(base.data, options);
  const transmissions = analyzeTransmissions(base.data, graph);
  const mechanisms = analyzeMechanisms(base.data, graph, options);
  const motions = analyzeMotions(base.data, graph);
  const gravity = analyzeGravity(base.data, graph, options);
  const collisions = analyzeCollisions(base.data, graph, transmissions, options);
  issues.push(
    ...graph.diagnostics,
    ...transmissions.diagnostics,
    ...mechanisms.diagnostics,
    ...motions.diagnostics,
    ...gravity.diagnostics,
    ...collisions.diagnostics,
    ...checkParentAttachPlacement(base.data, graph),
  );
  return {
    ...common,
    valid: !hasErrors(issues),
    issues,
    derived: deriveValues(graph, transmissions, mechanisms, motions, gravity, collisions),
    data: base.data,
    graph,
    transmissions,
    mechanisms,
    motions,
    gravity,
    collisions,
  };
}

function deriveValues(
  graph: KinematicGraph,
  transmissions: TransmissionAnalysis,
  mechanisms: MechanismsAnalysis,
  motions: MotionsAnalysis,
  gravity: GravityAnalysis,
  collisions: CollisionsAnalysis,
): DerivedValues {
  return {
    master_shaft_id: graph.masterShaftId,
    drive_id: graph.driveId,
    machine_period_deg: graph.machinePeriodDeg,
    shafts: [...graph.shafts.values()].map(
      (s): DerivedShaft =>
        s.mode === "continuous"
          ? {
              id: s.id,
              mode: "continuous",
              ratio: formatRational(s.ratio),
              direction: s.direction,
              rpm: s.rpm,
              via: s.via,
            }
          : {
              id: s.id,
              mode: "oscillating",
              ratio: formatRational(s.transmissionRatio),
              direction: "oscillating",
              rpm: 0,
              via: s.via,
              range_deg: s.rangeDeg,
              source: `${s.source.mechanism_id}.${s.source.member}`,
            },
    ),
    transmissions: transmissions.derived,
    mechanisms: mechanisms.derived,
    motions: motions.derived,
    gravity: gravity.derived,
    collisions: collisions.derived,
  };
}
