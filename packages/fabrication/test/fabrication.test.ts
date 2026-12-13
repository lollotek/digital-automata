import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, camPositiveTrack2D, type RadialCam } from "@da/core";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import {
  applyCalibrationToTolerances,
  buildCalibrationTestIR,
  buildFabricationIR,
  buildMountPanelsIR,
  bushingSpec,
  exportPartToDxf,
  exportPartToStl,
  exportPartToSvg,
  exportSheetToDxf,
  exportSheetToSvg,
  fingerJointLayout,
  IR_VERSION,
  mountFaceSpecs,
  partBounds2D,
  type V2,
} from "../src/index";

/** Punto dentro un poligono chiuso (ray casting). */
function insidePolygon(poly: readonly V2[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i] as V2;
    const [xj, yj] = poly[j] as V2;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

function loadFixture(name: string): Automa {
  return JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as Automa;
}

describe("core M5: cerchio di piede vs albero e camma a canale (positive)", () => {
  it("segnala gear_root_hits_shaft (errore) e gear_root_margin_thin (avviso)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const errDoc = structuredClone(doc);
    if (errDoc.shafts[0]) errDoc.shafts[0].diameter = 20;
    const rErr = analyzeProject(errDoc);
    expect(
      rErr.issues.some((i) => i.code === "gear_root_hits_shaft" && i.severity === "error"),
    ).toBe(true);

    const warnDoc = structuredClone(doc);
    if (warnDoc.shafts[0]) warnDoc.shafts[0].diameter = 17;
    const rWarn = analyzeProject(warnDoc);
    expect(
      rWarn.issues.some((i) => i.code === "gear_root_margin_thin" && i.severity === "warning"),
    ).toBe(true);
  });

  it("camPositiveTrack2D applica il gioco radiale per lato e rifiuta cedenti non-roller", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const cam = structuredClone(doc.mechanisms[0]) as RadialCam;
    cam.follower.return = "positive";
    const track = camPositiveTrack2D(cam, { clearanceMm: 0.2, wallThicknessMm: 4, samples: 120 });
    expect(track.innerTrack.length).toBeGreaterThan(30);
    expect(track.outerTrack.length).toBeGreaterThan(30);
    expect(track.outerDisk.length).toBeGreaterThan(30);
    // Gioco radiale per lato: r_roller (3) + clearance (0.2) = 3.2 mm
    expect(track.halfTrackWidthMm).toBeCloseTo(3.2, 4);

    // Cedente non-roller con ritorno positivo → errore in core e RangeError in camPositiveTrack2D
    const knifeDoc = structuredClone(doc);
    if (knifeDoc.mechanisms[0]?.kind === "radial_cam") {
      knifeDoc.mechanisms[0].follower = {
        motion: "translating",
        contact: "knife",
        direction: [0, 1],
        offset: 0,
        return: "positive",
      };
      if (knifeDoc.mechanisms[0].phases[2]) knifeDoc.mechanisms[0].phases[2].law = "cycloidal";
    }
    const rKnife = analyzeProject(knifeDoc);
    expect(rKnife.issues.some((i) => i.code === "cam_positive_requires_roller")).toBe(true);
    expect(() => camPositiveTrack2D(knifeDoc.mechanisms[0] as RadialCam)).toThrow(RangeError);
    // L'IR registra un avviso esplicito anziché ingoiare l'errore
    const irKnife = buildFabricationIR(rKnife);
    expect(irKnife.warnings.some((w) => w.includes("cam_head"))).toBe(true);
  });
});

