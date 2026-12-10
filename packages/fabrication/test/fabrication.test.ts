import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, camPositiveTrack2D, type RadialCam } from "@da/core";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import {
  applyCalibrationToTolerances,
  buildCalibrationTestIR,
  buildFabricationIR,
  exportPartToDxf,
  exportPartToStl,
  exportPartToSvg,
  exportSheetToDxf,
  exportSheetToSvg,
  IR_VERSION,
} from "../src/index";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

function loadFixture(name: string): Automa {
  return JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as Automa;
}

describe("core M5: cerchio di piede vs albero e camma a canale (positive)", () => {
  it("segnala gear_root_hits_shaft (errore) e gear_root_margin_thin (avviso)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    // Alzando il diametro di shaft_main da 8 mm a 20 mm (r = 10 mm > rootRadius 9,6875 mm) → errore
    const errDoc = structuredClone(doc);
    if (errDoc.shafts[0]) errDoc.shafts[0].diameter = 20;
    const rErr = analyzeProject(errDoc);
    expect(
      rErr.issues.some((i) => i.code === "gear_root_hits_shaft" && i.severity === "error"),
    ).toBe(true);

    // Diametro 17 mm (r = 8,5 mm, margine ≈ 1,19 mm tra 0,5 e 1,5 mm) → avviso
    const warnDoc = structuredClone(doc);
    if (warnDoc.shafts[0]) warnDoc.shafts[0].diameter = 17;
    const rWarn = analyzeProject(warnDoc);
    expect(
      rWarn.issues.some((i) => i.code === "gear_root_margin_thin" && i.severity === "warning"),
    ).toBe(true);
  });

  it("camPositiveTrack2D genera doppio contorno a canale di larghezza 2·r_rullo + gioco", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const cam = structuredClone(doc.mechanisms[0]) as RadialCam;
    cam.follower.return = "positive";
    const track = camPositiveTrack2D(cam, { clearanceMm: 0.2, wallThicknessMm: 4, samples: 120 });
    expect(track.innerTrack.length).toBeGreaterThan(30);
    expect(track.outerTrack.length).toBeGreaterThan(30);
    expect(track.outerDisk.length).toBeGreaterThan(30);
    // r_roller = 3, clearance = 0.2 → halfTrack = 3.1
    expect(track.halfTrackWidthMm).toBeCloseTo(3.1, 4);
  });
});

