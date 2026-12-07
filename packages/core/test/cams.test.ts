import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Automa, CamPhase } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  analyzeRadialCam,
  buildKinematicGraph,
  camProfile2D,
  evaluateAt,
  evaluateCamAt,
  evaluateCamLaw,
  mechanismPlane,
  normalizedCamLaw,
  type RadialCam,
  solveRadialCam,
  toWorld,
} from "../src";

const FIXTURE = resolve(import.meta.dirname, "../../../fixtures/pedestal_head_and_leg.automa.json");
const example = (): Automa => JSON.parse(readFileSync(FIXTURE, "utf8")) as Automa;

function makeCam(overrides: Partial<RadialCam> = {}): RadialCam {
  return {
    id: "cam_test",
    kind: "radial_cam",
    enabled: true,
    placement: "internal",
    shaft_id: "shaft_main",
    axial_position: 0,
    u_axis: [0, 1, 0],
    base_radius: 15,
    follower: {
      motion: "translating",
      contact: "roller",
      roller_radius: 3,
      offset: 0,
      direction: [0, 1],
      return: "gravity",
    },
    phases: [
      { from_deg: 0, to_deg: 90, law: "dwell", to_lift: 0 },
      { from_deg: 90, to_deg: 180, law: "cycloidal", to_lift: 8 },
      { from_deg: 180, to_deg: 270, law: "cycloidal", to_lift: 0 },
      { from_deg: 270, to_deg: 360, law: "dwell", to_lift: 0 },
    ],
    ...overrides,
  };
}

describe("leggi di moto delle camme (cams/laws.ts)", () => {
  const smoothLaws = ["cycloidal", "harmonic", "polynomial_345", "drop"] as const;

  it("estremi 0 → 1 e derivate coerenti con differenze finite per tutte le leggi", () => {
    const h = 1e-5;
    for (const law of [...smoothLaws, "snap"] as const) {
      expect(normalizedCamLaw(law, 0).f).toBeCloseTo(0, 10);
      expect(normalizedCamLaw(law, 1).f).toBeCloseTo(1, 10);
      for (const u of [0.15, 0.35, 0.5, 0.75, 0.9]) {
        const cur = normalizedCamLaw(law, u);
        const dfNum = (normalizedCamLaw(law, u + h).f - normalizedCamLaw(law, u - h).f) / (2 * h);
        const d2fNum =
          (normalizedCamLaw(law, u + h).df - normalizedCamLaw(law, u - h).df) / (2 * h);
        expect(cur.df).toBeCloseTo(dfNum, 5);
        expect(cur.d2f).toBeCloseTo(d2fNum, 4);
      }
    }
    expect(normalizedCamLaw("dwell", 0.5)).toEqual({ f: 0, df: 0, d2f: 0 });
  });

  it("evaluateCamLaw calcola derivate rispetto a ψ in radianti e raccorda 360° → 0°", () => {
    const phases: CamPhase[] = [
      { from_deg: 0, to_deg: 90, law: "dwell", to_lift: 0 },
      { from_deg: 90, to_deg: 180, law: "polynomial_345", to_lift: 10 },
      { from_deg: 180, to_deg: 270, law: "harmonic", to_lift: 0 },
      { from_deg: 270, to_deg: 360, law: "dwell", to_lift: 0 },
    ];
    const epsDeg = 1e-4;
    const epsRad = (epsDeg * Math.PI) / 180;
    for (const psi of [110, 135, 160, 200, 225, 250]) {
      const s = evaluateCamLaw(phases, psi);
      const sp = evaluateCamLaw(phases, psi + epsDeg);
      const sm = evaluateCamLaw(phases, psi - epsDeg);
      expect(s.velocity).toBeCloseTo((sp.lift - sm.lift) / (2 * epsRad), 4);
      expect(s.acceleration).toBeCloseTo((sp.velocity - sm.velocity) / (2 * epsRad), 3);
    }
    // Periodicità
    expect(evaluateCamLaw(phases, 495).lift).toBeCloseTo(evaluateCamLaw(phases, 135).lift, 10);
    expect(evaluateCamLaw(phases, -225).lift).toBeCloseTo(evaluateCamLaw(phases, 135).lift, 10);
  });
});

