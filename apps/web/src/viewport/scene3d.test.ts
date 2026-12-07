import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "@da/core";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import { handleAnalysisRequest } from "../project/analysis.worker";
import { buildScene3D, createScene3DCache, sceneBounds3D } from "./scene3d";

const loadFixture = (name: string): Automa =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url)), "utf8"),
  ) as Automa;

describe("scene3d (scene graph 3D puro + D017)", () => {
  it("costruisce tutti i componenti dei 6 fixture (inclusi i 3 benchmark M3) con bounds finiti", () => {
    for (const file of [
      "pedestal_head_and_leg.automa.json",
      "wall_bevel_and_linkages.automa.json",
      "woodpecker_cam_wave_rack.automa.json",
      "benchmark_koi_wave.automa.json",
      "benchmark_dino_walk.automa.json",
      "benchmark_hand_crank_bird.automa.json",
    ]) {
      const report = analyzeProject(loadFixture(file));
      expect(report.valid, file).toBe(true);
      expect(report.issues, file).toEqual([]);
      const items = buildScene3D(report, 90);
      expect(items.length, file).toBeGreaterThan(5);
      const bounds = sceneBounds3D(items);
      expect(bounds.radius, file).toBeGreaterThan(10);
      expect(bounds.center.every(Number.isFinite), file).toBe(true);
    }
  });

  it("benchmark_koi_wave costruisce 5 stadi eccentrici e le parti del pesce", () => {
    const koi = analyzeProject(loadFixture("benchmark_koi_wave.automa.json"));
    const items = buildScene3D(koi, 45);
    expect(items.filter((i) => i.key.startsWith("mech:koi_body_wave:s"))).toHaveLength(5);
    expect(items.some((i) => i.key === "part:part_koi_head")).toBe(true);
    expect(items.some((i) => i.key === "part:part_koi_tail")).toBe(true);
  });

  it("bevel_pair_90 produce due tronchi di cono (`frustum`) e multi_phase_wave tutti i segmenti", () => {
    const wall = analyzeProject(loadFixture("wall_bevel_and_linkages.automa.json"));
    const wallItems = buildScene3D(wall, 0);
    const frustums = wallItems.filter((i) => i.geometry.type === "frustum");
    expect(frustums).toHaveLength(2);

    const wp = analyzeProject(loadFixture("woodpecker_cam_wave_rack.automa.json"));
    const wpItems = buildScene3D(wp, 45);
    expect(wpItems.filter((i) => i.key.startsWith("mech:crest_wave:s"))).toHaveLength(8); // 4 stadi × (crank + yoke)
    expect(wpItems.some((i) => i.key === "tx:rack_slide:rack")).toBe(true);
    expect(wpItems.some((i) => i.key === "tx:rack_slide:pinion")).toBe(true);
  });

  it("lo slider esploso sposta i componenti e aumenta l'ingombro senza modificare il progetto", () => {
    const report = analyzeProject(loadFixture("pedestal_head_and_leg.automa.json"));
    const assembled = buildScene3D(report, 0, { explode: 0 });
    const exploded = buildScene3D(report, 0, { explode: 1 });
    expect(exploded.length).toBe(assembled.length);
    const head0 = assembled.find((i) => i.key === "part:part_head");
    const head1 = exploded.find((i) => i.key === "part:part_head");
    expect(head0 && head1).toBeDefined();
    if (head0 && head1) {
      const dist = Math.hypot(
        head1.frame.origin[0] - head0.frame.origin[0],
        head1.frame.origin[1] - head0.frame.origin[1],
        head1.frame.origin[2] - head0.frame.origin[2],
      );
      expect(dist).toBeGreaterThan(20);
    }
  });

  it("geometryKey resta invariata al variare di θ (nessuna ricostruzione BufferGeometry in scrub)", () => {
    const report = analyzeProject(loadFixture("pedestal_head_and_leg.automa.json"));
    const cache = createScene3DCache(report);
    const at0 = buildScene3D(report, 0, {}, cache);
    const at90 = buildScene3D(report, 90, {}, cache);
    const at180 = buildScene3D(report, 180, {}, cache);
    expect(at90.map((i) => [i.key, i.geometryKey])).toEqual(at0.map((i) => [i.key, i.geometryKey]));
    expect(at180.map((i) => [i.key, i.geometryKey])).toEqual(
      at0.map((i) => [i.key, i.geometryKey]),
    );
  });
});

describe("analysis.worker", () => {
  it("handleAnalysisRequest restituisce lo stesso id e un report valido", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const res = handleAnalysisRequest({ id: 42, doc, options: {} });
    expect(res.id).toBe(42);
    expect(res.report.valid).toBe(true);
    expect(res.report.derived?.machine_period_deg).toBe(720);
  });
});
