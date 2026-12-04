import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type IssueCode, jsonSchemas, validateAutoma } from "../src";

const fixturesDir = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const generatedDir = fileURLToPath(new URL("../generated/", import.meta.url));
const fixtureFiles = readdirSync(fixturesDir).filter((f) => f.endsWith(".automa.json"));

// biome-ignore lint/suspicious/noExplicitAny: i test mutano liberamente il documento
type Doc = any;
const example = (): Doc =>
  JSON.parse(readFileSync(`${fixturesDir}pedestal_head_and_leg.automa.json`, "utf8"));

const codes = (doc: Doc): IssueCode[] => validateAutoma(doc).issues.map((i) => i.code);

describe("fixture", () => {
  it("esiste almeno un fixture", () => {
    expect(fixtureFiles.length).toBeGreaterThan(0);
  });

  it.each(fixtureFiles)("%s è valido", (file) => {
    const report = validateAutoma(JSON.parse(readFileSync(`${fixturesDir}${file}`, "utf8")));
    expect(report.issues).toEqual([]);
    expect(report.valid).toBe(true);
  });
});

/** Ogni regola strutturale ha almeno un documento sbagliato che la fa scattare. */
const mutations: [string, IssueCode, (d: Doc) => void][] = [
  ["campo sconosciuto", "schema", (d) => (d.meta.colour = "red")],
  ["enum non valido", "schema", (d) => (d.drives[0].direction = "clockwise")],
  ["id non snake_case", "schema", (d) => (d.shafts[0].id = "ShaftMain")],
  ["versione non supportata", "schema", (d) => (d.schema_version = "0.4.0")],
  ["id duplicato", "duplicate_id", (d) => (d.parts[1].id = d.parts[0].id)],
  ["albero inesistente", "unknown_reference", (d) => (d.drives[0].shaft_id = "shaft_missing")],
  [
    "albero principale inesistente",
    "unknown_reference",
    (d) => (d.timeline.master_shaft_id = "nope"),
  ],
  [
    "override verso id inesistente",
    "unknown_reference",
    (d) => (d.tolerances.overrides[0].target_id = "nope"),
  ],
  ["membro non valido", "invalid_member", (d) => (d.motions[1].target.member = "follower")],
  ["parte su membro non valido", "invalid_member", (d) => (d.parts[0].attach.member = "crank")],
  [
    "stesso albero per motore e condotto",
    "same_shaft",
    (d) => (d.transmissions[0].driven_shaft_id = d.transmissions[0].driver_shaft_id),
  ],
  ["span invertito", "invalid_range", (d) => (d.shafts[0].span = [100, -100])],
  ["safe_zone invertita", "invalid_range", (d) => (d.mount.safe_zone.min[2] = 99)],
  ["asse nullo", "zero_vector", (d) => (d.shafts[1].axis = [0, 0, 0])],
  [
    "direzione nulla di uno stadio d'onda",
    "zero_vector",
    (d) => (d.mechanisms[2].stage.direction = [0, 0]),
  ],
  [
    "direzione nulla di un eccentrico",
    "zero_vector",
    (d) => {
      const { stage, segment_count: _n, phase_step_deg: _s, pitch: _p, ...rest } = d.mechanisms[2];
      d.mechanisms[2] = { ...rest, ...stage, direction: [0, 0] };
    },
  ],
  [
    "asse nullo di un proxy cilindrico",
    "zero_vector",
    (d) => {
      d.parts[0].proxy = {
        shape: "cylinder",
        radius: 5,
        height: 10,
        axis: [0, 0, 0],
        anchor: "center",
        offset: [0, 0, 0],
      };
    },
  ],
  [
    "normale nulla di un proxy piano",
    "zero_vector",
    (d) => {
      d.parts[0].proxy = {
        shape: "plane",
        size: [5, 5],
        normal: [0, 0, 0],
        anchor: "center",
        offset: [0, 0, 0],
      };
    },
  ],
  [
    "cremagliera lungo l'albero",
    "rack_direction_not_perpendicular",
    (d) => {
      d.transmissions.push({
        id: "rack",
        kind: "rack_pinion",
        driver_shaft_id: "shaft_main",
        axial_position: 50,
        module: 1,
        pressure_angle_deg: 20,
        face_width: 4,
        teeth_pinion: 12,
        profile_shift_pinion: 0,
        rack_direction: [1, 0, 0],
        rack_length: 40,
      });
    },
  ],
  [
    "u_axis lungo l'albero",
    "u_axis_not_perpendicular",
    (d) => (d.mechanisms[0].u_axis = [1, 0, 0]),
  ],
  ["fasi con buco", "cam_phases_not_contiguous", (d) => (d.mechanisms[0].phases[1].from_deg = 100)],
  [
    "fasi non chiuse a 360",
    "cam_phases_not_contiguous",
    (d) => (d.mechanisms[0].phases[3].to_deg = 350),
  ],
  [
    "snap con ritorno positivo",
    "snap_requires_free_return",
    (d) => {
      d.mechanisms[0].phases[2].law = "snap";
      d.mechanisms[0].follower.return = "positive";
    },
  ],
  [
    "rullo senza raggio",
    "follower_incomplete",
    (d) => delete d.mechanisms[0].follower.roller_radius,
  ],
  [
    "roller_radius su contatto non roller",
    "follower_unexpected_field",
    (d) => (d.mechanisms[0].follower.contact = "knife"),
  ],
  [
    "cedente oscillante incompleto",
    "schema",
    (d) => (d.mechanisms[0].follower.motion = "oscillating"),
  ],
  [
    "fulcro cedente oscillante sull'asse",
    "zero_vector",
    (d) => {
      d.mechanisms[0].follower = {
        motion: "oscillating",
        contact: "roller",
        roller_radius: 3,
        pivot: [0, 0],
        arm_length: 25,
        assembly_branch: "open",
        return: "gravity",
      };
    },
  ],
  ["to_lift negativo", "schema", (d) => (d.mechanisms[0].phases[1].to_lift = -1)],
  ["dwell che cambia alzata", "cam_phase_lift", (d) => (d.mechanisms[0].phases[3].to_lift = 1.0)],
  [
    "dwell iniziale incoerente col ritorno a 360°",
    "cam_phase_lift",
    (d) => (d.mechanisms[0].phases[0].to_lift = 1.0),
  ],
  ["drop che non scende", "cam_phase_lift", (d) => (d.mechanisms[0].phases[2].to_lift = 6.0)],
  [
    "snap che non scende",
    "cam_phase_lift",
    (d) => {
      d.mechanisms[0].phases[2].law = "snap";
      d.mechanisms[0].phases[2].to_lift = 8.0;
    },
  ],
  [
    "soglia angolo di pressione warn > critical",
    "invalid_range",
    (d) => {
      d.simulation_overrides.pressure_angle_warn_deg = 50;
      d.simulation_overrides.pressure_angle_critical_deg = 40;
    },
  ],
  [
    "gioco circolare negativo",
    "schema",
    (d) => (d.tolerances.global.gear_backlash_circular = -0.05),
  ],
  [
    "segment con zero iniziale non ammesso",
    "invalid_member",
    (d) => {
      d.motions[1].target = { mechanism_id: "tail_wave", member: "segment_01" };
    },
  ],
  [
    "moto su trasmissione senza membri",
    "invalid_member",
    (d) => {
      d.motions[0].target = { transmission_id: "gear_main_to_cam", member: "rack" };
    },
  ],
  [
    "moto con keys e params",
    "motion_definition",
    (d) => (d.motions[0].params = { period_deg: 720 }),
  ],
  ["chiavi non crescenti", "motion_definition", (d) => (d.motions[0].keys[2].theta_deg = 100)],
  [
    "valore scelto fuori serie",
    "calibration_selected_not_in_series",
    (d) => (d.calibration_tests[0].parameters[0].selected = 0.21),
  ],
  [
    "d_shaft su tondino metallico",
    "retainer_on_non_printed_shaft",
    (d) => (d.fasteners.printable_retainers[0].target_shaft_id = "shaft_cam"),
  ],
];