describe("packages/fabrication: IR, calibrazione, SVG 1:1, DXF 1:1 e STL manifold-3d", () => {
  const allFixtures = [
    "pedestal_head_and_leg.automa.json",
    "wall_bevel_and_linkages.automa.json",
    "woodpecker_cam_wave_rack.automa.json",
    "benchmark_koi_wave.automa.json",
    "benchmark_dino_walk.automa.json",
    "benchmark_hand_crank_bird.automa.json",
    "benchmark_woodpecker.automa.json",
  ];

  it("costruisce un IR valido e deterministico per tutti i 7 fixture (inclusi i benchmark)", () => {
    for (const name of allFixtures) {
      const report = analyzeProject(loadFixture(name));
      expect(report.valid, name).toBe(true);
      const ir1 = buildFabricationIR(report);
      const ir2 = buildFabricationIR(report);
      expect(ir1.ir_version).toBe(IR_VERSION);
      expect(ir1.parts.length).toBeGreaterThan(0);
      expect(ir1.parts.map((p) => p.params_hash)).toEqual(ir2.parts.map((p) => p.params_hash));
    }
  });

  it("esempio completo: genera ingranaggi con gioco, camma, albero a D + circlip, pannelli con exit_ports e provino", () => {
    const report = analyzeProject(loadFixture("pedestal_head_and_leg.automa.json"));
    const ir = buildFabricationIR(report);
    const byId = new Map(ir.parts.map((p) => [p.id, p]));

    expect(byId.get("gear_main_to_cam_driver")?.category).toBe("gear");
    expect(byId.get("gear_main_to_cam_driven")?.category).toBe("gear");
    expect(byId.get("cam_head")?.category).toBe("cam");
    expect(byId.get("shaft_main")?.category).toBe("shaft");
    expect(byId.get("shaft_main")?.operations.some((o) => o.kind === "d_flat")).toBe(true);
    expect(byId.get("shaft_main")?.operations.some((o) => o.kind === "groove")).toBe(true);
    // Pannello superiore con il foro boolean_subtract `port_follower_rod`
    expect(byId.get("panel_top")?.holes.length).toBeGreaterThanOrEqual(1);
    expect(byId.get("calibration_test_sheet_01")?.category).toBe("calibration_test");
  });

  it("applyCalibrationToTolerances aggiorna tolerances.global preservando gli override", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    if (doc.calibration_tests[0]?.parameters[0]) {
      doc.calibration_tests[0].parameters[0].selected = 0.25;
    }
    const overridesBefore = structuredClone(doc.tolerances.overrides);
    const { doc: updated, updated: changes } = applyCalibrationToTolerances(doc, "test_sheet_01");
    expect(changes.length).toBe(2);
    expect(updated.tolerances.global.running_clearance_radial).toBe(0.25);
    expect(updated.tolerances.global.panel_slot_clearance).toBe(0.12);
    expect(updated.tolerances.overrides).toEqual(overridesBefore);
    expect(updated.calibration_tests[0]?.applied_to_global).toBe(true);
  });

  it("genera provini sia embossed che notches", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const test = structuredClone(doc.calibration_tests[0]);
    expect(test).toBeDefined();
    if (!test) return;
    const emb = buildCalibrationTestIR(test);
    expect(emb.operations.some((o) => o.kind === "marker_emboss")).toBe(true);

    test.marker_style = "notches";
    const notch = buildCalibrationTestIR(test);
    expect(notch.operations.some((o) => o.kind === "marker_notch")).toBe(true);
  });

  it("esporta SVG 1:1 (mm) e DXF 1:1 (mm) validi per parti singole e foglio completo", () => {
    const report = analyzeProject(loadFixture("pedestal_head_and_leg.automa.json"));
    const ir = buildFabricationIR(report);
    const gear = ir.parts.find((p) => p.id === "gear_main_to_cam_driver");
    expect(gear).toBeDefined();
    if (!gear) return;

    const svg = exportPartToSvg(gear);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toMatch(/width="[\d.]+mm"/);
    expect(svg).toMatch(/height="[\d.]+mm"/);
    expect(svg).toContain("viewBox=");
    expect(svg).toContain('stroke="#000000"');
    expect(svg).toContain('stroke="#0000ff"');

    const sheetSvg = exportSheetToSvg(ir.parts);
    expect(sheetSvg).toContain('id="panel_top"');
    expect(sheetSvg).toContain('id="cam_head"');

    const dxf = exportPartToDxf(gear);
    expect(dxf).toContain("CUT_OUTER");
    expect(dxf).toContain("CUT_INNER");
    expect(dxf).toContain("LWPOLYLINE");
    expect(dxf).toContain("EOF");

    const sheetDxf = exportSheetToDxf(ir.parts);
    expect(sheetDxf).toContain("ENGRAVE");
    expect(sheetDxf).toContain("EOF");
  });

  it("esporta STL binari watertight (manifold-3d) per ingranaggi, camme (standard e positive), albero, pannello e provino", async () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const report = analyzeProject(doc);
    const ir = buildFabricationIR(report);

    const targets = [
      "gear_main_to_cam_driver",
      "gear_main_to_cam_driven",
      "cam_head",
      "shaft_main",
      "panel_top",
      "calibration_test_sheet_01",
    ];

    for (const id of targets) {
      const part = ir.parts.find((p) => p.id === id);
      expect(part, id).toBeDefined();
      if (!part) continue;
      const res = await exportPartToStl(part);
      expect(res.watertight, id).toBe(true);
      expect(res.volumeMm3, id).toBeGreaterThan(0);
      expect(res.triangles, id).toBeGreaterThan(0);
      expect(res.stl.byteLength, id).toBe(84 + res.triangles * 50);
    }

    // Camma desmodromica `return: "positive"` con tasca a canale
    const posDoc = structuredClone(doc);
    if (posDoc.mechanisms[0]?.kind === "radial_cam") {
      posDoc.mechanisms[0].follower.return = "positive";
      // Sostituisce la fase drop con cycloidal (ammessa con positive)
      if (posDoc.mechanisms[0].phases[2]) posDoc.mechanisms[0].phases[2].law = "cycloidal";
    }
    const posIr = buildFabricationIR(analyzeProject(posDoc));
    const posCam = posIr.parts.find((p) => p.id === "cam_head");
    expect(posCam?.category).toBe("cam_positive");
    if (posCam) {
      const res = await exportPartToStl(posCam);
      expect(res.watertight).toBe(true);
      expect(res.volumeMm3).toBeGreaterThan(0);
    }
  });

  it("esporta STL watertight per gli elementi meccanici di tutti i 4 benchmark", async () => {
    const benchmarks = [
      "benchmark_koi_wave.automa.json",
      "benchmark_dino_walk.automa.json",
      "benchmark_hand_crank_bird.automa.json",
      "benchmark_woodpecker.automa.json",
    ];
    for (const name of benchmarks) {
      const ir = buildFabricationIR(analyzeProject(loadFixture(name)));
      const firstPart = ir.parts.find((p) => p.category === "cam" || p.category === "panel");
      expect(firstPart, name).toBeDefined();
      if (!firstPart) continue;
      const res = await exportPartToStl(firstPart);
      expect(res.watertight, `${name}:${firstPart.id}`).toBe(true);
      expect(res.volumeMm3, `${name}:${firstPart.id}`).toBeGreaterThan(0);
    }
  });
});
