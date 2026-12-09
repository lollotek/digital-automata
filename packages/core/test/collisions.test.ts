import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  add,
  analyzeProject,
  buildReportJson,
  cylVsCyl,
  cylVsObb,
  envelopeContainedInAabb,
  envelopeProtrusionOutsideAabb,
  envelopesIntersect,
  makeCylinder,
  makeObb,
  obbFromAabb,
  obbVsObb,
  orthonormalBasisFromW,
  PENDING_RULES,
  REPORT_VERSION,
  unit,
  type V3,
} from "../src/index";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

function loadJson(relPath: string): unknown {
  return JSON.parse(readFileSync(resolve(FIXTURES_DIR, relPath), "utf8"));
}

describe("primitive analitiche 3D (OBB, cilindri, AABB)", () => {
  it("OBB vs OBB: separa scatole disgiunte, ignora contatto a sfioro, rileva penetrazione", () => {
    const a = obbFromAabb({ min: [0, 0, 0], max: [10, 10, 10] });
    const far = obbFromAabb({ min: [12, 0, 0], max: [22, 10, 10] });
    const touching = obbFromAabb({ min: [10, 0, 0], max: [20, 10, 10] });
    const overlap = obbFromAabb({ min: [7, 0, 0], max: [17, 10, 10] });

    expect(obbVsObb(a, far)).toBe(0);
    expect(obbVsObb(a, touching)).toBe(0);
    expect(obbVsObb(a, overlap)).toBeCloseTo(3, 5);
  });

  it("Cilindro vs OBB: rileva intersezione radiale, assiale e inclinata", () => {
    const box = obbFromAabb({ min: [-5, -5, -5], max: [5, 5, 5] });
    const cOut = makeCylinder([10, 0, 0], [0, 0, 1], 4, 10);
    const cTouch = makeCylinder([9, 0, 0], [0, 0, 1], 4, 10);
    const cIn = makeCylinder([7, 0, 0], [0, 0, 1], 4, 10);
    const cTilted = makeCylinder([0, 0, 0], [1, 1, 1], 2, 10);

    expect(cylVsObb(cOut, box)).toBe(0);
    expect(cylVsObb(cTouch, box)).toBe(0);
    expect(cylVsObb(cIn, box)).toBeCloseTo(2, 4);
    expect(cylVsObb(cTilted, box)).toBeGreaterThan(0);
  });

  it("Cilindro vs Cilindro: paralleli e sghembi", () => {
    const a = makeCylinder([0, 0, 0], [0, 0, 1], 5, 10);
    const bSep = makeCylinder([11, 0, 0], [0, 0, 1], 5, 10);
    const bHit = makeCylinder([8, 0, 0], [0, 0, 1], 5, 10);
    const cSkew = makeCylinder([0, 2, 0], [1, 0, 0], 3, 15);
    const cSkewFar = makeCylinder([0, 9, 0], [1, 0, 0], 3, 15);

    expect(cylVsCyl(a, bSep)).toBe(0);
    expect(cylVsCyl(a, bHit)).toBeCloseTo(2, 5);
    expect(cylVsCyl(a, cSkew)).toBeGreaterThan(0);
    expect(cylVsCyl(a, cSkewFar)).toBe(0);
  });

  it("contenimento in AABB esatto per OBB e cilindro inclinato", () => {
    const box = { min: [-20, -20, -20] as V3, max: [20, 20, 20] as V3 };
    const cylInside = makeCylinder([0, 0, 0], [1, 1, 0], 5, 10);
    const cylOutside = makeCylinder([15, 0, 0], [0, 0, 1], 8, 10);

    expect(envelopeContainedInAabb(cylInside, box)).toBe(true);
    expect(envelopeProtrusionOutsideAabb(cylOutside, box)).toBeCloseTo(3, 5);
  });

  it("proprietà fast-check: simmetria e invarianza per traslazione", () => {
    const vec3Arb = fc.tuple(
      fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
    );
    const posArb = fc.double({ min: 0.5, max: 15, noNaN: true, noDefaultInfinity: true });

    const obbArb = fc
      .tuple(vec3Arb, vec3Arb, posArb, posArb, posArb)
      .map(([c, rawW, hx, hy, hz]) => {
        const w = unit(rawW) ?? ([0, 0, 1] as V3);
        const b = orthonormalBasisFromW(w);
        return makeObb(c, [b.u, b.v, b.w], [hx, hy, hz]);
      });

    const cylArb = fc.tuple(vec3Arb, vec3Arb, posArb, posArb).map(([c, rawA, r, hh]) => {
      const ax = unit(rawA) ?? ([0, 0, 1] as V3);
      return makeCylinder(c, ax, r, hh);
    });

    const envArb = fc.oneof(obbArb, cylArb);

    fc.assert(
      fc.property(envArb, envArb, vec3Arb, (a, b, shift) => {
        const ab = envelopesIntersect(a, b);
        const ba = envelopesIntersect(b, a);
        expect(ab > 0).toBe(ba > 0);
        expect(Math.abs(ab - ba)).toBeLessThan(1e-6);

        const shiftEnv = (e: typeof a) =>
          e.kind === "obb"
            ? makeObb(add(e.center, shift), e.axes, e.halfExtents)
            : makeCylinder(add(e.center, shift), e.axis, e.radius, e.halfHeight);
        const shifted = envelopesIntersect(shiftEnv(a), shiftEnv(b));
        expect(shifted > 0).toBe(ab > 0);
      }),
      { numRuns: 100 },
    );
  });
});