describe("camma dell'esempio (docs/schema_json.md §4.1)", () => {
  const doc = example();
  const report = analyzeProject(doc);
  const camDoc = doc.mechanisms.find((m) => m.id === "cam_head") as RadialCam;

  it("valida senza errori, angolo di pressione max ≈ 17,5° e alzata 0–6 mm", () => {
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    const derived = report.derived?.mechanisms.find((m) => m.id === "cam_head");
    expect(derived?.status).toBe("ok");
    expect(derived?.members.follower).toEqual({ min: 0, max: 6, unit: "mm" });
    expect(derived?.radial_cam?.lift_range).toEqual([0, 6]);
    // §4.1: angolo di pressione max ≈ 17,7° (valore analitico ≈ 17,66° poco prima di metà salita)
    expect(derived?.radial_cam?.max_pressure_angle_deg).toBeCloseTo(17.66, 1);
    // La salita è a φ ∈ [90°, 180°], quindi θ ∈ [180°, 360°]
    expect(derived?.radial_cam?.max_pressure_angle_theta_deg).toBeGreaterThan(180);
    expect(derived?.radial_cam?.max_pressure_angle_theta_deg).toBeLessThan(360);
  });

  it("rullo nel punto più alto: Z ≈ 64,1 mm (dentro safe_zone)", () => {
    const frame = mechanismPlane(doc, camDoc);
    expect(frame).not.toBeNull();
    if (!frame) return;
    // A φ = 180° (θ = 360°) l'alzata è massima (6 mm)
    const pose = solveRadialCam(camDoc, 180);
    expect(pose.valid).toBe(true);
    expect(pose.lift).toBeCloseTo(6, 6);
    const rollerCenterWorld = toWorld(frame, pose.origin);
    const rollerTopZ = rollerCenterWorld[2] + (camDoc.follower.roller_radius ?? 0);
    // §4.1: Z ≈ 40,25 + 14,87 + 6 + 3 = 64,12 mm
    expect(rollerTopZ).toBeCloseTo(64.116, 2);
    expect(rollerTopZ).toBeLessThan(doc.mount.safe_zone.max[2]);
  });

  it("moto head_lift confrontato con la camma e valutazione a θ", () => {
    const head = report.derived?.motions.find((m) => m.id === "head_lift");
    expect(head?.status).toBe("ok");
    expect(head?.unit).toBe("mm");
    expect(head?.amplitude_desired).toBe(6);
    expect(head?.amplitude_obtained).toBeCloseTo(6, 5);
    const graph = buildKinematicGraph(doc);
    const atTop = evaluateAt(doc, graph, 360);
    const camState = atTop.mechanisms.find((m) => m.id === "cam_head");
    expect(camState?.camPose?.lift).toBeCloseTo(6, 6);
  });

  it("golden snapshot del profilo 2D di cam_head", () => {
    const { profile, valid } = camProfile2D(camDoc, 360);
    expect(valid).toBe(true);
    expect(profile).toHaveLength(360);
    const round2 = (v: readonly [number, number] | undefined) =>
      v ? [Math.round(v[0] * 1000) / 1000, Math.round(v[1] * 1000) / 1000] : null;
    // Controllo di regressione su 6 angoli chiave (dwell, salita, cima, discesa)
    expect(round2(profile[0])).toEqual([1.6, 11.893]);
    expect(round2(profile[90])).toEqual([11.893, -1.6]);
    expect(round2(profile[135])).toEqual([8.558, -12.663]);
    expect(round2(profile[180])).toEqual([-1.714, -17.88]);
    expect(round2(profile[195])).toEqual([-3.748, -15.682]);
    expect(round2(profile[270])).toEqual([-11.893, 1.6]);
  });
});

