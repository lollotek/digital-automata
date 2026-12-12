/**
 * Schema di `automa.json` v0.8.0 (docs/schema_json.md).
 *
 * Contiene solo la forma dei dati: tipi, enum, campi obbligatori, intervalli.
 * Le regole che collegano più parti del documento (riferimenti, fasi contigue, ecc.)
 * sono in `rules.ts`; quelle cinematiche stanno in `packages/core`.
 */
import { z } from "zod";

export const SCHEMA_VERSION = "0.8.0";

// ---------------------------------------------------------------------------
// Tipi di base
// ---------------------------------------------------------------------------

const finite = z.number().finite();
const positive = finite.positive();
const nonNegative = finite.nonnegative();

export const Id = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "id in snake_case: lettere minuscole, cifre e _, inizia con lettera");

export const Vec2 = z.tuple([finite, finite]);
export const Vec3 = z.tuple([finite, finite, finite]);
/** Intervallo [min, max] lungo un asse. */
export const Span = z.tuple([finite, finite]);

const Box = z.strictObject({ min: Vec3, max: Vec3 });

export const Placement = z.enum(["internal", "external", "mount"]);
export const JointType = z.enum(["running_fit", "sliding_fit", "press_fit", "gear_mesh", "fixed"]);
export const Direction = z.enum(["cw", "ccw"]);

/** Nomi delle tolleranze globali, usati anche da override e provini. */
export const ToleranceName = z.enum([
  "running_clearance_radial",
  "running_clearance_axial",
  "sliding_clearance_radial",
  "press_fit_radial",
  "panel_slot_clearance",
  "gear_backlash_circular",
]);

// ---------------------------------------------------------------------------
// meta, world, mount, timeline
// ---------------------------------------------------------------------------

export const Meta = z.strictObject({
  name: z.string().min(1),
  created_at: z.iso.date(),
  notes: z.string().optional(),
});

export const World = z.strictObject({
  gravity: z.strictObject({
    direction: Vec3,
    magnitude_mm_s2: nonNegative,
  }),
});

const ExitPortBase = {
  id: Id,
  /** `boolean_subtract`: foro reale nel supporto; `translucent`: solo anteprima. */
  mode: z.enum(["boolean_subtract", "translucent"]),
  position: Vec3,
  axis: Vec3,
};

export const ExitPort = z.discriminatedUnion("shape", [
  z.strictObject({
    ...ExitPortBase,
    shape: z.literal("cylinder"),
    radius: positive,
    length: positive,
  }),
  z.strictObject({
    ...ExitPortBase,
    shape: z.literal("box"),
    size: z.tuple([positive, positive, positive]),
  }),
]);

export const Mount = z.strictObject({
  kind: z.enum(["pedestal", "wall"]),
  size: z.tuple([positive, positive, positive]),
  /** Facoltativo: pannelli per `laser_panels` (spessore e larghezza dei denti a incastro). */
  panels: z.strictObject({ thickness: positive, finger_width: positive }).optional(),
  safe_zone: Box,
  forbidden_zones: z.array(z.strictObject({ id: Id, box: Box })),
  exit_ports: z.array(ExitPort),
});

export const Timeline = z.strictObject({
  master_shaft_id: Id,
  base_step_deg: positive.max(90),
});

// ---------------------------------------------------------------------------
// Tolleranze, raccordi, provini
// ---------------------------------------------------------------------------

const toleranceValues = {
  running_clearance_radial: finite,
  running_clearance_axial: finite,
  sliding_clearance_radial: finite,
  press_fit_radial: finite,
  panel_slot_clearance: finite,
  gear_backlash_circular: nonNegative,
};

export const Tolerances = z.strictObject({
  global: z.strictObject(toleranceValues),
  overrides: z.array(
    z.strictObject({
      target_id: Id,
      joint_type: JointType,
      // Chiavi esplicite (tutte facoltative): TypeScript inferisce le 6 proprietà esatte.
      ...z.strictObject(toleranceValues).partial().shape,
    }),
  ),
});

export const PrintableRetainer = z.discriminatedUnion("kind", [
  z.strictObject({
    id: Id,
    kind: z.literal("d_shaft"),
    target_shaft_id: Id,
    flat_depth: positive,
    span: Span,
  }),
  z.strictObject({
    id: Id,
    kind: z.literal("circlip"),
    target_shaft_id: Id,
    axial_position: finite,
    groove_width: positive,
    groove_depth: positive,
  }),
]);

export const Fasteners = z.strictObject({
  printable_retainers: z.array(PrintableRetainer),
});