describe("fixture validi (esempio v0.6 + benchmark M3–M4)", () => {
  const validFixtures = [
    "pedestal_head_and_leg.automa.json",
    "wall_bevel_and_linkages.automa.json",
    "woodpecker_cam_wave_rack.automa.json",
    "benchmark_koi_wave.automa.json",
    "benchmark_dino_walk.automa.json",
    "benchmark_hand_crank_bird.automa.json",
    "benchmark_woodpecker.automa.json",
  ];

  it("PENDING_RULES è vuoto dopo M4", () => {
    expect(PENDING_RULES).toEqual([]);
  });

  for (const name of validFixtures) {
    it(`${name} valida senza errori di volume o collisione`, () => {
      const report = analyzeProject(loadJson(name));
      expect(report.valid, JSON.stringify(report.issues)).toBe(true);
      expect(report.derived?.collisions.volume_violations).toBe(0);
      expect(report.derived?.collisions.part_collisions).toBe(0);
      expect(report.derived?.collisions.samples_evaluated).toBeGreaterThan(0);
    });
  }

  it("campionamento adattivo infittisce sulle camme drop/snap e rispetta base_step_deg", () => {
    const doc = loadJson("pedestal_head_and_leg.automa.json");
    const fine = analyzeProject(doc, { baseStepDeg: 2 });
    const coarse = analyzeProject(doc, { baseStepDeg: 10 });
    expect(fine.derived?.collisions.adaptive_refinements).toBeGreaterThan(0);
    expect(fine.derived?.collisions.min_step_deg).toBeLessThan(2);
    expect(fine.derived?.collisions.samples_evaluated).toBeGreaterThan(
      coarse.derived?.collisions.samples_evaluated ?? 0,
    );
  });
});

describe("fixture negativi M4 (errori di volume, aperture e collisioni all'angolo θ atteso)", () => {
  it("ruota fuori dalla safe_zone → safe_zone_violation su transmissions[0]", () => {
    const report = analyzeProject(loadJson("invalid/gear_outside_safe_zone.automa.json"));
    expect(report.valid).toBe(false);
    const issue = report.issues.find((i) => i.code === "safe_zone_violation");
    expect(issue).toBeDefined();
    expect(issue?.path).toBe("transmissions[0]");
  });

  it("parte in zona vietata → forbidden_zone_violation su parts[0] attorno a θ = 0°", () => {
    const report = analyzeProject(loadJson("invalid/part_in_forbidden_zone.automa.json"));
    expect(report.valid).toBe(false);
    const issue = report.issues.find(
      (i) => i.code === "forbidden_zone_violation" && i.path === "parts[0]",
    );
    expect(issue).toBeDefined();
    expect(issue?.theta_deg).toBeCloseTo(0, 1);
  });

  it("leva esterna che urta il guscio → mount_collision su parts[0] all'angolo θ critico", () => {
    const report = analyzeProject(loadJson("invalid/lever_hits_mount.automa.json"));
    expect(report.valid).toBe(false);
    const issue = report.issues.find((i) => i.code === "mount_collision" && i.path === "parts[0]");
    expect(issue).toBeDefined();
    expect(issue?.theta_deg).toBeDefined();
    expect(issue?.theta_deg ?? -1).toBeGreaterThanOrEqual(0);
  });

  it("asta fuori dall'apertura → exit_port_violation su parts[0] attorno a θ = 0°", () => {
    const report = analyzeProject(loadJson("invalid/rod_outside_exit_port.automa.json"));
    expect(report.valid).toBe(false);
    const issue = report.issues.find(
      (i) => i.code === "exit_port_violation" && i.path === "parts[0]",
    );
    expect(issue).toBeDefined();
    expect(issue?.theta_deg).toBeCloseTo(0, 1);
  });

  it("collisione tra due parti mobili → part_collision attorno a θ = 90°", () => {
    const report = analyzeProject(loadJson("invalid/moving_parts_collision.automa.json"));
    expect(report.valid).toBe(false);
    const issue = report.issues.find((i) => i.code === "part_collision" && i.path === "parts[0]");
    expect(issue).toBeDefined();
    expect(issue?.theta_deg).toBeCloseTo(90, 1);
  });
});

describe("buildReportJson (`automa.report.json`)", () => {
  it("serializza un report stabile senza Map e con riepilogo collisioni", () => {
    const report = analyzeProject(loadJson("invalid/rod_outside_exit_port.automa.json"));
    const json = buildReportJson(report, { generatedAt: "2026-12-09T12:00:00.000Z" });
    expect(json.report_version).toBe(REPORT_VERSION);
    expect(json.generated_at).toBe("2026-12-09T12:00:00.000Z");
    expect(json.project_name).toBe("negative_rod_outside_exit_port");
    expect(json.valid).toBe(false);
    expect(json.summary.errors).toBeGreaterThan(0);
    expect(json.summary.volume_violations).toBeGreaterThan(0);
    expect(json.not_yet_checked).toEqual([]);
    // Round-trip JSON pulito
    const roundTrip = JSON.parse(JSON.stringify(json));
    expect(roundTrip.summary).toEqual(json.summary);
  });
});
