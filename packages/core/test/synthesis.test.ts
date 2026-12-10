import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Automa, validateAutoma } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  applySynthesisCandidate,
  type MotionSpec,
  synthesizeFromProjectMotion,
  synthesizeMotion,
} from "../src/index";

const FIXTURES = resolve(import.meta.dirname, "../../../fixtures");

function loadFixture(name: string): Automa {
  const raw = JSON.parse(readFileSync(resolve(FIXTURES, name), "utf8"));
  const res = validateAutoma(raw);
  if (!res.data) throw new Error(`Fixture ${name} non valido`);
  return res.data;
}

describe("M6 sintesi semplificata — criterio 'Fatto quando' sull'esempio", () => {
  it("da `head_lift` propone una camma radiale equivalente (dwell → cycloidal → drop → dwell)", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const refReport = analyzeProject(doc);
    const refDev =
      refReport.derived?.motions.find((m) => m.id === "head_lift")?.max_deviation ?? 2.2;
    const res = synthesizeFromProjectMotion(doc, "head_lift");
    expect(res.candidates.length).toBeGreaterThan(0);

    // Con pause e caduta la camma radiale è il candidato #1 e replica esattamente lo scarto del riferimento.
    const top = res.candidates[0];
    expect(top?.kind).toBe("radial_cam");
    expect(top?.valid).toBe(true);
    expect(top?.mechanism?.kind).toBe("radial_cam");
    expect(top?.metrics.maxDeviation).toBeLessThanOrEqual(refDev + 0.05);
    expect(top?.metrics.amplitudeObtained).toBeCloseTo(6.0, 2);
    expect(top?.metrics.maxPressureAngleDeg ?? 99).toBeLessThanOrEqual(30);

    if (top?.mechanism?.kind === "radial_cam") {
      expect(top.mechanism.phases.map((p) => p.law)).toEqual([
        "dwell",
        "cycloidal",
        "drop",
        "dwell",
      ]);
      expect(top.mechanism.follower.motion).toBe("translating");
      expect(top.mechanism.follower.return).toBe("gravity");
    }

    if (!top) throw new Error("Atteso un candidato radial_cam");
    // Applicando la camma sintetizzata sul progetto al posto del bersaglio di `head_lift`, l'analisi è valida.
    const applied = applySynthesisCandidate(doc, top, res.spec, {
      existingMotionId: "head_lift",
      baseId: "cam_head_synth",
    });
    const report = analyzeProject(applied.doc);
    const camDerived = report.derived?.mechanisms.find((m) => m.id === applied.mechanismId);
    expect(camDerived?.status).toBe("ok");
    const moDerived = report.derived?.motions.find((m) => m.id === "head_lift");
    expect(moDerived?.status).toBe("ok");
    expect(moDerived?.max_deviation ?? 99).toBeLessThanOrEqual(refDev + 0.05);
  });

  it("da `leg_swing` propone un 4-bar manovella-bilanciere e un glifo oscillante equivalenti", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const res = synthesizeFromProjectMotion(doc, "leg_swing");
    const fb = res.candidates.find((c) => c.kind === "four_bar");
    const slotted = res.candidates.find((c) => c.kind === "slotted_lever");

    expect(fb).toBeDefined();
    expect(slotted).toBeDefined();
    expect(fb?.valid).toBe(true);
    expect(fb?.metrics.amplitudeObtained).toBeCloseTo(43.0, 1);
    expect(fb?.metrics.maxDeviation).toBeLessThan(2.5);
    expect(fb?.metrics.transmissionAngleMinDeg ?? 0).toBeGreaterThanOrEqual(40);

    if (!fb) throw new Error("Atteso un candidato four_bar");
    // Applicando il 4-bar sintetizzato sul progetto al posto del bersaglio di `leg_swing`, è valido e Grashof.
    const applied = applySynthesisCandidate(doc, fb, res.spec, {
      existingMotionId: "leg_swing",
      baseId: "leg_4bar_synth",
    });
    const report = analyzeProject(applied.doc);
    const fbDerived = report.derived?.mechanisms.find((m) => m.id === applied.mechanismId);
    expect(fbDerived?.status).toBe("ok");
    expect(fbDerived?.four_bar?.class).toBe("crank_rocker");
    const moDerived = report.derived?.motions.find((m) => m.id === "leg_swing");
    expect(moDerived?.status).toBe("ok");
    expect(moDerived?.amplitude_obtained).toBeCloseTo(43.0, 1);
  });
});

