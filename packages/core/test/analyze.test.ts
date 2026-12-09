import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeProject, PENDING_RULES } from "../src";
import { example, fixturesDir } from "./helpers";

describe("analyzeProject", () => {
  it.each(readdirSync(fixturesDir).filter((f) => f.endsWith(".automa.json")))(
    "il fixture %s è valido anche per le regole del core",
    (file) => {
      const report = analyzeProject(JSON.parse(readFileSync(`${fixturesDir}${file}`, "utf8")));
      expect(report.issues).toEqual([]);
      expect(report.valid).toBe(true);
    },
  );

  it("riporta i valori derivati senza scriverli nel documento", () => {
    const doc = example();
    const before = JSON.stringify(doc);
    const report = analyzeProject(doc);
    expect(report.derived).toMatchObject({
      master_shaft_id: "shaft_main",
      drive_id: "drive_crank",
      machine_period_deg: 720,
      shafts: [
        { id: "shaft_main", ratio: "-1", direction: "cw", rpm: 12, via: null },
        { id: "shaft_cam", ratio: "1/2", direction: "ccw", rpm: 6, via: "gear_main_to_cam" },
      ],
    });
    // schema_json.md §4.1: interasse 33,75 mm; raggio di testa condotta 23,75; gioco da override.
    const [gear] = report.derived?.transmissions ?? [];
    expect(gear).toMatchObject({
      id: "gear_main_to_cam",
      kind: "spur_pair",
      ratio: "1/2",
      backlash_circular: 0.18,
    });
    if (gear?.kind !== "spur_pair") throw new Error("spur_pair attesa");
    expect(gear.center_distance).toBeCloseTo(33.75, 12);
    expect(gear.shaft_distance).toBeCloseTo(33.75, 12);
    expect(gear.tip_radius[1]).toBeCloseTo(23.75, 12);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("gli errori di schema arrivano come errori, senza analisi cinematica", () => {
    const doc = example() as unknown as Record<string, unknown>;
    delete doc.drives;
    const report = analyzeProject(doc);
    expect(report.valid).toBe(false);
    expect(report.derived).toBeNull();
    expect(report.issues.every((i) => i.severity === "error" && i.code === "schema")).toBe(true);
  });

  it("le regole strutturali e quelle del grafo si sommano", () => {
    const doc = example();
    doc.shafts.push({
      ...structuredClone(doc.shafts[1] as (typeof doc.shafts)[number]),
      id: "loose",
      position: [0, -25, 45],
    });
    doc.fasteners.printable_retainers.push({
      id: "clip_loose",
      kind: "circlip",
      target_shaft_id: "loose",
      axial_position: 0,
      groove_width: 1,
      groove_depth: 0.5,
    });
    const codes = analyzeProject(doc).issues.map((i) => i.code);
    expect(codes).toEqual(["retainer_on_non_printed_shaft", "shaft_not_driven"]);
  });

  it("gli avvisi non rendono il progetto non valido", () => {
    const report = analyzeProject(example(), { maxMachinePeriodDeg: 360 });
    expect(report.issues.map((i) => `${i.severity}:${i.code}`)).toEqual([
      "warning:machine_period_too_long",
    ]);
    expect(report.valid).toBe(true);
  });

  it("dichiara le regole non ancora verificate (tutte coperte da M4)", () => {
    expect(analyzeProject(example()).notYetChecked).toBe(PENDING_RULES);
    expect(PENDING_RULES).toEqual([]);
  });
});
