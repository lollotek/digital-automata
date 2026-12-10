/**
 * Tipi e contratti pubblici della sintesi semplificata "motion-first"
 * (docs/spec.md §3.2, docs/roadmap.md M6).
 */
import type { Automa, CamFollower } from "@da/schema";
import type { Diagnostic } from "../diagnostics";
import type { V2 } from "../mechanisms/plane";

export type Vec3 = [number, number, number];
export type MotionItem = Automa["motions"][number];
export type MechanismItem = Automa["mechanisms"][number];
export type TransmissionItem = Automa["transmissions"][number];
export type ShaftItem = Automa["shafts"][number];
export type SpurPairTransmission = Extract<TransmissionItem, { kind: "spur_pair" }>;

/** Specifica di moto desiderato (indipendente dal meccanismo bersaglio). */
export interface MotionSpec {
  kind: MotionItem["kind"];
  keys?: MotionItem["keys"];
  params?: MotionItem["params"];
}

/** Soglie di progetto/impostazioni usate per valutare i candidati. */
export interface SynthesisThresholds {
  transmissionAngleMinDeg?: number;
  pressureAngleWarnDeg?: number;
  pressureAngleCriticalDeg?: number;
  gravityMargin?: number;
}

/** Contesto opzionale con cui dimensionare i candidati. */
export interface SynthesisContext {
  /** Documento corrente, se la sintesi avviene dentro un progetto esistente. */
  doc?: Automa;
  /** Albero preferito su cui montare il meccanismo (default: albero principale). */
  shaftId?: string;
  /** Rapporto con segno `k` dell'albero scelto rispetto al master (override se `doc` assente). */
  shaftRatio?: number;
  /** Diametro dell'albero scelto in mm (usato per collari, raggio base camma, piede ruote). */
  shaftDiameter?: number;
  /** Periodo macchina in gradi (default derivato da `doc` o dalle chiavi/parametri del moto). */
  machinePeriodDeg?: number;
  /** Interasse imposto in mm (per `rotate` con `spur_pair` su due alberi già posizionati). */
  centerDistance?: number;
  /** Secondo albero esistente per `spur_pair` (se `rotate`). */
  drivenShaftId?: string;
  /** Asse locale `u` del piano del meccanismo (default ortogonale all'albero). */
  uAxis?: Vec3;
  /** Quota assiale lungo l'albero (default 0). */
  axialPosition?: number;
  /** Collocazione predefinita del meccanismo sintetizzato. */
  placement?: "internal" | "external";
  /** Vettore gravità del mondo (per verificare il ritorno per gravità delle camme). */
  gravity?: { direction: Vec3; magnitude_mm_s2: number };
  /** Preferenza di contatto del cedente per `radial_cam`. */
  camContact?: CamFollower["contact"];
  /** Preferenza di ritorno del cedente per `radial_cam`. */
  camReturn?: CamFollower["return"];
  /** Moduli standard da esplorare per gli ingranaggi (default `[1.0, 1.25, 1.5, 2.0]`). */
  preferredModules?: readonly number[];
  /** Soglie cinematiche. */
  thresholds?: SynthesisThresholds;
}

/** Proposta di riduzione a ingranaggi quando il periodo del moto differisce dall'albero scelto. */
export interface SuggestedReduction {
  /** Rapporto richiesto `|k_nuovo / k_albero|` (es. `0.5` per un moto da 720° su albero a 360°). */
  ratio: number;
  /** Modulo e denti proposti per la coppia `spur_pair`. */
  module: number;
  teethDriver: number;
  teethDriven: number;
  profileShiftDriver: number;
  profileShiftDriven: number;
  centerDistanceMm: number;
  contactRatio: number;
  /** Eventuale albero già esistente nel progetto che ha già il rapporto richiesto. */
  existingShaftId?: string;
}

/** Metriche quantitative di confronto di un candidato. */
export interface SynthesisMetrics {
  unit: "deg" | "mm";
  /** Scostamento massimo tra curva desiderata e curva ottenuta (gradi o mm). */
  maxDeviation: number;
  /** Scostamento quadratico medio (RMS) sul periodo (gradi o mm). */
  rmsDeviation: number;
  /** Escursione picco-picco desiderata (`null` per `rotate` e `path`). */
  amplitudeDesired: number | null;
  /** Escursione picco-picco ottenuta (`null` per `rotate` e `path`). */
  amplitudeObtained: number | null;
  /** Rapporto tempi andata/ritorno ottenuto (per `oscillate`). */
  returnRatioObtained?: number;
  /** Angolo di trasmissione minimo del 4-bar (gradi). */
  transmissionAngleMinDeg?: number;
  /** Angolo di trasmissione massimo del 4-bar (gradi). */
  transmissionAngleMaxDeg?: number;
  /** Angolo di pressione massimo della camma sulle corse spinte (gradi). */
  maxPressureAngleDeg?: number;
  /** Minimo raggio di curvatura convesso della camma (mm). */
  minCurvatureRadiusMm?: number | null;
  /** Ricoprimento della coppia di ingranaggi. */
  contactRatio?: number;
  /** Interasse della coppia di ingranaggi (mm). */
  centerDistanceMm?: number;
  /** Rapporto realizzato dalla coppia di ingranaggi (`z1/z2`). */
  gearRatio?: number;
}