describe("M6 sintesi — catalogo meccanismi e ingranaggi", () => {
  it("rotate 1:1 propone crank_direct per primo; rotate 1:2 propone spur_pair esatto", () => {
    const r1 = synthesizeMotion({ kind: "rotate", params: { ratio: 1 } });
    expect(r1.candidates[0]?.kind).toBe("crank_direct");
    expect(r1.candidates[0]?.metrics.maxDeviation).toBe(0);

    const rHalf = synthesizeMotion({ kind: "rotate", params: { ratio: 0.5 } });
    expect(rHalf.candidates.length).toBeGreaterThan(0);
    expect(rHalf.candidates[0]?.kind).toBe("spur_pair");
    expect(rHalf.candidates[0]?.metrics.gearRatio).toBeCloseTo(0.5, 4);
    expect(rHalf.candidates[0]?.metrics.contactRatio ?? 0).toBeGreaterThanOrEqual(1.2);

    const rFixedCd = synthesizeMotion(
      { kind: "rotate", params: { ratio: 0.5 } },
      { centerDistance: 33.75, preferredModules: [1.25] },
    );
    expect(rFixedCd.candidates[0]?.metrics.centerDistanceMm).toBeCloseTo(33.75, 2);
  });

  it("translate sinusoidale propone eccentric, scotch_yoke, slider_crank e radial_cam ordinati per semplicità", () => {
    const spec: MotionSpec = {
      kind: "translate",
      params: { amplitude_mm: 14, period_deg: 360, phase_deg: 30, return_ratio: 1 },
    };
    const res = synthesizeMotion(spec);
    const kinds = res.candidates.map((c) => c.kind);
    expect(kinds).toEqual(["eccentric", "scotch_yoke", "slider_crank", "radial_cam"]);

    const yoke = res.candidates.find((c) => c.kind === "scotch_yoke");
    if (!yoke) throw new Error("Atteso scotch_yoke");
    expect(yoke.valid).toBe(true);
    expect(yoke.metrics.maxDeviation).toBeLessThan(1e-2);
    expect(yoke.metrics.amplitudeObtained).toBeCloseTo(14, 2);

    const cam = res.candidates.find((c) => c.kind === "radial_cam");
    if (!cam) throw new Error("Atteso radial_cam");
    expect(cam.valid).toBe(true);
    expect(cam.metrics.maxDeviation).toBeLessThan(1e-2);
  });

  it("oscillate con ritorno rapido (return_ratio = 1.5) dimensiona un 4-bar e una camma oscillante esatta", () => {
    const spec: MotionSpec = {
      kind: "oscillate",
      params: { amplitude_deg: 50, period_deg: 360, return_ratio: 1.5 },
    };
    const res = synthesizeMotion(spec);
    const fb = res.candidates.find((c) => c.kind === "four_bar");
    if (!fb) throw new Error("Atteso four_bar");
    expect(fb.valid).toBe(true);
    expect(fb.metrics.amplitudeObtained).toBeCloseTo(50, 1);
    expect(fb.metrics.returnRatioObtained ?? 1).toBeGreaterThan(1.3);

    const cam = res.candidates.find((c) => c.kind === "radial_cam");
    if (!cam) throw new Error("Atteso radial_cam");
    expect(cam.valid).toBe(true);
    expect(cam.metrics.maxDeviation).toBeLessThan(0.05);
    expect(cam.metrics.amplitudeObtained).toBeCloseTo(50, 1);
  });

  it("gestisce correttamente un albero in rotazione negativa (cw, shaftRatio = -1) per la camma", () => {
    const spec: MotionSpec = {
      kind: "translate",
      keys: [
        { theta_deg: 0, value: 0 },
        { theta_deg: 90, value: 0, law: "hold" },
        { theta_deg: 210, value: 8, law: "smooth" },
        { theta_deg: 270, value: 0, law: "smooth" },
        { theta_deg: 360, value: 0, law: "hold" },
      ],
    };
    const res = synthesizeMotion(spec, { shaftRatio: -1, camReturn: "spring_external" });
    const cam = res.candidates.find((c) => c.kind === "radial_cam");
    if (!cam) throw new Error("Atteso radial_cam");
    expect(cam.valid).toBe(true);
    expect(cam.metrics.maxDeviation).toBeLessThan(0.1);
  });

  it("crea automaticamente albero secondario e spur_pair quando il periodo richiede riduzione", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    // Un moto da 1080° (rapporto 1/3) non ha nessun albero esistente in pedestal_head_and_leg.
    const spec: MotionSpec = {
      kind: "translate",
      params: { amplitude_mm: 10, period_deg: 1080 },
    };
    const res = synthesizeMotion(spec, { doc, shaftId: "shaft_main" });
    const yoke = res.candidates.find((c) => c.kind === "scotch_yoke");
    if (!yoke) throw new Error("Atteso scotch_yoke");
    expect(yoke.suggestedReduction).toBeDefined();
    expect(yoke.suggestedReduction?.existingShaftId).toBeUndefined();

    const applied = applySynthesisCandidate(doc, yoke, spec, {
      applySuggestedReduction: true,
      baseId: "slow_yoke",
    });
    expect(applied.shaftId).toBeDefined();
    expect(applied.transmissionId).toBeDefined();
    const report = analyzeProject(applied.doc);
    const derived = report.derived?.mechanisms.find((m) => m.id === applied.mechanismId);
    expect(derived?.status).toBe("ok");
  });
});

