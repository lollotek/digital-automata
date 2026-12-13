import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, cross, dot, type RigidFrame3D } from "@da/core";
import { describe, expect, it } from "vitest";
import { BLENDER_MANIFEST_VERSION, buildBlenderManifest, buildFabricationIR } from "../src/index";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

function loadFixture(name: string) {
  const raw = JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as unknown;
  return analyzeProject(raw);
}

function assertOrthonormalRightHanded(frame: RigidFrame3D) {
  expect(dot(frame.u, frame.u)).toBeCloseTo(1, 4);
  expect(dot(frame.v, frame.v)).toBeCloseTo(1, 4);
  expect(dot(frame.w, frame.w)).toBeCloseTo(1, 4);
  expect(dot(frame.u, frame.v)).toBeCloseTo(0, 4);
  expect(dot(frame.u, frame.w)).toBeCloseTo(0, 4);
  expect(dot(frame.v, frame.w)).toBeCloseTo(0, 4);
  const det = dot(cross(frame.u, frame.v), frame.w);
  expect(det).toBeCloseTo(1, 4);
}

describe("M8: buildBlenderManifest", () => {
  it("genera un manifest completo per pedestal_head_and_leg con oggetti, controlli, driver e pose D017", () => {
    const report = loadFixture("pedestal_head_and_leg.automa.json");
    expect(report.valid).toBe(true);
    const ir = buildFabricationIR(report);
    const manifest = buildBlenderManifest(report, ir);

    expect(manifest.blender_manifest_version).toBe(BLENDER_MANIFEST_VERSION);
    expect(manifest.project_name).toBe("pedestal_head_and_leg");
    expect(manifest.units).toBe("mm");
    expect(manifest.machine_period_deg).toBe(720);

    // Oggetti principali
    const byId = new Map(manifest.objects.map((o) => [o.automa_id, o]));
    expect(byId.get("gear_main_to_cam_driver")?.role).toBe("mechanical");
    expect(byId.get("gear_main_to_cam_driven")?.role).toBe("mechanical");
    expect(byId.get("cam_head")?.role).toBe("mechanical");
    expect(byId.get("part_head")?.role).toBe("shell");
    expect(byId.get("part_head")?.blender?.split).toBe(true);
    expect(byId.get("part_pedestal_shell")?.role).toBe("shell");
    expect(byId.get("shaft_main")?.driver?.ratio).toBe(-1);
    expect(byId.get("gear_main_to_cam_driven")?.driver?.ratio).toBeCloseTo(0.5, 6);

    // Oggetti di controllo bloccati (D009)
    const ctrlById = new Map(manifest.controls.map((c) => [c.automa_id, c]));
    expect(ctrlById.get("ctrl_safe_zone")?.locked_by_default).toBe(true);
    expect(ctrlById.get("ctrl_shaft_shaft_main")?.control_kind).toBe("shaft_axis");
    expect(ctrlById.get("ctrl_shaft_shaft_cam")?.control_kind).toBe("shaft_axis");
    expect(ctrlById.get("ctrl_pivot_leg_4bar")?.control_kind).toBe("ground_pivot");
    expect(ctrlById.get("ctrl_attach_part_head")?.control_kind).toBe("attach_frame");
    expect(ctrlById.get("ctrl_exit_port_port_follower_rod")?.control_kind).toBe("exit_port");

    // Tutte le terne rigide devono essere ortonormali destrorse
    for (const obj of manifest.objects) assertOrthonormalRightHanded(obj.frame);
    for (const ctrl of manifest.controls) assertOrthonormalRightHanded(ctrl.frame);

    // Determinismo del params_hash
    const manifest2 = buildBlenderManifest(report, ir);
    expect(manifest2).toEqual(manifest);
  });

  it("copre ruote coniche 3D (wall_bevel_and_linkages) e tutti i benchmark senza errori", () => {
    const names = [
      "wall_bevel_and_linkages.automa.json",
      "benchmark_koi_wave.automa.json",
      "benchmark_dino_walk.automa.json",
      "benchmark_hand_crank_bird.automa.json",
      "benchmark_woodpecker.automa.json",
    ];
    for (const name of names) {
      const report = loadFixture(name);
      expect(report.valid, name).toBe(true);
      const manifest = buildBlenderManifest(report);
      expect(manifest.objects.length, name).toBeGreaterThan(0);
      expect(manifest.controls.length, name).toBeGreaterThan(0);
      for (const obj of manifest.objects) assertOrthonormalRightHanded(obj.frame);
    }

    const bevelManifest = buildBlenderManifest(loadFixture("wall_bevel_and_linkages.automa.json"));
    const bevels = bevelManifest.objects.filter((o) => o.category === "bevel_gear");
    expect(bevels.length).toBe(2);
    expect(bevels[0]?.mesh_file).toMatch(/^meshes\/.*\.stl$/);
  });

  it("evidenzia variazioni mirate tra pedestal_head_and_leg e la variante reimport (18/36 → 18/30)", () => {
    const m1 = buildBlenderManifest(loadFixture("pedestal_head_and_leg.automa.json"));
    const m2 = buildBlenderManifest(loadFixture("pedestal_head_and_leg_reimport.automa.json"));

    expect(m1.project_name).toBe(m2.project_name);
    const tx1 = m1.transmissions.find((t) => t.id === "gear_main_to_cam");
    const tx2 = m2.transmissions.find((t) => t.id === "gear_main_to_cam");
    expect(tx1?.teeth_driven).toBe(36);
    expect(tx2?.teeth_driven).toBe(30);
    expect(tx1?.center_distance_mm).toBeCloseTo(33.75, 2);
    expect(tx2?.center_distance_mm).toBeCloseTo(30.0, 2);

    const leg1 = m1.objects.find((o) => o.automa_id === "leg_4bar_crank");
    const leg2 = m2.objects.find((o) => o.automa_id === "leg_4bar_crank");
    expect(leg1?.params_hash).toBe(leg2?.params_hash);
  });

  it("posiziona il pivot dei dischi eccentrici sull'asse dell'albero con local_mesh_offset = +e (PR #33 #3)", () => {
    const raw = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "pedestal_head_and_leg.automa.json"), "utf8"),
    ) as { mechanisms: Array<{ id: string; enabled: boolean }> };
    // Attiva `tail_wave` (multi_phase_wave con stage `eccentric`, eccentricity = 4.0)
    const wave = raw.mechanisms.find((m) => m.id === "tail_wave");
    expect(wave).toBeDefined();
    if (wave) wave.enabled = true;

    const report = analyzeProject(raw);
    const manifest = buildBlenderManifest(report);
    const seg0 = manifest.objects.find((o) => o.automa_id === "tail_wave_seg0_disc");
    expect(seg0).toBeDefined();
    // Pivot sull'asse di `shaft_main` ([0, -15, 20] + [-60, 0, 0] = [-60, -15, 20])
    expect(seg0?.frame.origin[0]).toBeCloseTo(-60, 4);
    expect(seg0?.frame.origin[1]).toBeCloseTo(-15, 4);
    expect(seg0?.frame.origin[2]).toBeCloseTo(20, 4);
    // Offset locale lungo +X pari a eccentricity (4.0 mm) così il foro sta sul pivot dell'albero
    expect(seg0?.local_mesh_offset[0]).toBeCloseTo(4.0, 4);
    expect(seg0?.local_mesh_offset[1]).toBeCloseTo(0, 4);
  });
});