export const CalibrationTest = z.strictObject({
  id: Id,
  process: z.enum(["fdm", "resin", "laser", "cnc"]),
  marker_style: z.enum(["embossed", "notches"]),
  parameters: z
    .array(
      z.strictObject({
        name: ToleranceName,
        series: z.array(finite).min(2),
        selected: finite.nullable(),
      }),
    )
    .min(1),
  applied_to_global: z.boolean(),
});

// ---------------------------------------------------------------------------
// Drive, alberi, trasmissioni
// ---------------------------------------------------------------------------

export const Drive = z.strictObject({
  id: Id,
  kind: z.enum(["crank", "motor"]),
  shaft_id: Id,
  /** Estremità dell'albero (rispetto a `span`) su cui agisce la manovella o il motore. */
  shaft_end: z.enum(["min", "max"]),
  rpm: positive,
  direction: Direction,
});

/** Sorgente angolare opzionale per alberi oscillanti (M10, D019). */
export const ShaftDriver = z.strictObject({
  mechanism_id: Id,
  member: z.string().min(1),
  /** Sfasamento angolare di montaggio rispetto all'angolo del membro sorgente (gradi). */
  angle_offset_deg: finite.optional(),
});

/** Gomito/manovella integrato su un albero a gomiti (M10, D019). */
export const CrankThrow = z.strictObject({
  id: Id,
  /** Intervallo assiale [min, max] lungo lo span dell'albero occupato dal gomito (mm). */
  axial_span: Span,
  /** Raggio di manovella del gomito (mm). */
  radius: positive,
  /** Fase angolare del gomito nel piano locale dell'albero a α = 0 (gradi). */
  phase_deg: finite,
  /** Diametro del perno di manovella (default: `shaft.diameter`). */
  pin_diameter: positive.optional(),
});

export const Shaft = z.strictObject({
  id: Id,
  position: Vec3,
  axis: Vec3,
  span: Span,
  diameter: positive,
  material: z.enum(["printed", "steel_rod", "brass_rod", "wood_dowel"]),
  placement: Placement,
  /** Se presente, l'albero oscilla pilotato dal membro angolare di un meccanismo (M10). */
  driven_by: ShaftDriver.optional(),
  /** Eventuali gomiti/manovelle integrati lungo lo span dell'albero (M10). */
  crank_throws: z.array(CrankThrow).min(1).optional(),
});

const GearCommon = {
  id: Id,
  axial_position: finite,
  module: positive,
  pressure_angle_deg: positive.max(45),
  face_width: positive,
};

export const Transmission = z.discriminatedUnion("kind", [
  z.strictObject({
    ...GearCommon,
    kind: z.literal("spur_pair"),
    driver_shaft_id: Id,
    driven_shaft_id: Id,
    design_mode: z.enum(["from_teeth", "from_center_distance"]),
    teeth_driver: z.int().min(5),
    teeth_driven: z.int().min(5),
    profile_shift_driver: finite,
    profile_shift_driven: finite,
  }),
  z.strictObject({
    ...GearCommon,
    kind: z.literal("rack_pinion"),
    driver_shaft_id: Id,
    teeth_pinion: z.int().min(5),
    profile_shift_pinion: finite,
    /** Direzione di traslazione della cremagliera (3D, perpendicolare all'albero). */
    rack_direction: Vec3,
    rack_length: positive,
  }),
  z.strictObject({
    ...GearCommon,
    kind: z.literal("bevel_pair_90"),
    driver_shaft_id: Id,
    driven_shaft_id: Id,
    teeth_driver: z.int().min(5),
    teeth_driven: z.int().min(5),
  }),
]);

// ---------------------------------------------------------------------------
// Meccanismi
// ---------------------------------------------------------------------------

/** Frame mobile opzionale su cui può vivere un meccanismo in catena (M10, D019). */
export const MechanismParentAttach = z.union([
  z.strictObject({ mechanism_id: Id, member: z.string().min(1) }),
  z.strictObject({ transmission_id: Id, member: z.string().min(1) }),
]);

const MechanismCommon = {
  id: Id,
  enabled: z.boolean(),
  placement: Placement,
  shaft_id: Id,
  axial_position: finite,
  /** Asse locale u del piano del meccanismo; v = axis × u (nel frame padre se `parent_attach` è impostato). */
  u_axis: Vec3,
  layer: z.int().min(0).optional(),
  phase_offset_deg: finite.optional(),
  /** Frame mobile opzionale su cui è montato il telaio del meccanismo (M10). */
  parent_attach: MechanismParentAttach.optional(),
  /** Traslazione del piano del meccanismo nel frame padre `[u, v, w]` (mm, default `[0, 0, 0]`). */
  parent_offset: Vec3.optional(),
};

