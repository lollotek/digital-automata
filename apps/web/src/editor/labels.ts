/**
 * Etichette italiane dei campi e delle sezioni (il nome tecnico resta nel tooltip),
 * e campi che sono riferimenti ad altri elementi del progetto.
 */
import { MECHANISM_MEMBERS, TRANSMISSION_MEMBERS } from "@da/schema";
import type { ProjectDoc } from "../project/io";
import type { Path } from "../project/paths";

export const FIELD_LABELS: Record<string, string> = {
  id: "Id",
  kind: "Tipo",
  name: "Nome",
  created_at: "Creato il",
  notes: "Note",
  enabled: "Attivo",
  placement: "Collocazione",
  shaft_id: "Albero",
  driver_shaft_id: "Albero motore",
  driven_shaft_id: "Albero condotto",
  master_shaft_id: "Albero principale",
  target_shaft_id: "Albero",
  mechanism_id: "Meccanismo",
  transmission_id: "Trasmissione",
  target_id: "Elemento",
  member: "Membro",
  axial_position: "Quota assiale (mm)",
  u_axis: "Asse u",
  layer: "Livello",
  phase_offset_deg: "Sfasamento (°)",
  position: "Posizione (mm)",
  axis: "Asse",
  span: "Estensione (mm)",
  diameter: "Diametro (mm)",
  material: "Materiale",
  rpm: "Giri/min",
  direction: "Direzione",
  shaft_end: "Estremità",
  base_step_deg: "Passo (°)",
  design_mode: "Modalità",
  module: "Modulo (mm)",
  pressure_angle_deg: "Angolo di pressione (°)",
  face_width: "Larghezza di fascia (mm)",
  teeth_driver: "Denti motrice",
  teeth_driven: "Denti condotta",
  teeth_pinion: "Denti pignone",
  profile_shift_driver: "Spostamento profilo motrice",
  profile_shift_driven: "Spostamento profilo condotta",
  profile_shift_pinion: "Spostamento profilo pignone",
  rack_direction: "Direzione cremagliera",
  rack_length: "Lunghezza cremagliera (mm)",
  radius: "Raggio (mm)",
  eccentricity: "Eccentricità (mm)",
  collar_radius: "Raggio del collare (mm)",
  crank_radius: "Raggio di manovella (mm)",
  crank: "Manovella (mm)",
  rod: "Biella (mm)",
  guide_offset: "Disassamento guida (mm)",
  lever_pivot: "Fulcro della leva",
  lever_length: "Lunghezza leva (mm)",
  coupler: "Biella (mm)",
  rocker: "Bilanciere (mm)",
  ground_pivot: "Perno a terra",
  assembly_branch: "Ramo di montaggio",
  coupler_point: "Punto di biella",
  along: "Lungo la biella (mm)",
  normal: "Normale",
  base_radius: "Raggio base (mm)",
  follower: "Cedente",
  phases: "Fasi",
  stage: "Stadio",
  segment_count: "Numero di stadi",
  phase_step_deg: "Sfasamento tra stadi (°)",
  pitch: "Passo assiale (mm)",
  target: "Uscita",
  keys: "Chiavi",
  params: "Parametri",
  theta_deg: "θ (°)",
  value: "Valore",
  law: "Legge",
  amplitude_deg: "Ampiezza (°)",
  amplitude_mm: "Ampiezza (mm)",
  period_deg: "Periodo (°)",
  phase_deg: "Fase (°)",
  return_ratio: "Rapporto andata/ritorno",
  ratio: "Rapporto",
  from_deg: "Da (°)",
  to_deg: "A (°)",
  to_lift: "Alzata finale (mm o °)",
  motion: "Moto",
  contact: "Contatto",
  roller_radius: "Raggio rullo (mm)",
  offset: "Disassamento",
  pivot: "Fulcro",
  arm_length: "Lunghezza braccio (mm)",
  return: "Ritorno",
  size: "Dimensioni (mm)",
  safe_zone: "Zona utile",
  forbidden_zones: "Zone vietate",
  exit_ports: "Aperture",
  panels: "Pannelli",
  thickness: "Spessore (mm)",
  finger_width: "Larghezza denti (mm)",
  gravity: "Gravità",
  magnitude_mm_s2: "Intensità (mm/s²)",
  global: "Globali",
  overrides: "Eccezioni",
  joint_type: "Tipo di giunto",
  attach: "Collegamento",
  proxy: "Ingombro",
  shape: "Forma",
  anchor: "Ancoraggio",
  imported_mesh: "Mesh importata",
  fabrication: "Fabbricazione",
  process: "Processo",
  exports: "Export",
  blender: "Blender",
  role: "Ruolo Blender",
  min: "Minimo",
  max: "Massimo",
  box: "Volume",
  simulation_overrides: "Soglie del progetto",
  driven_by: "Albero oscillante (pilotato da)",
  angle_offset_deg: "Sfasamento angolare (°)",
  crank_throws: "Gomiti (albero a gomiti)",
  axial_span: "Intervallo assiale (mm)",
  pin_diameter: "Diametro perno (mm)",
  parent_attach: "Frame mobile padre",
  parent_offset: "Offset nel frame padre (mm)",
};

