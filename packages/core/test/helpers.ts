import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Automa } from "@da/schema";

export const fixturesDir = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

/** Esempio v0.5 (docs/schema_json.md §4), da mutare liberamente nei test. */
export function example(): Automa {
  return JSON.parse(readFileSync(`${fixturesDir}pedestal_head_and_leg.automa.json`, "utf8"));
}

type ShaftDoc = Automa["shafts"][number];

export function shaft(id: string, over: Partial<ShaftDoc> = {}): ShaftDoc {
  return {
    id,
    position: [0, 0, 0],
    axis: [1, 0, 0],
    span: [-20, 20],
    diameter: 4,
    material: "steel_rod",
    placement: "internal",
    ...over,
  };
}

type Spur = Extract<Automa["transmissions"][number], { kind: "spur_pair" }>;

export function spur(
  id: string,
  driver: string,
  driven: string,
  teethDriver: number,
  teethDriven: number,
): Spur {
  return {
    id,
    kind: "spur_pair",
    driver_shaft_id: driver,
    driven_shaft_id: driven,
    axial_position: 0,
    design_mode: "from_teeth",
    module: 1,
    teeth_driver: teethDriver,
    teeth_driven: teethDriven,
    profile_shift_driver: 0,
    profile_shift_driven: 0,
    pressure_angle_deg: 20,
    face_width: 4,
  };
}

/** Progetto minimo: un drive sull'albero `a`, nessun meccanismo né parte. */
export function minimal(): Automa {
  const doc = example();
  doc.mount.size = [240, 240, 240];
  doc.mount.safe_zone = { min: [-110, -110, -110], max: [110, 110, 110] };
  doc.mount.forbidden_zones = [];
  doc.mount.exit_ports = [];
  doc.shafts = [shaft("a")];
  doc.transmissions = [];
  doc.mechanisms = [];
  doc.motions = [];
  doc.parts = [];
  doc.fasteners.printable_retainers = [];
  doc.tolerances.overrides = [];
  doc.timeline.master_shaft_id = "a";
  doc.drives = [
    { id: "drive", kind: "crank", shaft_id: "a", shaft_end: "min", rpm: 10, direction: "ccw" },
  ];
  return doc;
}