/** Parametri degli stadi semplici, riusati da `multi_phase_wave`. */
const EccentricParams = {
  eccentricity: positive,
  collar_radius: positive,
  /** Direzione della guida del cedente nel piano [u, v]. */
  direction: Vec2,
};
const ScotchYokeParams = { crank_radius: positive, direction: Vec2 };
const FourBarParams = {
  crank: positive,
  coupler: positive,
  rocker: positive,
  ground_pivot: Vec2,
  assembly_branch: z.enum(["open", "crossed"]),
  coupler_point: z.strictObject({ along: finite, normal: finite }).optional(),
};

export const CamLaw = z.enum(["dwell", "cycloidal", "harmonic", "polynomial_345", "drop", "snap"]);

const CamFollowerCommon = {
  contact: z.enum(["knife", "roller", "flat"]),
  roller_radius: positive.optional(),
  return: z.enum(["gravity", "spring_external", "positive"]),
};

export const CamFollower = z.discriminatedUnion("motion", [
  z.strictObject({
    ...CamFollowerCommon,
    motion: z.literal("translating"),
    /** Disassamento del cedente traslante nel piano [u, v] (positivo a −90° da `direction`). */
    offset: finite.optional(),
    /** Direzione di traslazione nel piano [u, v]. */
    direction: Vec2,
  }),
  z.strictObject({
    ...CamFollowerCommon,
    motion: z.literal("oscillating"),
    /** Perno e lunghezza del braccio nel piano [u, v]. */
    pivot: Vec2,
    arm_length: positive,
    /** Ramo di montaggio del braccio rispetto al vettore origine → perno (`open` a sinistra, `crossed` a destra). */
    assembly_branch: z.enum(["open", "crossed"]),
  }),
]);

export const CamPhase = z.strictObject({
  from_deg: finite.min(0).max(360),
  to_deg: finite.min(0).max(360),
  law: CamLaw,
  /** Posizione assoluta del cedente a fine fase (0 = cerchio base; mm per traslante, gradi per oscillante). */
  to_lift: nonNegative,
});

export const WaveStage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("eccentric"), ...EccentricParams }),
  z.strictObject({ kind: z.literal("scotch_yoke"), ...ScotchYokeParams }),
  z.strictObject({ kind: z.literal("four_bar"), ...FourBarParams }),
]);

export const Mechanism = z.discriminatedUnion("kind", [
  z.strictObject({ ...MechanismCommon, kind: z.literal("crank_direct"), radius: positive }),
  z.strictObject({ ...MechanismCommon, kind: z.literal("eccentric"), ...EccentricParams }),
  z.strictObject({ ...MechanismCommon, kind: z.literal("scotch_yoke"), ...ScotchYokeParams }),
  z.strictObject({
    ...MechanismCommon,
    kind: z.literal("slider_crank"),
    crank: positive,
    rod: positive,
    guide_offset: finite,
    direction: Vec2,
  }),
  z.strictObject({
    ...MechanismCommon,
    kind: z.literal("slotted_lever"),
    crank: positive,
    lever_pivot: Vec2,
    lever_length: positive,
  }),
  z.strictObject({ ...MechanismCommon, kind: z.literal("four_bar"), ...FourBarParams }),
  z.strictObject({
    ...MechanismCommon,
    kind: z.literal("radial_cam"),
    base_radius: positive,
    follower: CamFollower,
    phases: z.array(CamPhase).min(1),
  }),
  z.strictObject({
    ...MechanismCommon,
    kind: z.literal("multi_phase_wave"),
    stage: WaveStage,
    segment_count: z.int().min(2),
    phase_step_deg: finite,
    pitch: positive,
  }),
]);

/** Membri collegabili per ogni tipo di meccanismo (docs/schema_json.md §3.1). */
export const MECHANISM_MEMBERS: Record<string, readonly string[]> = {
  crank_direct: ["crank"],
  eccentric: ["follower"],
  scotch_yoke: ["slider"],
  slider_crank: ["slider", "rod"],
  slotted_lever: ["lever"],
  four_bar: ["crank", "coupler", "coupler_point", "rocker"],
  radial_cam: ["follower"],
  multi_phase_wave: [], // `segment_<n>`, verificato con `WAVE_SEGMENT_RE`
};

/** Pattern dei membri d'uscita di `multi_phase_wave` (`segment_0`, `segment_1`, … senza zeri iniziali). */
export const WAVE_SEGMENT_RE = /^segment_(0|[1-9]\d*)$/;

/** Membri collegabili delle trasmissioni. */
export const TRANSMISSION_MEMBERS: Record<string, readonly string[]> = {
  spur_pair: [],
  rack_pinion: ["rack"],
  bevel_pair_90: [],
};