export const labelFor = (key: string): string => FIELD_LABELS[key] ?? key.replaceAll("_", " ");

/** Nomi delle componenti dei vettori, per chiave del campo. */
export function componentLabels(key: string, length: number): string[] {
  if (key === "span" || key === "axial_span") return ["min", "max"];
  if (length === 2) return ["u", "v"];
  if (length === 3) {
    if (key === "parent_offset") return ["u", "v", "w"];
    return key === "size" ? ["x", "y", "z"] : ["X", "Y", "Z"];
  }
  return Array.from({ length }, (_, i) => String(i + 1));
}

/** Campo → sezione del documento i cui id sono validi come valore. */
const REFERENCE_SECTIONS: Record<string, string> = {
  shaft_id: "shafts",
  driver_shaft_id: "shafts",
  driven_shaft_id: "shafts",
  master_shaft_id: "shafts",
  target_shaft_id: "shafts",
  mechanism_id: "mechanisms",
  transmission_id: "transmissions",
};

const idsOf = (doc: ProjectDoc, section: string): string[] => {
  const list = doc[section];
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => (x as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string");
};

/** Valori ammessi per un campo di riferimento (`null` se il campo non è un riferimento). */
export function referenceOptions(doc: ProjectDoc, key: string, parent: unknown): string[] | null {
  const section = REFERENCE_SECTIONS[key];
  if (section) return idsOf(doc, section);
  if (key === "target_id") {
    return ["shafts", "transmissions", "mechanisms", "parts"].flatMap((s) => idsOf(doc, s));
  }
  if (key === "member" && parent && typeof parent === "object") {
    const p = parent as { mechanism_id?: unknown; transmission_id?: unknown };
    if (typeof p.mechanism_id === "string") {
      const m = (
        doc.mechanisms as { id: string; kind: string; segment_count?: number }[] | undefined
      )?.find((x) => x.id === p.mechanism_id);
      if (!m) return [];
      if (m.kind === "multi_phase_wave") {
        return Array.from({ length: m.segment_count ?? 0 }, (_, i) => `segment_${i}`);
      }
      return [...(MECHANISM_MEMBERS[m.kind] ?? [])];
    }
    if (typeof p.transmission_id === "string") {
      const t = (doc.transmissions as { id: string; kind: string }[] | undefined)?.find(
        (x) => x.id === p.transmission_id,
      );
      return t ? [...(TRANSMISSION_MEMBERS[t.kind] ?? [])] : [];
    }
  }
  return null;
}

/** Sezioni del progetto nell'albero dell'editor. */
export interface SectionInfo {
  key: string;
  label: string;
  /** Elenco di elementi (`true`) o oggetto singolo. */
  list: boolean;
}

export const SECTIONS: SectionInfo[] = [
  { key: "meta", label: "Progetto", list: false },
  { key: "timeline", label: "Timeline", list: false },
  { key: "drives", label: "Drive", list: true },
  { key: "shafts", label: "Alberi", list: true },
  { key: "transmissions", label: "Trasmissioni", list: true },
  { key: "mechanisms", label: "Meccanismi", list: true },
  { key: "motions", label: "Moti", list: true },
  { key: "parts", label: "Parti", list: true },
  { key: "mount", label: "Supporto", list: false },
  { key: "world", label: "Mondo", list: false },
  { key: "tolerances", label: "Tolleranze", list: false },
  { key: "fasteners", label: "Raccordi", list: false },
  { key: "calibration_tests", label: "Provini", list: true },
  { key: "simulation_overrides", label: "Soglie del progetto", list: false },
];

export const KIND_LABELS: Record<string, string> = {
  spur_pair: "ruote cilindriche",
  bevel_pair_90: "ruote coniche 90°",
  rack_pinion: "pignone-cremagliera",
  crank_direct: "manovella",
  eccentric: "eccentrico",
  scotch_yoke: "glifo di Scott",
  slider_crank: "biella-manovella",
  slotted_lever: "glifo oscillante",
  four_bar: "quadrilatero",
  radial_cam: "camma radiale",
  multi_phase_wave: "onda multi-fase",
  translating: "traslante",
  oscillating: "oscillante",
  rotate: "rotazione",
  oscillate: "oscillazione",
  translate: "traslazione",
  path: "traiettoria",
};

/** Membri dei meccanismi (valori scalari mostrati sotto la vista 2D). */
export const MEMBER_LABELS: Record<string, string> = {
  crank: "manovella",
  coupler: "biella",
  rocker: "bilanciere",
  lever: "leva",
  rod: "biella",
  slider: "corsoio",
  follower: "cedente",
  rack: "cremagliera",
  coupler_point: "punto di biella",
};

/** Titolo dell'elemento selezionato: sezione, id e tipo. */
export function itemTitle(doc: ProjectDoc, path: Path): string {
  const section = SECTIONS.find((s) => s.key === path[0]);
  if (!section) return "";
  if (!section.list || path.length < 2) return section.label;
  const item = (doc[section.key] as Record<string, unknown>[] | undefined)?.[path[1] as number];
  const id = typeof item?.id === "string" ? item.id : `#${path[1]}`;
  return `${section.label} · ${id}`;
}
