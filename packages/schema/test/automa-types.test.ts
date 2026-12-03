import { describe, expectTypeOf, it } from "vitest";
import type { Automa } from "../src";

type Override = Automa["tolerances"]["overrides"][number];

describe("tipi inferiti dallo schema", () => {
  it("gli override delle tolleranze hanno le 6 chiavi esplicite, non un index signature", () => {
    expectTypeOf<keyof Override>().toEqualTypeOf<
      | "target_id"
      | "joint_type"
      | "running_clearance_radial"
      | "running_clearance_axial"
      | "sliding_clearance_radial"
      | "press_fit_radial"
      | "panel_slot_clearance"
      | "gear_backlash_circular"
    >();
    expectTypeOf<Override["gear_backlash_circular"]>().toEqualTypeOf<number | undefined>();
  });
});