describe("tutte le 6 combinazioni motion × contact", () => {
  it("traslante: knife, roller e flat rispettano le invarianti di contatto", () => {
    const knife = makeCam({
      follower: { motion: "translating", contact: "knife", direction: [0, 1], return: "gravity" },
    });
    const roller = makeCam({
      follower: {
        motion: "translating",
        contact: "roller",
        roller_radius: 3,
        offset: 1.5,
        direction: [0, 1],
        return: "gravity",
      },
    });
    const flat = makeCam({
      base_radius: 20,
      follower: { motion: "translating", contact: "flat", direction: [0, 1], return: "gravity" },
    });

    for (const psi of [0, 45, 120, 180, 225, 315]) {
      const sk = evaluateCamAt(knife, psi);
      expect(sk.valid).toBe(true);
      expect(sk.contactPoint).toEqual(sk.followerPoint);

      const sr = evaluateCamAt(roller, psi);
      expect(sr.valid).toBe(true);
      const dist = Math.hypot(
        sr.followerPoint[0] - sr.contactPoint[0],
        sr.followerPoint[1] - sr.contactPoint[1],
      );
      expect(dist).toBeCloseTo(3, 9);

      const sf = evaluateCamAt(flat, psi);
      expect(sf.valid).toBe(true);
      expect(sf.pressureAngleDeg).toBe(0);
      // Il contatto del cedente piatto sta sulla retta perpendicolare a direction a distanza Rb + lift
      expect(sf.contactPoint[1]).toBeCloseTo(20 + sf.law.lift, 9);
    }
  });

  it("oscillante: knife, roller e flat; simmetria open vs crossed", () => {
    const oscPhases: CamPhase[] = [
      { from_deg: 0, to_deg: 90, law: "dwell", to_lift: 0 },
      { from_deg: 90, to_deg: 210, law: "polynomial_345", to_lift: 15 },
      { from_deg: 210, to_deg: 330, law: "polynomial_345", to_lift: 0 },
      { from_deg: 330, to_deg: 360, law: "dwell", to_lift: 0 },
    ];
    for (const contact of ["knife", "roller", "flat"] as const) {
      const openCam = makeCam({
        base_radius: 14,
        phases: oscPhases,
        follower: {
          motion: "oscillating",
          contact,
          ...(contact === "roller" ? { roller_radius: 3 } : {}),
          pivot: [32, 0],
          arm_length: 30,
          assembly_branch: "open",
          return: "gravity",
        },
      });
      const crossedCam = makeCam({
        base_radius: 14,
        phases: oscPhases,
        follower: {
          motion: "oscillating",
          contact,
          ...(contact === "roller" ? { roller_radius: 3 } : {}),
          pivot: [32, 0],
          arm_length: 30,
          assembly_branch: "crossed",
          return: "gravity",
        },
      });

      const resOpen = analyzeRadialCam(openCam, 1, "mechanisms[0]", {
        pressureAngleWarnDeg: 30,
        pressureAngleCriticalDeg: 45,
      });
      expect(resOpen.closes).toBe(true);
      expect(resOpen.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(resOpen.memberRange?.unit).toBe("deg");
      expect((resOpen.memberRange?.max ?? 0) - (resOpen.memberRange?.min ?? 0)).toBeCloseTo(15, 1);

      // A lift 0 (dwell), open ha v > 0 e crossed ha v < 0 (simmetrici rispetto a O → P = +u)
      const sOpen = evaluateCamAt(openCam, 0);
      const sCross = evaluateCamAt(crossedCam, 0);
      expect(sOpen.contactPoint[1]).toBeGreaterThan(0);
      expect(sCross.contactPoint[1]).toBeCloseTo(-sOpen.contactPoint[1], 6);

      if (contact !== "flat") {
        // Distanza dal fulcro uguale ad arm_length
        const len = Math.hypot(sOpen.followerPoint[0] - 32, sOpen.followerPoint[1]);
        expect(len).toBeCloseTo(30, 8);
      } else {
        expect(sOpen.pressureAngleDeg).toBe(0);
      }
    }
  });
});

describe("diagnostica delle camme (schema_json.md §5.4)", () => {
  const opts = { pressureAngleWarnDeg: 30, pressureAngleCriticalDeg: 45 };

  it("angolo di pressione: avviso sopra warn, errore sopra critical", () => {
    // Salita ripida: 12 mm in 60° su base_radius 10 mm
    const steep = makeCam({
      base_radius: 10,
      phases: [
        { from_deg: 0, to_deg: 60, law: "cycloidal", to_lift: 12 },
        { from_deg: 60, to_deg: 240, law: "cycloidal", to_lift: 0 },
        { from_deg: 240, to_deg: 360, law: "dwell", to_lift: 0 },
      ],
    });
    const rCrit = analyzeRadialCam(steep, 1, "mechanisms[0]", opts);
    expect(rCrit.diagnostics.map((d) => `${d.severity}:${d.code}`)).toContain(
      "error:cam_pressure_angle_critical",
    );

    // Con soglia warn abbassata su camma moderata → warning
    const moderate = makeCam();
    const rWarn = analyzeRadialCam(moderate, 1, "mechanisms[0]", {
      pressureAngleWarnDeg: 10,
      pressureAngleCriticalDeg: 45,
    });
    expect(rWarn.diagnostics.map((d) => `${d.severity}:${d.code}`)).toContain(
      "warning:cam_pressure_angle_high",
    );
  });

  it("ritorno positive controlla l'angolo di pressione anche in discesa", () => {
    // Salita dolce (240°), discesa ripidissima (40°)
    const phases: CamPhase[] = [
      { from_deg: 0, to_deg: 240, law: "cycloidal", to_lift: 10 },
      { from_deg: 240, to_deg: 280, law: "cycloidal", to_lift: 0 },
      { from_deg: 280, to_deg: 360, law: "dwell", to_lift: 0 },
    ];
    const camGrav = makeCam({ base_radius: 15, phases });
    const camPos = makeCam({
      base_radius: 15,
      phases,
      follower: { ...makeCam().follower, return: "positive" },
    });
    const rGrav = analyzeRadialCam(camGrav, 1, "mechanisms[0]", opts);
    const rPos = analyzeRadialCam(camPos, 1, "mechanisms[0]", opts);
    expect(rGrav.derived.max_pressure_angle_deg).toBeLessThan(20);
    expect(rPos.derived.max_pressure_angle_deg).toBeGreaterThan(45);
    expect(rPos.diagnostics.map((d) => d.code)).toContain("cam_pressure_angle_critical");
  });

  it("sottotaglio curvatura: rullo troppo grande e cedente piatto su profilo concavo", () => {
    const bigRoller = makeCam({
      base_radius: 8,
      follower: {
        motion: "translating",
        contact: "roller",
        roller_radius: 12,
        direction: [0, 1],
        return: "gravity",
      },
      phases: [
        { from_deg: 0, to_deg: 45, law: "cycloidal", to_lift: 10 },
        { from_deg: 45, to_deg: 90, law: "cycloidal", to_lift: 0 },
        { from_deg: 90, to_deg: 360, law: "dwell", to_lift: 0 },
      ],
    });
    const rRoller = analyzeRadialCam(bigRoller, 1, "mechanisms[0]", opts);
    expect(rRoller.diagnostics.map((d) => d.code)).toContain("cam_curvature_undercut");

    const flatConcave = makeCam({
      base_radius: 6,
      follower: { motion: "translating", contact: "flat", direction: [0, 1], return: "gravity" },
      phases: [
        { from_deg: 0, to_deg: 45, law: "cycloidal", to_lift: 12 },
        { from_deg: 45, to_deg: 90, law: "cycloidal", to_lift: 0 },
        { from_deg: 90, to_deg: 360, law: "dwell", to_lift: 0 },
      ],
    });
    const rFlat = analyzeRadialCam(flatConcave, 1, "mechanisms[0]", opts);
    expect(rFlat.diagnostics.map((d) => d.code)).toContain("cam_curvature_undercut");
  });

  it("offset oltre il cerchio di passo e cedente oscillante non chiudibile", () => {
    const badOffset = makeCam({
      base_radius: 10,
      follower: {
        motion: "translating",
        contact: "roller",
        roller_radius: 2,
        offset: 13,
        direction: [0, 1],
        return: "gravity",
      },
    });
    const rOff = analyzeRadialCam(badOffset, 1, "mechanisms[0]", opts);
    expect(rOff.closes).toBe(false);
    expect(rOff.diagnostics.map((d) => d.code)).toEqual(["cam_offset_exceeds_base"]);

    const badOsc = makeCam({
      base_radius: 15,
      follower: {
        motion: "oscillating",
        contact: "knife",
        pivot: [50, 0],
        arm_length: 10,
        assembly_branch: "open",
        return: "gravity",
      },
    });
    const rOsc = analyzeRadialCam(badOsc, 1, "mechanisms[0]", opts);
    expect(rOsc.closes).toBe(false);
    expect(rOsc.diagnostics.map((d) => d.code)).toEqual(["cam_follower_not_closing"]);

    // Cedente piatto oscillante che supera γ = 90° → cam_follower_not_closing
    const flatOver90 = makeCam({
      base_radius: 14,
      follower: {
        motion: "oscillating",
        contact: "flat",
        pivot: [20, 0], // gamma0 = asin(14/20) ≈ 44,4°
        arm_length: 30,
        assembly_branch: "open",
        return: "gravity",
      },
      phases: [
        { from_deg: 0, to_deg: 180, law: "cycloidal", to_lift: 50 }, // 44,4° + 50° > 90°
        { from_deg: 180, to_deg: 360, law: "cycloidal", to_lift: 0 },
      ],
    });
    const rFlat90 = analyzeRadialCam(flatOver90, 1, "mechanisms[0]", opts);
    expect(rFlat90.closes).toBe(false);
    expect(rFlat90.diagnostics.map((d) => d.code)).toEqual(["cam_follower_not_closing"]);
  });

  it("fase snap: rampa di scarico rapido senza falsi errori di pressione o curvatura", () => {
    const snapCam = makeCam({
      base_radius: 14,
      phases: [
        { from_deg: 0, to_deg: 180, law: "cycloidal", to_lift: 8 },
        { from_deg: 180, to_deg: 190, law: "snap", to_lift: 0 },
        { from_deg: 190, to_deg: 360, law: "dwell", to_lift: 0 },
      ],
    });
    const res = analyzeRadialCam(snapCam, 1, "mechanisms[0]", opts);
    expect(res.closes).toBe(true);
    expect(res.diagnostics).toEqual([]);
    // A metà della rampa snap (185°), l'alzata è a metà (4 mm)
    expect(solveRadialCam(snapCam, 185).lift).toBeCloseTo(4, 6);
  });
});

describe("proprietà delle camme (fast-check)", () => {
  it("periodicità 360°, cerchio base in dwell e distanza rullo esatta", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 8, max: 30, noNaN: true }),
        fc.double({ min: 1, max: 5, noNaN: true }),
        fc.double({ min: 1, max: 10, noNaN: true }),
        fc.double({ min: -720, max: 720, noNaN: true }),
        (baseRadius, rollerRadius, lift, psi) => {
          const cam = makeCam({
            base_radius: baseRadius,
            follower: {
              motion: "translating",
              contact: "roller",
              roller_radius: rollerRadius,
              offset: 0,
              direction: [0, 1],
              return: "gravity",
            },
            phases: [
              { from_deg: 0, to_deg: 90, law: "dwell", to_lift: 0 },
              { from_deg: 90, to_deg: 210, law: "cycloidal", to_lift: lift },
              { from_deg: 210, to_deg: 330, law: "cycloidal", to_lift: 0 },
              { from_deg: 330, to_deg: 360, law: "dwell", to_lift: 0 },
            ],
          });
          const a = evaluateCamAt(cam, psi);
          const b = evaluateCamAt(cam, psi + 360);
          expect(a.profilePoint[0]).toBeCloseTo(b.profilePoint[0], 9);
          expect(a.profilePoint[1]).toBeCloseTo(b.profilePoint[1], 9);
          const rollerDist = Math.hypot(
            a.followerPoint[0] - a.contactPoint[0],
            a.followerPoint[1] - a.contactPoint[1],
          );
          expect(rollerDist).toBeCloseTo(rollerRadius, 9);
          // Su dwell a lift 0 (psi = 45°), il profilo sta esattamente sul cerchio base
          const dwell = evaluateCamAt(cam, 45);
          expect(Math.hypot(dwell.profilePoint[0], dwell.profilePoint[1])).toBeCloseTo(
            baseRadius,
            9,
          );
          expect(dwell.pressureAngleDeg).toBeCloseTo(0, 9);
        },
      ),
      { numRuns: 50 },
    );
  });
});

