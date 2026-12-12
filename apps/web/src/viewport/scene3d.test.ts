import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeProject, DEFAULT_LAYER_STEP_MM } from "@da/core";
import { buildBlenderManifest } from "@da/fabrication";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import { handleAnalysisRequest } from "../project/analysis.worker";
import {
  buildScene3D,
  createScene3DCache,
  curvedSilhouetteLocalSegments,
  fitView,
  fitZoom,
  HOME_FIT_MARGIN,
  type SceneItem3D,
  sceneBounds3D,
} from "./scene3d";

const loadFixture = (name: string): Automa =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url)), "utf8"),
  ) as Automa;

describe("scene3d (scene graph 3D puro + D017)", () => {
  it("costruisce tutti i componenti dei 7 fixture (inclusi i benchmark) con bounds finiti", () => {
    for (const file of [
      "pedestal_head_and_leg.automa.json",
      "wall_bevel_and_linkages.automa.json",
      "woodpecker_cam_wave_rack.automa.json",
      "benchmark_woodpecker.automa.json",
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

  it("benchmark_koi_wave costruisce 3 stadi slider_crank e le 3 parti del pesce", () => {
    const koi = analyzeProject(loadFixture("benchmark_koi_wave.automa.json"));
    const items = buildScene3D(koi, 45);
    expect(items.some((i) => i.key === "mech:koi_stage_head:slider")).toBe(true);
    expect(items.some((i) => i.key === "mech:koi_stage_body:slider")).toBe(true);
    expect(items.some((i) => i.key === "mech:koi_stage_tail:slider")).toBe(true);
    expect(items.some((i) => i.key === "part:part_koi_head")).toBe(true);
    expect(items.some((i) => i.key === "part:part_koi_body")).toBe(true);
    expect(items.some((i) => i.key === "part:part_koi_tail")).toBe(true);
  });

  it("bevel_pair_90 produce due tronchi di cono (`frustum`) e multi_phase_wave tutti i segmenti", () => {
    const wall = analyzeProject(loadFixture("wall_bevel_and_linkages.automa.json"));
    const wallItems = buildScene3D(wall, 0);
    const frustums = wallItems.filter((i) => i.geometry.type === "frustum");
    expect(frustums).toHaveLength(2);

    const wp = analyzeProject(loadFixture("woodpecker_cam_wave_rack.automa.json"));
    const wpItems = buildScene3D(wp, 45);
    expect(wpItems.filter((i) => i.key.startsWith("mech:crest_wave:s"))).toHaveLength(12); // 4 stadi × (crank + yoke + guide)
    expect(wpItems.some((i) => i.key === "mech:cam_beak:pivot")).toBe(true);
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

  it("i livelli `layer` spostano meccanismo e parti collegate lungo l'asse di layer × 5 mm", () => {
    const base = loadFixture("pedestal_head_and_leg.automa.json");
    const shifted = structuredClone(base);
    const leg = shifted.mechanisms.find((m) => m.id === "leg_4bar");
    expect(leg).toBeDefined();
    if (leg && leg.kind === "four_bar") leg.layer = 2;

    const items0 = buildScene3D(analyzeProject(base), 45);
    const items2 = buildScene3D(analyzeProject(shifted), 45);
    const crank0 = items0.find((i) => i.key === "mech:leg_4bar:crank");
    const crank2 = items2.find((i) => i.key === "mech:leg_4bar:crank");
    const part0 = items0.find((i) => i.key === "part:part_leg");
    const part2 = items2.find((i) => i.key === "part:part_leg");
    expect(crank0 && crank2 && part0 && part2).toBeDefined();
    if (crank0 && crank2 && part0 && part2) {
      // shaft_main ha asse +X: layer = 2 sposta di +2 × 5 mm = +10 mm su X
      expect(crank2.frame.origin[0] - crank0.frame.origin[0]).toBeCloseTo(
        2 * DEFAULT_LAYER_STEP_MM,
        6,
      );
      expect(part2.frame.origin[0] - part0.frame.origin[0]).toBeCloseTo(
        2 * DEFAULT_LAYER_STEP_MM,
        6,
      );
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

  it("calcola le due generatrici di silhouette ortografica per cilindri e tronchi di cono", () => {
    const idFrame = {
      origin: [0, 0, 0] as const,
      u: [1, 0, 0] as const,
      v: [0, 1, 0] as const,
      w: [0, 0, 1] as const,
    };

    // Cilindro visto lungo +X → generatrici a y = ±r
    const cyl = curvedSilhouetteLocalSegments(
      { type: "cylinder", radius: 5, height: 20 },
      idFrame,
      [1, 0, 0],
    );
    expect(cyl).toHaveLength(12);
    expect(cyl[0]).toBeCloseTo(0, 6);
    expect(Math.abs(cyl[1] ?? Number.NaN)).toBeCloseTo(5, 6);
    expect(cyl[2]).toBeCloseTo(-10, 6);
    expect(cyl[5]).toBeCloseTo(10, 6);
    expect((cyl[1] ?? Number.NaN) + (cyl[7] ?? Number.NaN)).toBeCloseTo(0, 6);

    // Vista coassiale lungo +Z → nessuna generatrice laterale
    expect(
      curvedSilhouetteLocalSegments(
        { type: "cylinder", radius: 5, height: 20 },
        idFrame,
        [0, 0, 1],
      ),
    ).toEqual([]);

    // Tronco di cono visto perpendicolarmente all'asse → raggio rBottom a -h/2, rTop a +h/2
    const frustum = curvedSilhouetteLocalSegments(
      { type: "frustum", radiusBottom: 12, radiusTop: 4, height: 10 },
      idFrame,
      [1, 0, 0],
    );
    expect(frustum).toHaveLength(12);
    expect(Math.hypot(frustum[0] ?? Number.NaN, frustum[1] ?? Number.NaN)).toBeCloseTo(12, 6);
    expect(Math.hypot(frustum[3] ?? Number.NaN, frustum[4] ?? Number.NaN)).toBeCloseTo(4, 6);

    // Non-curve → vuoto
    expect(
      curvedSilhouetteLocalSegments({ type: "box", size: [10, 10, 10] }, idFrame, [1, 0, 0]),
    ).toEqual([]);
  });
});

describe("fitView / fitZoom (inquadratura Home)", () => {
  const ID = {
    origin: [0, 0, 0] as const,
    u: [1, 0, 0] as const,
    v: [0, 1, 0] as const,
    w: [0, 0, 1] as const,
  };
  const item = (
    geometry: SceneItem3D["geometry"],
    frame: SceneItem3D["frame"] = ID,
  ): SceneItem3D => ({
    key: "k",
    geometryKey: "g",
    path: [],
    category: "part",
    frame,
    geometry,
  });
  // Camera che guarda verso −Z con +Y in alto: asse orizzontale = +X, verticale = +Y.
  const DOWN = [0, 0, -1] as const;
  const UP_Y = [0, 1, 0] as const;

  it("usa l'ingombro esatto di box (centrati e ancorati al vertice) e cilindri", () => {
    const box = fitView([item({ type: "box", size: [10, 20, 30] })], DOWN, UP_Y);
    expect(box.width).toBeCloseTo(10, 9);
    expect(box.height).toBeCloseTo(20, 9);
    expect(box.target[0]).toBeCloseTo(0, 9);
    expect(box.target[1]).toBeCloseTo(0, 9);

    const corner = fitView(
      [item({ type: "box", size: [10, 10, 10], anchor: "min_corner" })],
      DOWN,
      UP_Y,
    );
    expect(corner.target[0]).toBeCloseTo(5, 9);
    expect(corner.target[1]).toBeCloseTo(5, 9);

    // Albero lungo X (asse w = +X): 100 mm di lunghezza ma solo 10 mm di diametro,
    // mentre la sfera circoscritta darebbe ~100 mm anche in verticale.
    const shaft = fitView(
      [
        item(
          { type: "cylinder", radius: 5, height: 100 },
          { origin: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], w: [1, 0, 0] },
        ),
      ],
      DOWN,
      UP_Y,
    );
    expect(shaft.width).toBeCloseTo(100, 9);
    expect(shaft.height).toBeCloseTo(10, 9);
  });

  it("tiene conto dei due raggi del tronco di cono", () => {
    // Vista lungo −X con Z in alto: orizzontale = +Y, verticale = +Z.
    const f = fitView(
      [item({ type: "frustum", radiusBottom: 12, radiusTop: 4, height: 10 })],
      [-1, 0, 0],
      [0, 0, 1],
    );
    expect(f.width).toBeCloseTo(24, 9);
    expect(f.height).toBeCloseTo(10, 9);
  });

  it("lo zoom rispetta il margine sul lato più vincolante", () => {
    const fit = { target: [0, 0, 0] as const, width: 200, height: 50 };
    const z = fitZoom(fit, 1000, 800);
    expect(fit.width * z).toBeCloseTo(1000 * (1 - 2 * HOME_FIT_MARGIN), 6);
    expect(fit.height * z).toBeLessThan(800 * (1 - 2 * HOME_FIT_MARGIN));
  });

  it("in isometrico i fixture stanno nel canvas e lo riempiono più della sfera circoscritta", () => {
    const iso = [-1, 1, -1].map((c) => c / Math.sqrt(3)) as unknown as readonly [
      number,
      number,
      number,
    ];
    for (const file of [
      "wall_bevel_and_linkages.automa.json",
      "benchmark_woodpecker.automa.json",
    ]) {
      const items = buildScene3D(analyzeProject(loadFixture(file)), 0);
      const fit = fitView(items, iso, [0, 0, 1]);
      const bounds = sceneBounds3D(items);
      expect(fit.width, file).toBeLessThan(bounds.radius * 2);
      expect(fit.height, file).toBeLessThan(bounds.radius * 2);
      expect(fit.target.every(Number.isFinite), file).toBe(true);
    }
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

describe("M9: parità viewport 3D (scene3d.ts) ↔ manifest Blender (blender.ts)", () => {
  it("ingranaggi cilindrici, camme e parti hanno frame identici tra scene3d e manifest Blender", () => {
    for (const file of [
      "pedestal_head_and_leg.automa.json",
      "benchmark_hand_crank_bird.automa.json",
    ]) {
      const report = analyzeProject(loadFixture(file));
      expect(report.valid, file).toBe(true);
      const scene = buildScene3D(report, 0, { explode: 0, showZones: false });
      const manifest = buildBlenderManifest(report);

      const sceneByKey = new Map(scene.map((it) => [it.key, it]));
      const blenderById = new Map(manifest.objects.map((o) => [o.automa_id, o]));

      // Parti (inclusi proxy cilindrici orientati con `proxy.axis`)
      for (const p of report.data?.parts ?? []) {
        const sItem = sceneByKey.get(`part:${p.id}`);
        const bItem = blenderById.get(p.id);
        expect(sItem, `${file}:scene part:${p.id}`).toBeDefined();
        expect(bItem, `${file}:blender ${p.id}`).toBeDefined();
        if (sItem && bItem) {
          for (let k = 0; k < 3; k++) {
            expect(sItem.frame.origin[k]).toBeCloseTo(bItem.frame.origin[k] ?? 0, 4);
            expect(sItem.frame.u[k]).toBeCloseTo(bItem.frame.u[k] ?? 0, 4);
            expect(sItem.frame.v[k]).toBeCloseTo(bItem.frame.v[k] ?? 0, 4);
            expect(sItem.frame.w[k]).toBeCloseTo(bItem.frame.w[k] ?? 0, 4);
          }
        }
      }

      // Camme radiali
      for (const m of report.data?.mechanisms ?? []) {
        if (!m.enabled || m.kind !== "radial_cam") continue;
        const sItem = sceneByKey.get(`mech:${m.id}:cam`);
        const bItem = blenderById.get(m.id);
        expect(sItem && bItem, `${file}:cam ${m.id}`).toBeTruthy();
        if (sItem && bItem) {
          for (let k = 0; k < 3; k++) {
            expect(sItem.frame.origin[k]).toBeCloseTo(bItem.frame.origin[k] ?? 0, 4);
            expect(sItem.frame.u[k]).toBeCloseTo(bItem.frame.u[k] ?? 0, 4);
            expect(sItem.frame.w[k]).toBeCloseTo(bItem.frame.w[k] ?? 0, 4);
          }
        }
      }

      // Ruote cilindriche
      for (const t of report.data?.transmissions ?? []) {
        if (t.kind !== "spur_pair") continue;
        for (const side of ["driver", "driven"] as const) {
          const sItem = sceneByKey.get(`tx:${t.id}:${side}`);
          const bItem = blenderById.get(`${t.id}_${side}`);
          expect(sItem && bItem, `${file}:spur ${t.id}:${side}`).toBeTruthy();
          if (sItem && bItem) {
            for (let k = 0; k < 3; k++) {
              expect(sItem.frame.origin[k]).toBeCloseTo(bItem.frame.origin[k] ?? 0, 4);
              expect(sItem.frame.u[k]).toBeCloseTo(bItem.frame.u[k] ?? 0, 4);
              expect(sItem.frame.w[k]).toBeCloseTo(bItem.frame.w[k] ?? 0, 4);
            }
          }
        }
      }
    }
  });
});