describe("pannelli a incastro, exit_ports orientati e dime di foratura", () => {
  it("tutti e 6 i pannelli rispettano le dimensioni esterne nominali (sx × sy × sz) e hanno incastri complementari", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const [sx, sy, sz] = doc.mount.size; // 180 × 110 × 70
    const panels = buildMountPanelsIR(doc);
    expect(panels).toHaveLength(6);
    const byId = new Map(panels.map((p) => [p.id, p]));

    const expectedDims: Record<string, [number, number]> = {
      panel_bottom: [sx, sy],
      panel_top: [sx, sy],
      panel_front: [sx, sz],
      panel_back: [sx, sz],
      panel_left: [sy, sz],
      panel_right: [sy, sz],
    };

    for (const [id, [ew, eh]] of Object.entries(expectedDims)) {
      const p = byId.get(id);
      expect(p, id).toBeDefined();
      if (!p) continue;
      const b = partBounds2D(p);
      // Nessun pannello deve sporgere oltre le dimensioni nominali del supporto (es. mai 190 su 180)
      expect(b.maxX - b.minX, `${id} width`).toBeCloseTo(ew, 3);
      expect(b.maxY - b.minY, `${id} height`).toBeCloseTo(eh, 3);
      // Anche destro e sinistro hanno denti a incastro (ben oltre i 4 vertici di un rettangolo)
      expect(p.outer.length, `${id} finger joints`).toBeGreaterThan(16);
    }

    // Verifica che tutti gli spigoli condivisi abbiano lo stesso numero di denti e passo
    const t = doc.mount.panels?.thickness ?? 5;
    const fw = doc.mount.panels?.finger_width ?? 12;
    expect(fingerJointLayout(sx, t, fw).count % 2).toBe(1);
    expect(fingerJointLayout(sy, t, fw).count % 2).toBe(1);
    expect(fingerJointLayout(sz, t, fw).count % 2).toBe(1);
  });

  it("i 6 pannelli assemblati riempiono il guscio senza sovrapposizioni né vuoti (gioco 0)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    doc.tolerances.global.panel_slot_clearance = 0;
    const t = doc.mount.panels?.thickness ?? 5;
    const panels = new Map(buildMountPanelsIR(doc).map((p) => [p.id, p]));
    const faces = mountFaceSpecs(doc);
    const [sx, sy, sz] = doc.mount.size;
    const zMin = doc.mount.kind === "pedestal" ? 0 : -sz / 2;
    const yMin = doc.mount.kind === "pedestal" ? -sy / 2 : 0;

    // Campionamento deterministico del guscio di spessore `t` (angoli, spigoli e facce)
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let checked = 0;
    for (let k = 0; k < 20000; k++) {
      const p: [number, number, number] = [
        -sx / 2 + rnd() * sx,
        yMin + rnd() * sy,
        zMin + rnd() * sz,
      ];
      // Solo punti nel guscio: entro `t` da almeno una faccia esterna
      const inShell =
        p[0] < -sx / 2 + t ||
        p[0] > sx / 2 - t ||
        p[1] < yMin + t ||
        p[1] > yMin + sy - t ||
        p[2] < zMin + t ||
        p[2] > zMin + sz - t;
      if (!inShell) continue;
      const owners: string[] = [];
      for (const f of faces) {
        const [dx, dy, dz] = [
          p[0] - f.centerWorld[0],
          p[1] - f.centerWorld[1],
          p[2] - f.centerWorld[2],
        ];
        const dot = (a: readonly [number, number, number]) => a[0] * dx + a[1] * dy + a[2] * dz;
        const depth = -dot(f.normalWorld); // 0 sulla faccia esterna, t sulla faccia interna
        if (depth < 0 || depth > t) continue;
        const outer = panels.get(f.id)?.outer ?? [];
        if (insidePolygon(outer, dot(f.uWorld), dot(f.vWorld))) owners.push(f.id);
      }
      expect(owners.length, `punto ${p.map((v) => v.toFixed(2)).join(", ")}: ${owners}`).toBe(1);
      checked++;
    }
    expect(checked).toBeGreaterThan(3000);
  });

  it("proietta correttamente exit_ports inclinati (cilindro → ellisse, box → terna locale)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    doc.mount.exit_ports = [
      {
        id: "port_tilted_cyl",
        mode: "boolean_subtract",
        shape: "cylinder",
        radius: 4.0,
        length: 20.0,
        position: [0.0, 0.0, 70.0],
        axis: [0.0, 1.0, 1.0], // 45° rispetto alla normale +Z del pannello superiore
      },
      {
        id: "port_local_box",
        mode: "boolean_subtract",
        shape: "box",
        size: [20.0, 10.0, 14.0], // u=X (20), v=-Z (10), w=Y (14) con axis=[0,1,0]
        position: [0.0, -55.0, 35.0],
        axis: [0.0, 1.0, 0.0],
      },
    ];
    const panels = buildMountPanelsIR(doc);
    const top = panels.find((p) => p.id === "panel_top");
    const front = panels.find((p) => p.id === "panel_front");
    expect(top?.holes).toHaveLength(1);
    expect(front?.holes).toHaveLength(1);

    // Cilindro a 45° sul top: semiasse X = 4 (diametro 8), semiasse Y = 4·√2 (diametro ≈ 11,31)
    const cylHole = top?.holes[0] ?? [];
    const xs = cylHole.map((p) => p[0]);
    const ys = cylHole.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(8.0, 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(8.0 * Math.SQRT2, 1);

    // Box sul pannello front (u=X, v=Z): wPort=Y → basis.u=X (20), basis.v=-Z (10)
    const boxHole = front?.holes[0] ?? [];
    const bxs = boxHole.map((p) => p[0]);
    const bys = boxHole.map((p) => p[1]);
    expect(Math.max(...bxs) - Math.min(...bxs)).toBeCloseTo(20.0, 2);
    expect(Math.max(...bys) - Math.min(...bys)).toBeCloseTo(10.0, 2);
  });
});