function hasSelfIntersection(pts: readonly (readonly [number, number])[]): boolean {
  const m = pts.length;
  for (let i = 0; i < m; i++) {
    const a1 = pts[i] as readonly [number, number];
    const a2 = pts[(i + 1) % m] as readonly [number, number];
    const dax = a2[0] - a1[0];
    const day = a2[1] - a1[1];
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      const b1 = pts[j] as readonly [number, number];
      const b2 = pts[(j + 1) % m] as readonly [number, number];
      const dbx = b2[0] - b1[0];
      const dby = b2[1] - b1[1];
      const denom = dax * dby - day * dbx;
      if (Math.abs(denom) <= 1e-12) continue;
      const rx = b1[0] - a1[0];
      const ry = b1[1] - a1[1];
      const t = (rx * dby - ry * dbx) / denom;
      const u = (rx * day - ry * dax) / denom;
      if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) return true;
    }
  }
  return false;
}

describe("profilo 2D camme snap con rullo: nessuna auto-intersezione (ricciolo)", () => {
  it("cam_beak del picchio non ha auto-intersezioni né punte oltre il raggio fisico", () => {
    const wpPath = resolve(
      import.meta.dirname,
      "../../../fixtures/woodpecker_cam_wave_rack.automa.json",
    );
    const wp = JSON.parse(readFileSync(wpPath, "utf8")) as Automa;
    const camBeak = wp.mechanisms.find(
      (m): m is RadialCam => m.kind === "radial_cam" && m.id === "cam_beak",
    );
    expect(camBeak).toBeDefined();
    if (!camBeak) return;

    const { profile, valid } = camProfile2D(camBeak, 360);
    expect(valid).toBe(true);
    expect(hasSelfIntersection(profile)).toBe(false);
    // Il raggio fisico in cima (alzata 12°, senza il ricciolo spurio a 18,95 mm) è ~17,57 mm
    const maxR = Math.max(...profile.map((p) => Math.hypot(p[0], p[1])));
    expect(maxR).toBeLessThan(17.7);
    expect(maxR).toBeGreaterThan(17.4);
  });

  it("camma snap traslante a rullo non presenta auto-intersezioni", () => {
    const cam = makeCam({
      base_radius: 14,
      follower: {
        motion: "translating",
        contact: "roller",
        roller_radius: 3,
        offset: 0,
        direction: [0, 1],
        return: "gravity",
      },
      phases: [
        { from_deg: 0, to_deg: 60, law: "dwell", to_lift: 0 },
        { from_deg: 60, to_deg: 240, law: "cycloidal", to_lift: 8 },
        { from_deg: 240, to_deg: 255, law: "snap", to_lift: 0 },
        { from_deg: 255, to_deg: 360, law: "dwell", to_lift: 0 },
      ],
    });
    const { profile, valid } = camProfile2D(cam, 360);
    expect(valid).toBe(true);
    expect(hasSelfIntersection(profile)).toBe(false);
    const maxR = Math.max(...profile.map((p) => Math.hypot(p[0], p[1])));
    expect(maxR).toBeLessThanOrEqual(22.05);
  });
});
