import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Automa } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  buildKinematicGraph,
  evaluateAt,
  type MultiPhaseWave,
  motionSeries,
  rackDisplacement,
  rackEngagementMargin,
  rackMeshPhaseOffset,
  rackPinionGeometry,
  rackProfile2D,
  rackTotalTravel,
  solveWave,
} from "../src";

const FIXTURE = resolve(import.meta.dirname, "../../../fixtures/pedestal_head_and_leg.automa.json");
const example = (): Automa => JSON.parse(readFileSync(FIXTURE, "utf8")) as Automa;

describe("onde multi-fase (multi_phase_wave)", () => {
  it("tail_wave dell'esempio abilitata: 4 segmenti sfasati di 45° e escursione ±4 mm", () => {
    const doc = example();
    const wave = doc.mechanisms.find((m) => m.id === "tail_wave") as MultiPhaseWave;
    wave.enabled = true;
    wave.placement = "internal";
    doc.motions.push({
      id: "tail_seg_2",
      target: { mechanism_id: "tail_wave", member: "segment_2" },
      kind: "translate",
      params: { amplitude_mm: 8, period_deg: 360 },
    });
    const report = analyzeProject(doc);
    expect(report.valid).toBe(true);
    const derived = report.derived?.mechanisms.find((m) => m.id === "tail_wave");
    expect(derived?.status).toBe("ok");
    expect(Object.keys(derived?.members ?? {})).toEqual([
      "segment_0",
      "segment_1",
      "segment_2",
      "segment_3",
    ]);
    expect(derived?.members.segment_0?.min).toBeCloseTo(-4, 2);
    expect(derived?.members.segment_0?.max).toBeCloseTo(4, 2);
    expect(derived?.members.segment_0?.unit).toBe("mm");

    const mo = report.derived?.motions.find((m) => m.id === "tail_seg_2");
    expect(mo?.status).toBe("ok");
    expect(mo?.amplitude_obtained).toBeCloseTo(8, 2);

    const graph = buildKinematicGraph(doc);
    const state = evaluateAt(doc, graph, 0);
    const ws = state.mechanisms.find((m) => m.id === "tail_wave");
    expect(ws?.wavePose?.closed).toBe(true);
    expect(ws?.wavePose?.segments).toHaveLength(4);
    expect(ws?.wavePose?.segments.map((s) => s.axialOffset)).toEqual([0, 8, 16, 24]);
    expect(ws?.wavePose?.segments.map((s) => s.phiDeg)).toEqual([0, 45, 90, 135]);
  });

  it("stadio four_bar: propaga Grashof, angolo di trasmissione ed espone rocker o coupler_point", () => {
    const doc = example();
    doc.mount.size = [180, 180, 100];
    doc.mount.safe_zone = { min: [-80, -80, 5], max: [80, 80, 90] };
    doc.mount.forbidden_zones = [];
    doc.parts = [];
    const wave = doc.mechanisms.find((m) => m.id === "tail_wave") as MultiPhaseWave;
    wave.enabled = true;
    wave.placement = "internal";
    wave.axial_position = -70;
    wave.pitch = 6;
    wave.stage = {
      kind: "four_bar",
      crank: 10,
      coupler: 40,
      rocker: 30,
      ground_pivot: [38, 0],
      assembly_branch: "open",
    };
    doc.motions.push({
      id: "wave_rocker",
      target: { mechanism_id: "tail_wave", member: "segment_1" },
      kind: "oscillate",
      params: { amplitude_deg: 43, period_deg: 360 },
    });
    const report = analyzeProject(doc);
    expect(report.valid).toBe(true);
    const derived = report.derived?.mechanisms.find((m) => m.id === "tail_wave");
    expect(derived?.four_bar?.class).toBe("crank_rocker");
    expect(derived?.members.segment_1?.unit).toBe("deg");
    expect(report.derived?.motions.find((m) => m.id === "wave_rocker")?.status).toBe("ok");

    // Con coupler_point il membro diventa un punto [u, v] compatibile con moto path
    wave.stage.coupler_point = { along: 20, normal: -10 };
    doc.motions[doc.motions.length - 1] = {
      id: "wave_path",
      target: { mechanism_id: "tail_wave", member: "segment_0" },
      kind: "path",
      keys: [
        { theta_deg: 0, value: [20, 0] },
        { theta_deg: 360, value: [20, 10] },
        { theta_deg: 720, value: [20, 0] },
      ],
    };
    const rPath = analyzeProject(doc);
    expect(rPath.valid).toBe(true);
    const moPath = rPath.derived?.motions.find((m) => m.id === "wave_path");
    expect(moPath?.status).toBe("ok");
  });

  it("stadio non chiudibile o collare piccolo: propaga gli errori/avvisi dello stadio", () => {
    const doc = example();
    doc.mount.size = [180, 180, 100];
    doc.mount.safe_zone = { min: [-80, -80, 5], max: [80, 80, 90] };
    doc.mount.forbidden_zones = [];
    doc.parts = [];
    const wave = doc.mechanisms.find((m) => m.id === "tail_wave") as MultiPhaseWave;
    wave.enabled = true;
    wave.placement = "internal";
    wave.axial_position = -70;
    wave.pitch = 6;
    wave.stage = {
      kind: "four_bar",
      crank: 30,
      coupler: 10,
      rocker: 10,
      ground_pivot: [35, 0],
      assembly_branch: "open",
    };
    const rBad = analyzeProject(doc);
    expect(rBad.valid).toBe(false);
    expect(rBad.issues.map((i) => i.code)).toContain("four_bar_not_closing");
    expect(rBad.issues.find((i) => i.code === "four_bar_not_closing")?.path).toMatch(/\.stage$/);
    expect(rBad.derived?.mechanisms.find((m) => m.id === "tail_wave")?.status).toBe("not_closing");
  });

  it("proprietà (fast-check): lo stadio n a φ coincide con lo stadio 0 a φ + n·phase_step", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 12, noNaN: true }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        fc.double({ min: -720, max: 720, noNaN: true }),
        (radius, phaseStep, phi) => {
          const wave: MultiPhaseWave = {
            id: "w",
            kind: "multi_phase_wave",
            enabled: true,
            placement: "external",
            shaft_id: "s",
            axial_position: 0,
            u_axis: [0, 1, 0],
            stage: { kind: "scotch_yoke", crank_radius: radius, direction: [1, 0] },
            segment_count: 5,
            phase_step_deg: phaseStep,
            pitch: 6,
          };
          const pose = solveWave(wave, phi);
          expect(pose.closed).toBe(true);
          for (const seg of pose.segments) {
            const shifted = solveWave(wave, phi + seg.index * phaseStep).segments[0];
            expect(seg.output?.value).toBeCloseTo(shifted?.output?.value as number, 9);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("pignone-cremagliera (rack_pinion)", () => {
  it("geometria ISO 53: raggio primitivo, linea primitiva con shift e ricoprimento standard", () => {
    // Caso standard z = 20, m = 1, α = 20°, x = 0 → ε ≈ 1,769
    const g = rackPinionGeometry({
      module: 1,
      pressureAngleDeg: 20,
      teethPinion: 20,
      profileShiftPinion: 0,
      rackLength: 80,
    });
    expect(g.pinion.pitchRadius).toBeCloseTo(10, 9);
    expect(g.pitchLineDistance).toBeCloseTo(10, 9);
    expect(g.pitch).toBeCloseTo(Math.PI, 9);
    expect(g.pinion.undercut).toBe(false);
    expect(g.contactRatio).toBeCloseTo(1.769, 2);

    // Con spostamento x = +0.5 la linea primitiva si allontana di 0.5·m
    const gs = rackPinionGeometry({
      module: 2,
      pressureAngleDeg: 20,
      teethPinion: 12,
      profileShiftPinion: 0.5,
      rackLength: 100,
    });
    expect(gs.pitchLineDistance).toBeCloseTo(12 + 1, 9);
    expect(gs.pinion.undercut).toBe(false);

    // Caso limite x > 1: il tratto di approccio viene limitato a 0 senza sottrarre dal recesso
    const gx = rackPinionGeometry({
      module: 1,
      pressureAngleDeg: 20,
      teethPinion: 20,
      profileShiftPinion: 1.2,
      rackLength: 80,
    });
    expect(gx.contactRatio).toBeGreaterThan(0);

    // Allineamento di fase pignone-cremagliera per z mod 4 ∈ {0, 1, 2, 3}
    const p = Math.PI * 2;
    expect(rackMeshPhaseOffset(20, 2)).toBeCloseTo(0.5 * p, 9);
    expect(rackMeshPhaseOffset(17, 2)).toBeCloseTo(-0.25 * p, 9);
    expect(rackMeshPhaseOffset(18, 2)).toBeCloseTo(0, 9);
    expect(rackMeshPhaseOffset(19, 2)).toBeCloseTo(0.25 * p, 9);
  });

  it("profilo 2D della cremagliera chiuso, nei limiti di rack_length e con denti verso il pignone", () => {
    const g = rackPinionGeometry({
      module: 1.5,
      pressureAngleDeg: 20,
      teethPinion: 18,
      profileShiftPinion: 0,
      rackLength: 30,
    });
    const pts = rackProfile2D(g, { backlash: 0.1 });
    expect(pts.length).toBeGreaterThan(20);
    const us = pts.map((p) => p[0]);
    const vs = pts.map((p) => p[1]);
    expect(Math.min(...us)).toBeCloseTo(-15, 6);
    expect(Math.max(...us)).toBeCloseTo(15, 6);
    // Punta dei denti a v = −pitchLineDistance + m, dorso sotto vRoot
    expect(Math.max(...vs)).toBeCloseTo(-g.pitchLineDistance + 1.5, 6);
    expect(Math.min(...vs)).toBeCloseTo(-g.pitchLineDistance - (1.25 + 1.5) * 1.5, 6);
  });

  it("z dispari (17) con uCenter = −s(P)/2 mantiene i denti allineati al pignone sul tratto comune", () => {
    const g = rackPinionGeometry({
      module: 1,
      pressureAngleDeg: 20,
      teethPinion: 17,
      profileShiftPinion: 0,
      rackLength: 80,
    });
    // Su 1 giro: s(360°) = 17π, quindi u0 = −8,5π (multiplo semintero del passo!)
    const u0 = (-17 * Math.PI) / 2;
    const centered = rackProfile2D(g, { backlash: 0.1, uCenter: 0 });
    const shifted = rackProfile2D(g, { backlash: 0.1, uCenter: u0 });
    expect(Math.min(...shifted.map((p) => p[0]))).toBeCloseTo(u0 - 40, 6);
    expect(Math.max(...shifted.map((p) => p[0]))).toBeCloseTo(u0 + 40, 6);

    // Nel tratto comune interno (es. u ∈ [-30, +5]) tutti i vertici dei denti coincidono esattamente.
    const inner = (pts: readonly (readonly [number, number])[]) =>
      pts
        .filter(([u, v]) => u > -30 && u < 5 && v > -g.pitchLineDistance - 1.3)
        .map(([u, v]) => [Math.round(u * 1e6) / 1e6, Math.round(v * 1e6) / 1e6]);
    expect(inner(shifted)).toEqual(inner(centered));
  });

  it("soglia rack_travel_exceeds_length sul confine rack_length − 2·c", () => {
    // m = 1, z = 18, x = 0 → corsa 1 giro = 18π ≈ 56,549 mm; c = 6 + π/2 ≈ 7,571 mm → min L ≈ 71,690 mm
    const g = rackPinionGeometry({
      module: 1,
      pressureAngleDeg: 20,
      teethPinion: 18,
      profileShiftPinion: 0,
      rackLength: 80,
    });
    const margin = rackEngagementMargin(g);
    expect(margin).toBeCloseTo(6 + Math.PI / 2, 6);
    const minLen = 18 * Math.PI + 2 * margin;

    const makeDoc = (rackLength: number) => {
      const doc = example();
      doc.transmissions.push({
        id: "rack_bound",
        kind: "rack_pinion",
        driver_shaft_id: "shaft_cam", // k = 1/2 → 1 giro su 720°
        axial_position: 10,
        module: 1,
        pressure_angle_deg: 20,
        face_width: 5,
        teeth_pinion: 18,
        profile_shift_pinion: 0,
        rack_direction: [0, 1, 0],
        rack_length: rackLength,
      });
      return doc;
    };

    const below = analyzeProject(makeDoc(minLen - 0.1));
    expect(below.issues.map((i) => i.code)).toContain("rack_travel_exceeds_length");

    const above = analyzeProject(makeDoc(minLen + 0.1));
    expect(above.issues.map((i) => i.code)).not.toContain("rack_travel_exceeds_length");
  });

  it("integrazione in analyzeProject, diagnostica rack_travel_exceeds_length, evaluateAt e moti", () => {
    const doc = example();
    doc.mount.size = [180, 200, 120];
    doc.mount.safe_zone = { min: [-80, -90, 5], max: [80, 90, 110] };
    doc.mount.forbidden_zones = [];
    doc.parts = [];
    // Pignone su shaft_cam (k = +1/2, 1 giro sul periodo 720°): m = 1, z = 18 → corsa 1 giro = 18π ≈ 56,55 mm
    doc.transmissions.push({
      id: "rack_cam",
      kind: "rack_pinion",
      driver_shaft_id: "shaft_cam",
      axial_position: 10,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 5,
      teeth_pinion: 18,
      profile_shift_pinion: 0,
      rack_direction: [0, 1, 0],
      rack_length: 40, // < 56,55 mm → avviso rack_travel_exceeds_length
    });
    doc.motions.push({
      id: "rack_linear",
      target: { transmission_id: "rack_cam", member: "rack" },
      kind: "translate",
      keys: [
        { theta_deg: 0, value: 0 },
        { theta_deg: 720, value: 18 * Math.PI, law: "linear" },
      ],
    });
    const report = analyzeProject(doc);
    expect(report.valid).toBe(true);
    expect(report.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "warning:rack_travel_exceeds_length",
    );
    const derived = report.derived?.transmissions.find((t) => t.id === "rack_cam");
    expect(derived?.kind).toBe("rack_pinion");
    if (derived?.kind === "rack_pinion") {
      expect(derived.total_travel).toBeCloseTo(18 * Math.PI, 4);
    }

    // Il moto lineare esatto sulla cremagliera ha scostamento 0
    const mo = report.derived?.motions.find((m) => m.id === "rack_linear");
    expect(mo?.status).toBe("ok");
    expect(mo?.max_deviation).toBeCloseTo(0, 6);

    const graph = buildKinematicGraph(doc);
    const sMid = evaluateAt(doc, graph, 360);
    expect(sMid.racks.get("rack_cam")).toBeCloseTo(9 * Math.PI, 6);
    const rackMotion = doc.motions.find((m) => m.id === "rack_linear");
    const series = rackMotion ? motionSeries(doc, graph, rackMotion) : null;
    expect(series?.obtained[0]).toBeCloseTo(0, 9);
    expect(series?.obtained[series.obtained.length - 1]).toBeCloseTo(18 * Math.PI, 6);
  });

  it("proprietà (fast-check): s(θ) lineare, s(0) = 0 e corsa su 360° = π·m·z·|k|", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 4, noNaN: true }),
        fc.integer({ min: 8, max: 40 }),
        fc.double({ min: -3, max: 3, noNaN: true }).filter((k) => Math.abs(k) > 0.05),
        fc.double({ min: -720, max: 720, noNaN: true }),
        (m, z, k, theta) => {
          const t = { module: m, teeth_pinion: z };
          expect(rackDisplacement(t, k, 0)).toBeCloseTo(0, 12);
          expect(rackDisplacement(t, k, -theta)).toBeCloseTo(-rackDisplacement(t, k, theta), 9);
          expect(rackTotalTravel(t, k, 360)).toBeCloseTo(Math.PI * m * z * Math.abs(k), 9);
        },
      ),
      { numRuns: 40 },
    );
  });
});