describe("regole: ogni mutazione viene rilevata", () => {
  it.each(mutations)("%s → %s", (_label, code, mutate) => {
    const doc = example();
    mutate(doc);
    const report = validateAutoma(doc);
    expect(report.valid).toBe(false);
    expect(codes(doc)).toContain(code);
  });

  it("i percorsi degli errori puntano al campo", () => {
    const doc = example();
    doc.mechanisms[0].phases[1].from_deg = 100;
    const issue = validateAutoma(doc).issues.find((i) => i.code === "cam_phases_not_contiguous");
    expect(issue?.path).toBe("mechanisms[0].phases[1]");
  });

  it("accetta un moto collegato a una cremagliera (transmission_id)", () => {
    const doc = example();
    doc.transmissions.push({
      id: "rack_out",
      kind: "rack_pinion",
      driver_shaft_id: "shaft_main",
      axial_position: 40,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 4,
      teeth_pinion: 14,
      profile_shift_pinion: 0,
      rack_direction: [0, 1, 0],
      rack_length: 60,
    });
    doc.motions.push({
      id: "rack_slide",
      target: { transmission_id: "rack_out", member: "rack" },
      kind: "translate",
      params: { amplitude_mm: 20 },
    });
    const report = validateAutoma(doc);
    expect(report.issues).toEqual([]);
    expect(report.valid).toBe(true);
  });
});

describe("proprietà", () => {
  it("copiare l'id di un elemento su un altro produce sempre duplicate_id", () => {
    const collections = ["shafts", "mechanisms", "motions", "parts", "drives"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...collections),
        fc.constantFrom(...collections),
        fc.nat(),
        fc.nat(),
        (from, to, i, j) => {
          const doc = example();
          const src = doc[from][i % doc[from].length];
          const dstIndex = j % doc[to].length;
          if (from === to && i % doc[from].length === dstIndex) return; // stesso elemento
          doc[to][dstIndex].id = src.id;
          expect(codes(doc)).toContain("duplicate_id");
        },
      ),
      { numRuns: 200 },
    );
  });

  it("l'ordine delle chiavi JSON non cambia l'esito", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000 }), (seed) => {
        const doc = example();
        const keys = Object.keys(doc);
        const shuffled: Doc = {};
        for (const k of keys.sort((a, b) => ((a.length * seed) % 7) - ((b.length * seed) % 7))) {
          shuffled[k] = doc[k];
        }
        expect(validateAutoma(shuffled).valid).toBe(true);
      }),
      { numRuns: 50 },
    );
  });
});

describe("JSON Schema generato", () => {
  it.each(Object.keys(jsonSchemas()))("%s è aggiornato (esegui `pnpm schema:gen`)", (file) => {
    const onDisk = JSON.parse(readFileSync(`${generatedDir}${file}`, "utf8"));
    expect(onDisk).toEqual(jsonSchemas()[file]);
  });
});