describe("M6 sintesi — 4-bar per traiettoria chiusa (`path`)", () => {
  // Traiettoria chiusa a passo di camminata (tratto inferiore quasi piatto + arco di ritorno).
  const walkingPath: MotionSpec = {
    kind: "path",
    keys: [
      { theta_deg: 0, value: [22, -8] },
      { theta_deg: 45, value: [16, -9], law: "linear" },
      { theta_deg: 90, value: [10, -9], law: "linear" },
      { theta_deg: 135, value: [6, -7], law: "linear" },
      { theta_deg: 180, value: [8, -2], law: "linear" },
      { theta_deg: 225, value: [14, 1], law: "linear" },
      { theta_deg: 270, value: [21, 0], law: "linear" },
      { theta_deg: 315, value: [25, -4], law: "linear" },
      { theta_deg: 360, value: [22, -8], law: "linear" },
    ],
  };

  it("sintetizza un 4-bar valido con scarto contenuto ed è 100% deterministico", () => {
    const res1 = synthesizeMotion(walkingPath);
    const res2 = synthesizeMotion(walkingPath);

    expect(res1.candidates.length).toBeGreaterThan(0);
    const best = res1.candidates[0];
    if (!best) throw new Error("Atteso un candidato four_bar");
    expect(best.kind).toBe("four_bar");
    expect(best.valid).toBe(true);
    expect(best.outputMember).toBe("coupler_point");
    expect(best.metrics.maxDeviation).toBeLessThan(3.0);
    expect(best.metrics.rmsDeviation).toBeLessThan(2.2);
    expect(best.metrics.transmissionAngleMinDeg ?? 0).toBeGreaterThanOrEqual(30);

    // Determinismo assoluto (PRNG con seed fisso).
    expect(res1.candidates[0]?.mechanism).toEqual(res2.candidates[0]?.mechanism);
  });
});

describe("M6 sintesi — property test (fast-check)", () => {
  it("scotch_yoke e radial_cam riproducono esattamente qualsiasi ampiezza di traslazione", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 4, max: 30, noNaN: true }),
        fc.double({ min: 0, max: 350, noNaN: true }),
        (amp, phase) => {
          const res = synthesizeMotion({
            kind: "translate",
            params: { amplitude_mm: amp, period_deg: 360, phase_deg: phase, return_ratio: 1 },
          });
          const yoke = res.candidates.find((c) => c.kind === "scotch_yoke");
          const cam = res.candidates.find((c) => c.kind === "radial_cam");
          expect(yoke?.valid).toBe(true);
          expect(yoke?.metrics.maxDeviation ?? 99).toBeLessThan(0.05);
          expect(cam?.valid).toBe(true);
          expect(cam?.metrics.maxDeviation ?? 99).toBeLessThan(0.05);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("four_bar simmetrico chiude e centra l'escursione per ogni angolo in [15°, 95°]", () => {
    fc.assert(
      fc.property(fc.double({ min: 15, max: 95, noNaN: true }), (swing) => {
        const res = synthesizeMotion({
          kind: "oscillate",
          params: { amplitude_deg: swing, period_deg: 360, return_ratio: 1 },
        });
        const fb = res.candidates.find((c) => c.kind === "four_bar");
        expect(fb?.valid).toBe(true);
        expect(Math.abs((fb?.metrics.amplitudeObtained ?? 0) - swing)).toBeLessThan(0.5);
        expect(fb?.metrics.transmissionAngleMinDeg ?? 0).toBeGreaterThanOrEqual(35);
      }),
      { numRuns: 20 },
    );
  });
});