describe("packages/fabrication: IR completo, meccanismi, coniche, calibrazione, SVG/DXF/STL", () => {
  const allFixtures = [
    "pedestal_head_and_leg.automa.json",
    "wall_bevel_and_linkages.automa.json",
    "woodpecker_cam_wave_rack.automa.json",
    "benchmark_koi_wave.automa.json",
    "benchmark_dino_walk.automa.json",
    "benchmark_hand_crank_bird.automa.json",
    "benchmark_woodpecker.automa.json",
  ];

  it("costruisce un IR valido, deterministico e senza warning per tutti i 7 fixture", () => {
    for (const name of allFixtures) {
      const report = analyzeProject(loadFixture(name));
      expect(report.valid, name).toBe(true);
      const ir1 = buildFabricationIR(report);
      const ir2 = buildFabricationIR(report);
      expect(ir1.ir_version).toBe(IR_VERSION);
      expect(ir1.warnings, name).toEqual([]);
      expect(ir1.parts.length).toBeGreaterThan(0);
      expect(ir1.parts.map((p) => p.params_hash)).toEqual(ir2.parts.map((p) => p.params_hash));
    }
  });

  it("include link meccanici (Koi/Dino), parametri coniche (wall) e dime di foratura nell'IR", () => {
    const koiIr = buildFabricationIR(analyzeProject(loadFixture("benchmark_koi_wave.automa.json")));
    expect(koiIr.parts.some((p) => p.id === "koi_stage_head_crank" && p.category === "link")).toBe(
      true,
    );
    expect(koiIr.parts.some((p) => p.id === "koi_stage_head_rod" && p.category === "link")).toBe(
      true,
    );
    expect(koiIr.parts.some((p) => p.category === "template")).toBe(true);

    const dinoIr = buildFabricationIR(
      analyzeProject(loadFixture("benchmark_dino_walk.automa.json")),
    );
    expect(dinoIr.parts.some((p) => p.id === "leg_left_coupler" && p.category === "link")).toBe(
      true,
    );

    const wallIr = buildFabricationIR(
      analyzeProject(loadFixture("wall_bevel_and_linkages.automa.json")),
    );
    const bevel = wallIr.parts.find((p) => p.id === "bevel_in_to_vert_driver");
    expect(bevel?.category).toBe("bevel_gear");
    expect(bevel?.bevel_params?.teeth).toBe(16);
    expect(bevel?.bevel_params?.mating_teeth).toBe(24);
    expect(bevel?.bevel_params?.d_flat_depth_mm).toBeCloseTo(0.6, 5);

    const pedIr = buildFabricationIR(
      analyzeProject(loadFixture("pedestal_head_and_leg.automa.json")),
    );
    const driverGear = pedIr.parts.find((p) => p.id === "gear_main_to_cam_driver");
    expect(driverGear?.operations.some((op) => op.kind === "boss")).toBe(true);
    const bushing = pedIr.parts.find((p) => p.id === "bushing_shaft_main");
    expect(bushing?.category).toBe("bushing");
    expect(bushing?.operations.some((op) => op.kind === "boss")).toBe(true);
  });

  it("le dime di foratura accolgono le boccole: foro = manicotto + press_fit, manicotto = parete", () => {
    const doc = loadFixture("benchmark_koi_wave.automa.json");
    const ir = buildFabricationIR(analyzeProject(doc));
    const shaft = doc.shafts.find((s) => s.id === "shaft_main");
    if (!shaft || !doc.mount.panels) throw new Error("fixture senza shaft_main o pannelli");
    const spec = bushingSpec(doc, shaft);
    const pressFit = doc.tolerances.global.press_fit_radial;

    // Parte boccola: foro di scorrimento, manicotto e flangia coerenti con `bushingSpec`
    const bushing = ir.parts.find((p) => p.id === "bushing_shaft_main");
    expect(bushing?.thickness_mm).toBeCloseTo(doc.mount.panels.thickness + spec.flangeHeight, 6);
    const radiusOf = (pts: readonly (readonly [number, number])[]) => {
      const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
      const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      return Math.max(...pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy)));
    };
    expect(radiusOf(bushing?.outer ?? [])).toBeCloseTo(spec.outerRadius, 6);
    expect(radiusOf(bushing?.holes[0] ?? [])).toBeCloseTo(spec.boreRadius, 6);
    expect(spec.sleeveLength).toBe(doc.mount.panels.thickness);

    // Dima: il foro dell'albero è quello della boccola (manicotto + interferenza), non dell'albero
    const templates = ir.parts.filter(
      (p) =>
        p.category === "template" &&
        p.operations.some((op) => op.kind === "marker_emboss" && op.label === "shaft_main"),
    );
    expect(templates.length).toBeGreaterThan(0);
    for (const t of templates) {
      const radii = t.holes.map(radiusOf);
      expect(radii.some((r) => Math.abs(r - (spec.outerRadius + pressFit)) < 1e-6)).toBe(true);
      expect(radii.some((r) => Math.abs(r - spec.boreRadius) < 1e-6)).toBe(false);
    }
  });

  it("applyCalibrationToTolerances supporta sia tolerances.global sia overrides per elemento", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    if (doc.calibration_tests[0]?.parameters[0]) {
      doc.calibration_tests[0].parameters[0].selected = 0.25;
    }
    const overridesBefore = structuredClone(doc.tolerances.overrides);
    const { doc: updatedGlobal, updated: changesGlobal } = applyCalibrationToTolerances(
      doc,
      "test_sheet_01",
    );
    expect(changesGlobal.length).toBe(2);
    expect(updatedGlobal.tolerances.global.running_clearance_radial).toBe(0.25);
    expect(updatedGlobal.tolerances.overrides).toEqual(overridesBefore);
    expect(updatedGlobal.calibration_tests[0]?.applied_to_global).toBe(true);

    // Applicazione come override su elemento specifico (non tocca tolerances.global)
    const { doc: updatedOv } = applyCalibrationToTolerances(doc, "test_sheet_01", {
      target_id: "shaft_main",
      joint_type: "running_fit",
    });
    expect(updatedOv.tolerances.global.running_clearance_radial).toBe(0.2);
    const ov = updatedOv.tolerances.overrides.find(
      (o) => o.target_id === "shaft_main" && o.joint_type === "running_fit",
    );
    expect(ov?.running_clearance_radial).toBe(0.25);
    // `panel_slot_clearance` non riguarda un `running_fit`: non finisce nell'override
    expect(ov?.panel_slot_clearance).toBeUndefined();

    const { updated: noneUpdated, skipped } = applyCalibrationToTolerances(doc, "test_sheet_01", {
      target_id: "gear_main_to_cam",
      joint_type: "gear_mesh",
    });
    expect(noneUpdated).toEqual([]);
    expect(skipped).toEqual(["running_clearance_radial", "panel_slot_clearance"]);
  });

  it("leva asolata e glifo di Scott hanno l'asola per il perno di manovella", () => {
    const ir = buildFabricationIR(
      analyzeProject(loadFixture("wall_bevel_and_linkages.automa.json")),
    );
    const doc = loadFixture("wall_bevel_and_linkages.automa.json");
    const lever = doc.mechanisms.find((m) => m.kind === "slotted_lever");
    const yoke = doc.mechanisms.find((m) => m.kind === "scotch_yoke");
    expect(lever && yoke).toBeTruthy();
    if (lever?.kind !== "slotted_lever" || yoke?.kind !== "scotch_yoke") return;

    const leverPart = ir.parts.find((p) => p.id === `${lever.id}_lever`);
    expect(leverPart?.holes).toHaveLength(2);
    const slot = leverPart?.holes[1] ?? [];
    const sxs = slot.map((p) => p[0]);
    const pivotDist = Math.hypot(lever.lever_pivot[0], lever.lever_pivot[1]);
    // L'asola copre tutta la corsa del perno: |pivot| ± r
    expect(Math.min(...sxs)).toBeLessThan(pivotDist - lever.crank);
    expect(Math.max(...sxs)).toBeGreaterThan(pivotDist + lever.crank);

    const yokePart = ir.parts.find((p) => p.id === `${yoke.id}_yoke`);
    const ySlot = yokePart?.holes[0] ?? [];
    const yxs = ySlot.map((p) => p[0]);
    expect(Math.max(...yxs) - Math.min(...yxs)).toBeGreaterThan(2 * yoke.crank_radius + 3);
  });

  it("avvisa se gli stadi di un'onda cadono sul piatto a D (sfasamento non ottenibile)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const wave = doc.mechanisms.find((m) => m.kind === "multi_phase_wave");
    expect(wave).toBeDefined();
    if (!wave) return;
    wave.enabled = true; // nel fixture l'onda è disattivata
    wave.axial_position = 0; // dentro lo span [-40, 100] di `dflat_main`
    const ir = buildFabricationIR(analyzeProject(doc));
    expect(ir.warnings.some((w) => w.includes(wave.id) && w.includes("piatto a D"))).toBe(true);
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
    expect(svg).toContain("viewBox=");

    const sheetSvg = exportSheetToSvg(ir.parts);
    expect(sheetSvg).toContain('id="panel_top"');
    expect(sheetSvg).toContain('id="dima_left"');

    const dxf = exportPartToDxf(gear);
    expect(dxf).toContain("CUT_OUTER");
    expect(dxf).toContain("CUT_INNER");
    expect(dxf).toContain("LWPOLYLINE");
    expect(dxf).toContain("EOF");

    const sheetDxf = exportSheetToDxf(ir.parts);
    expect(sheetDxf).toContain("ENGRAVE");
    expect(sheetDxf).toContain("EOF");
  });

  it("esporta STL binari watertight (manifold-3d): ingranaggi, camme, albero con d_flat parziale, pannelli, link e provino con testo", async () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const ir = buildFabricationIR(analyzeProject(doc));

    const targets = [
      "gear_main_to_cam_driver",
      "gear_main_to_cam_driven",
      "cam_head",
      "leg_4bar_coupler",
      "shaft_main",
      "panel_top",
      "panel_left",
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

    // Verifica che il d_flat su `shaft_main` (span [-40, 100] su [-100, 100]) sia parziale e non su tutto l'albero:
    // volume cilindrico pieno = π·4²·200 ≈ 10053 mm³; d_flat parziale (140 mm) toglie meno di un d_flat completo (200 mm)
    const shaftPart = ir.parts.find((p) => p.id === "shaft_main");
    if (shaftPart) {
      const res = await exportPartToStl(shaftPart);
      expect(res.volumeMm3).toBeLessThan(10000);
      expect(res.volumeMm3).toBeGreaterThan(9300);
    }

    // Camma desmodromica `return: "positive"` con tasca a canale
    const posDoc = structuredClone(doc);
    if (posDoc.mechanisms[0]?.kind === "radial_cam") {
      posDoc.mechanisms[0].follower.return = "positive";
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

  it("esporta STL watertight per i meccanismi (link/camme) di tutti i 4 benchmark", async () => {
    const benchmarkChecks: [string, string][] = [
      ["benchmark_koi_wave.automa.json", "koi_stage_head_rod"],
      ["benchmark_dino_walk.automa.json", "leg_left_coupler"],
      ["benchmark_hand_crank_bird.automa.json", "wing_left_rocker"],
      ["benchmark_woodpecker.automa.json", "cam_woodpecker"],
    ];
    for (const [name, partId] of benchmarkChecks) {
      const ir = buildFabricationIR(analyzeProject(loadFixture(name)));
      const part = ir.parts.find((p) => p.id === partId);
      expect(part, `${name}:${partId}`).toBeDefined();
      if (!part) continue;
      const res = await exportPartToStl(part);
      expect(res.watertight, `${name}:${partId}`).toBe(true);
      expect(res.volumeMm3, `${name}:${partId}`).toBeGreaterThan(0);
    }
  });

  it("M10: esporta STL watertight per albero a gomiti stampato (crankshaft_wire_walker)", async () => {
    const ir = buildFabricationIR(
      analyzeProject(loadFixture("crankshaft_wire_walker.automa.json")),
    );
    expect(ir.ir_version).toBe(3);
    const crank = ir.parts.find((p) => p.id === "shaft_crank");
    expect(crank?.category).toBe("shaft");
    expect(crank?.crank_params?.throws).toHaveLength(2);
    if (!crank) return;
    const res = await exportPartToStl(crank);
    expect(res.watertight).toBe(true);
    expect(res.volumeMm3).toBeGreaterThan(3000);
  });
});