// ---------------------------------------------------------------------------
// Moti desiderati
// ---------------------------------------------------------------------------

export const MotionKey = z.strictObject({
  theta_deg: finite.min(0),
  /** Scalare (angolo o corsa) oppure punto [u, v] per i moti `path`. */
  value: z.union([finite, Vec2]),
  /** Raccordo dalla chiave precedente. */
  law: z.enum(["linear", "hold", "smooth", "fast"]).optional(),
});

export const MotionTarget = z.union([
  z.strictObject({ mechanism_id: Id, member: z.string().min(1) }),
  z.strictObject({ transmission_id: Id, member: z.string().min(1) }),
]);

export const Motion = z.strictObject({
  id: Id,
  target: MotionTarget,
  kind: z.enum(["rotate", "oscillate", "translate", "path"]),
  keys: z.array(MotionKey).min(2).optional(),
  params: z
    .strictObject({
      amplitude_deg: finite.optional(),
      amplitude_mm: finite.optional(),
      period_deg: positive.optional(),
      phase_deg: finite.optional(),
      /** Rapporto tra durata dell'andata e del ritorno (ritorno rapido). */
      return_ratio: positive.optional(),
      ratio: positive.optional(),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// Parti
// ---------------------------------------------------------------------------

export const PartAttach = z.union([
  z.strictObject({ mount: z.literal(true) }),
  z.strictObject({ shaft_id: Id }),
  z.strictObject({ mechanism_id: Id, member: z.string().min(1) }),
  z.strictObject({ transmission_id: Id, member: z.string().min(1) }),
]);

const ProxyCommon = {
  anchor: z.enum(["center", "min_corner"]),
  /** Posizione rispetto al frame del membro a cui la parte è collegata. */
  offset: Vec3,
};

export const PartProxy = z.discriminatedUnion("shape", [
  z.strictObject({
    ...ProxyCommon,
    shape: z.literal("box"),
    size: z.tuple([positive, positive, positive]),
  }),
  z.strictObject({
    ...ProxyCommon,
    shape: z.literal("cylinder"),
    radius: positive,
    height: positive,
    axis: Vec3,
  }),
  z.strictObject({
    ...ProxyCommon,
    shape: z.literal("plane"),
    size: z.tuple([positive, positive]),
    normal: Vec3,
  }),
]);

export const BlenderPartRole = z.enum(["mechanical", "shell"]);

export const Part = z.strictObject({
  id: Id,
  placement: Placement,
  attach: PartAttach,
  joint_type: JointType,
  proxy: PartProxy,
  imported_mesh: z
    .strictObject({ source_path: z.string(), scale_to_proxy: z.boolean() })
    .nullable(),
  fabrication: z.strictObject({
    process: z.enum(["fdm", "resin", "laser_panels", "cnc", "commercial"]),
    exports: z.array(z.enum(["stl", "3mf", "step", "svg", "dxf", "blender"])),
  }),
  blender: z.strictObject({
    split: z.boolean(),
    locked_manual_edits: z.boolean(),
    role: BlenderPartRole,
  }),
});

export const SimulationOverrides = z.strictObject({
  pressure_angle_warn_deg: positive.max(90).optional(),
  pressure_angle_critical_deg: positive.max(90).optional(),
  transmission_angle_min_deg: positive.max(90).optional(),
  gravity_margin: finite.min(0).max(1).optional(),
});

// ---------------------------------------------------------------------------
// Documento
// ---------------------------------------------------------------------------

export const Automa = z.strictObject({
  schema_version: z.literal(SCHEMA_VERSION),
  meta: Meta,
  world: World,
  mount: Mount,
  timeline: Timeline,
  tolerances: Tolerances,
  fasteners: Fasteners,
  calibration_tests: z.array(CalibrationTest),
  drives: z.array(Drive).min(1),
  shafts: z.array(Shaft).min(1),
  transmissions: z.array(Transmission),
  mechanisms: z.array(Mechanism),
  motions: z.array(Motion),
  parts: z.array(Part),
  simulation_overrides: SimulationOverrides.optional(),
});

export type Automa = z.infer<typeof Automa>;
export type Shaft = z.infer<typeof Shaft>;
export type ShaftDriver = z.infer<typeof ShaftDriver>;
export type CrankThrow = z.infer<typeof CrankThrow>;
export type Mechanism = z.infer<typeof Mechanism>;
export type MechanismParentAttach = z.infer<typeof MechanismParentAttach>;
export type Transmission = z.infer<typeof Transmission>;
export type Part = z.infer<typeof Part>;
export type CamFollower = z.infer<typeof CamFollower>;
export type CamPhase = z.infer<typeof CamPhase>;
export type MotionTarget = z.infer<typeof MotionTarget>;