/** Serie campionate per il grafico di anteprima nella UI. */
export interface SynthesisPreview {
  unit: "deg" | "mm";
  thetas: number[];
  desired: (number | V2)[];
  obtained: (number | V2)[];
}

/** Singolo candidato proposto dalla sintesi. */
export interface SynthesisCandidate {
  /** Identificativo stabile del candidato dentro `SynthesisResult`. */
  id: string;
  family: "mechanism" | "transmission";
  kind: MechanismItem["kind"] | "spur_pair";
  /** Etichetta leggibile in italiano (es. "Glifo di Scott", "Camma radiale"). */
  label: string;
  /** Sintesi dei parametri scelti in italiano. */
  summary: string;
  /** Ordine di semplicità (più basso = meccanismo più semplice, spec.md §3.2). */
  simplicityRank: number;
  /** Meccanismo pronto per `automa.json` (se `family === "mechanism"`). */
  mechanism?: MechanismItem;
  /** Trasmissione pronta per `automa.json` (se `family === "transmission"`). */
  transmission?: SpurPairTransmission;
  /** Riduzione opzionale se il periodo del moto non coincide con l'albero selezionato. */
  suggestedReduction?: SuggestedReduction;
  /** Membro d'uscita a cui collegare il `Motion` (`"follower"`, `"rocker"`, `"coupler_point"`, …). */
  outputMember: string;
  metrics: SynthesisMetrics;
  /** `true` se il candidato è cinematicamente valido (nessun errore). */
  valid: boolean;
  /**
   * `true` se lo scarto massimo è entro la soglia di sintesi (`synthesisDeviationTolerance`).
   * Valorizzato da `synthesizeMotion`; i candidati fuori soglia scendono in fondo all'elenco.
   */
  withinTolerance?: boolean;
  diagnostics: Diagnostic[];
  preview?: SynthesisPreview;
}

export interface SynthesisResult {
  spec: MotionSpec;
  candidates: SynthesisCandidate[];
  notes: string[];
}

export interface ApplySynthesisOptions {
  /** ID del moto esistente da aggiornare; se omesso viene creato un nuovo `Motion`. */
  existingMotionId?: string;
  /** ID base suggerito per il nuovo meccanismo/trasmissione. */
  baseId?: string;
  /** ID base suggerito per il nuovo moto (quando `existingMotionId` non è passato). */
  motionId?: string;
  /** Se `true` e `candidate.suggestedReduction` è presente senza albero esistente, crea albero secondario + `spur_pair`. */
  applySuggestedReduction?: boolean;
  /**
   * Cosa fare del meccanismo che era bersaglio di `existingMotionId` (default `"disable"`):
   * `"disable"` lo disabilita (`enabled: false`) se nessun altro moto lo usa, `"keep"` lo lascia attivo.
   */
  replaceExistingTarget?: "disable" | "keep";
}

export interface ApplySynthesisResult {
  doc: Automa;
  mechanismId?: string;
  transmissionId?: string;
  shaftId?: string;
  motionId?: string;
  /** Meccanismo sostituito e disabilitato (vedi `replaceExistingTarget`). */
  disabledMechanismId?: string;
}

/** Contesto interno risolto con tutti i default popolati. */
export interface ResolvedSynthesisContext {
  doc?: Automa;
  shaftId: string;
  shaftRatio: number;
  shaftDiameter: number;
  shaftAxis: Vec3;
  uAxis: Vec3;
  axialPosition: number;
  placement: "internal" | "external";
  machinePeriodDeg: number;
  motionPeriodDeg: number;
  centerDistance?: number;
  drivenShaftId?: string;
  gravity: { direction: Vec3; magnitude_mm_s2: number };
  camContact: CamFollower["contact"];
  camReturn: CamFollower["return"];
  preferredModules: readonly number[];
  transmissionAngleMinDeg: number;
  pressureAngleWarnDeg: number;
  pressureAngleCriticalDeg: number;
  gravityMargin: number;
}
