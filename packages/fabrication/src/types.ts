/**
 * Tipi condivisi dell'IR di fabbricazione (`packages/fabrication`, docs/architecture.md §5).
 */
import type { RigidFrame3D, V2 } from "@da/core";
import type { Automa } from "@da/schema";

export type { Automa, RigidFrame3D, V2 };

/**
 * Versione del contratto IR (TS ↔ modelli Pydantic del backend).
 * 2: `bevel_params.heel_profile_mm` obbligatorio (contorno dei denti calcolato dal core, D008).
 * 3: `crank_params` opzionale per alberi a gomiti stampati (`shafts[].crank_throws`, M10).
 */
export const IR_VERSION = 3;

/** Punto 3D in mm. */
export type V3 = readonly [number, number, number];

export type FabricationCategory =
  | "gear"
  | "bevel_gear"
  | "rack"
  | "cam"
  | "cam_positive"
  | "link"
  | "shaft"
  | "bushing"
  | "panel"
  | "template"
  | "part"
  | "calibration_test";

export type FabricationProcess = "fdm" | "resin" | "laser_panels" | "cnc" | "commercial";
export type ExportFormat = "stl" | "3mf" | "step" | "svg" | "dxf" | "blender";

export interface BevelGearParamsIR {
  readonly module: number;
  readonly teeth: number;
  readonly mating_teeth: number;
  readonly pressure_angle_deg: number;
  readonly pitch_angle_deg: number;
  readonly cone_distance_mm: number;
  readonly heel_distance_mm: number;
  readonly tip_radius_mm: number;
  readonly face_width_mm: number;
  readonly backlash_circular_mm: number;
  readonly bore_diameter_mm: number;
  /** Eventuale profondità del piatto a D sull'albero alla quota della conica (mm). */
  readonly d_flat_depth_mm?: number | null;
  /**
   * Contorno chiuso CCW dei denti al tallone sul cono posteriore (Tredgold, gioco
   * compreso), dal core (`bevelHeelProfile3D`, D008). Riferimento della ruota: asse `+Z`
   * verso il vertice, primitivo al tallone su `z = 0`, vertice in `z = heel_distance_mm`.
   */
  readonly heel_profile_mm: readonly V3[];
}

export interface CrankshaftThrowIR {
  readonly id: string;
  /** Intervallo [z0, z1] relativo a `span[0]` dell'albero (mm). */
  readonly span_offset_mm: readonly [number, number];
  readonly radius_mm: number;
  readonly phase_deg: number;
  readonly pin_diameter_mm: number;
  readonly web_thickness_mm: number;
}

export interface CrankshaftParamsIR {
  readonly diameter_mm: number;
  readonly length_mm: number;
  readonly throws: readonly CrankshaftThrowIR[];
}

export type OperationIR =
  | { readonly kind: "extrude"; readonly depth_mm: number }
  | {
      readonly kind: "boss";
      /** Contorno esterno 2D CCW del mozzo/flangia (attraversato dai fori della parte). */
      readonly outer: readonly V2[];
      readonly height_mm: number;
      readonly from_z_mm: number;
    }
  | {
      readonly kind: "pocket";
      /** Poligoni del canale/tasca (`outer` CCW, eventuale `inner` isola CCW da preservare). */
      readonly outer: readonly V2[];
      readonly inner?: readonly V2[];
      readonly depth_mm: number;
      readonly from_z_mm: number;
    }
  | {
      readonly kind: "groove";
      /** Quota assiale relativa all'estremità `span[0]` dell'albero (mm). */
      readonly axial_offset_mm: number;
      readonly width_mm: number;
      readonly depth_mm: number;
    }
  | {
      readonly kind: "d_flat";
      readonly flat_depth_mm: number;
      /** Intervallo relativo all'estremità `span[0]` dell'albero (mm). */
      readonly span_offset_mm: readonly [number, number];
    }
  | {
      readonly kind: "marker_emboss" | "marker_notch";
      readonly label: string;
      readonly position: V2;
      readonly size_mm: number;
      readonly depth_mm: number;
    };

export interface FabricationPartIR {
  readonly id: string;
  readonly label: string;
  readonly category: FabricationCategory;
  readonly process: FabricationProcess;
  readonly exports: readonly ExportFormat[];
  readonly params_hash: string;
  readonly thickness_mm: number;
  /** Contorno esterno 2D chiuso (CCW) nel piano locale di fabbricazione (mm). */
  readonly outer: readonly V2[];
  /** Fori passanti 2D chiusi (CW) nel piano locale di fabbricazione (mm). */
  readonly holes: readonly (readonly V2[])[];
  /** Operazioni 3D aggiuntive (estrusione, tasche/canali, gole circlip, d_flat, marcatori). */
  readonly operations: readonly OperationIR[];
  /** Eventuale posa 3D nello spazio mondo a `θ = 0` (D017). */
  readonly frame?: RigidFrame3D;
  /** Parametri conici completi per il backend STEP M7 (`category: "bevel_gear"`). */
  readonly bevel_params?: BevelGearParamsIR;
  /** Parametri gomiti per alberi a gomiti stampati (`category: "shaft"`, M10). */
  readonly crank_params?: CrankshaftParamsIR;
  /** Eventuale nota informativa per la UI (es. solido dentato conico in M7). */
  readonly note?: string;
}

export interface FabricationIR {
  readonly ir_version: typeof IR_VERSION;
  readonly project_name: string;
  readonly schema_version: string;
  readonly parts: readonly FabricationPartIR[];
  /** Eventuali avvisi o parti non esportabili (mai ingoiati in silenzio). */
  readonly warnings: readonly string[];
}