describe("manifest Blender: alberi oscillanti e meccanismi figli (M10, D019)", () => {
  it("anima con pose campionate gli organi su alberi oscillanti e dei meccanismi figli", () => {
    const osc = buildBlenderManifest(loadFixture("oscillating_rack_and_chain.automa.json"));
    const pinion = osc.objects.find((o) => o.automa_id === "rack_alt_pinion");
    expect(pinion?.driver).toBeUndefined();
    expect(pinion?.animation?.kind).toBe("sampled_frames");
    const oscShaft = osc.objects.find((o) => o.automa_id === "shaft_osc");
    expect(oscShaft?.driver).toBeUndefined();
    expect(oscShaft?.animation?.kind).toBe("sampled_frames");
    // L'albero continuo conserva il driver lineare.
    expect(osc.objects.find((o) => o.automa_id === "shaft_main")?.driver?.kind).toBe(
      "shaft_rotation",
    );

    const koi = buildBlenderManifest(loadFixture("articulated_koi_spine.automa.json"));
    const childCrank = koi.objects.find((o) => o.automa_id === "spine_seg_1_crank");
    expect(childCrank?.driver).toBeUndefined();
    expect(childCrank?.animation?.kind).toBe("sampled_frames");
    expect(koi.objects.find((o) => o.automa_id === "spine_base_crank")?.driver?.kind).toBe(
      "shaft_rotation",
    );
  });
});
