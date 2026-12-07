import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeProject, camProfile2D, solvePlanar } from "@da/core";
import { type Automa, Mechanism } from "@da/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultFor, type Schema, unionOptions } from "../project/schemaForm";
import { useProject } from "../project/store";
import { motionTracks, timelineMarkers } from "../timeline/markers";
import { clampTheta, degreesPerSecond, useTimeline, wrapTheta } from "../timeline/store";
import {
  camShapes,
  couplerTrace,
  type DrawableMechanism,
  isPlanarMechanism,
  listPlanes,
  mechanismBounds,
  mechanismShapes,
  type PlanarDrawable,
  planeForPath,
  shapeBounds,
  waveShapes,
} from "./scene";

const fixturePath = "../../../../fixtures/pedestal_head_and_leg.automa.json";
const m2FixturePath = "../../../../fixtures/woodpecker_cam_wave_rack.automa.json";
const example = (): Automa =>
  JSON.parse(readFileSync(fileURLToPath(new URL(fixturePath, import.meta.url)), "utf8"));
const m2Example = (): Automa =>
  JSON.parse(readFileSync(fileURLToPath(new URL(m2FixturePath, import.meta.url)), "utf8"));

describe("piani del progetto", () => {
  it("esempio: camma, 4-bar e coppia cilindrica disegnabili, onda disattivata con nota", () => {
    const planes = listPlanes(example());
    expect(planes.map((p) => [p.key, p.kind])).toEqual([
      ["m:cam_head", "mechanisms"],
      ["m:leg_4bar", "mechanisms"],
      ["m:tail_wave", "unavailable"],
      ["t:gear_main_to_cam", "spur_pair"],
    ]);
    expect(planes[2]?.note).toMatch(/disattivato/);
    expect(planeForPath(planes, ["mechanisms", 0])?.key).toBe("m:cam_head");
    expect(planeForPath(planes, ["mechanisms", 1, "crank"])?.key).toBe("m:leg_4bar");
    expect(planeForPath(planes, ["transmissions", 0])?.key).toBe("t:gear_main_to_cam");
    expect(planeForPath(planes, ["meta"])).toBeNull();
  });

  it("fixture M2: camma oscillante, onda multi-fase e cremagliera tutte disegnabili", () => {
    const doc = m2Example();
    const planes = listPlanes(doc);
    expect(planes.map((p) => [p.key, p.kind])).toEqual([
      ["m:cam_beak", "mechanisms"],
      ["m:crest_wave", "mechanisms"],
      ["t:rack_slide", "rack_pinion"],
    ]);
    const cam = doc.mechanisms[0];
    if (cam?.kind === "radial_cam") {
      const prof = camProfile2D(cam, 180).profile;
      const shapes = camShapes(cam, 90, prof, 3);
      expect(shapes.length).toBeGreaterThan(5);
      const b = mechanismBounds(cam, 3, 15, prof);
      expect(b.every(Number.isFinite)).toBe(true);
    }
    const wave = doc.mechanisms[1];
    if (wave?.kind === "multi_phase_wave") {
      const shapes = waveShapes(wave, 45, 3);
      expect(shapes.length).toBeGreaterThan(10);
    }
  });

  it("meccanismi sullo stesso albero, quota e asse u condividono il piano", () => {
    const doc = example();
    const leg = doc.mechanisms[1] as DrawableMechanism;
    doc.mechanisms.push({ ...leg, id: "leg_bis", phase_offset_deg: 180, layer: 1 });
    doc.mechanisms.push({ ...leg, id: "leg_other", axial_position: 80 });
    const planes = listPlanes(doc).filter((p) => p.kind === "mechanisms");
    expect(planes.map((p) => p.label)).toEqual(["cam_head", "leg_4bar + leg_bis", "leg_other"]);
    expect(planes[1]?.paths).toEqual([
      ["mechanisms", 1],
      ["mechanisms", 3],
    ]);
  });
});

describe("forme dei meccanismi", () => {
  const drawable = unionOptions(Mechanism as unknown as Schema)
    .map((o) => defaultFor(o.schema) as DrawableMechanism)
    .filter((m): m is PlanarDrawable => isPlanarMechanism(m));

  it("ogni tipo planare dà forme finite a ogni angolo, dentro l'ingombro del giro", () => {
    expect(drawable.map((m) => m.kind).sort()).toEqual(
      [
        "crank_direct",
        "eccentric",
        "four_bar",
        "scotch_yoke",
        "slider_crank",
        "slotted_lever",
      ].sort(),
    );
    for (const m of drawable) {
      const box = mechanismBounds(m, 2);
      expect(box.every(Number.isFinite), m.kind).toBe(true);
      for (const phi of [0, 37, 90, 211, 300]) {
        const b = shapeBounds(mechanismShapes(m, solvePlanar(m, phi), 2));
        expect(b[0], m.kind).toBeGreaterThanOrEqual(box[0] - 1e-6 - 0.1 * (box[2] - box[0]));
        expect(b[2], m.kind).toBeLessThanOrEqual(box[2] + 1e-6 + 0.1 * (box[2] - box[0]));
      }
    }
  });

  it("4-bar dell'esempio: membri, giunti, perni e traiettoria del punto di biella", () => {
    const leg = example().mechanisms[1] as PlanarDrawable;
    const shapes = mechanismShapes(leg, solvePlanar(leg, 0), 4);
    const links = shapes.filter((s) => s.kind === "line" && s.role === "link");
    expect(links).toHaveLength(3);
    expect(shapes.filter((s) => s.kind === "joint")).toHaveLength(3);
    expect(shapes.filter((s) => s.kind === "pivot")).toHaveLength(2);
    const [trace, ...rest] = couplerTrace(leg);
    expect(rest).toEqual([]);
    expect(trace?.closed).toBe(true);
    expect(trace?.pts).toHaveLength(180);
  });

  it("posa che non si chiude: manovella in allarme, nessun membro", () => {
    const leg = { ...(example().mechanisms[1] as PlanarDrawable), crank: 35 };
    const pose = solvePlanar(leg, 0);
    expect(pose.closed).toBe(false);
    const shapes = mechanismShapes(leg, pose, 4);
    expect(shapes.some((s) => s.kind === "line" && s.role === "alarm")).toBe(true);
    expect(shapes.some((s) => s.kind === "line" && s.role === "link")).toBe(false);
    // Si chiude solo su due archi (|A - G| tra 10 e 70 mm): due tratti aperti, nessuna corda.
    const traces = couplerTrace(leg);
    expect(traces).toHaveLength(2);
    expect(traces.every((t) => !t.closed && t.pts.length > 10)).toBe(true);
  });
});

describe("timeline", () => {
  beforeEach(() => useTimeline.getState().reset());
  const state = () => useTimeline.getState();

  it("θ resta nel periodo: lo scrub arriva alla fine, il passo riparte da capo", () => {
    expect(clampTheta(800, 720)).toBe(720);
    expect(clampTheta(-5, 720)).toBe(0);
    expect(clampTheta(Number.NaN, 720)).toBe(0);
    expect(wrapTheta(725, 720)).toBe(5);
    expect(wrapTheta(-2, 720)).toBe(718);
    state().advance(-2, 720);
    expect(state().thetaDeg).toBe(718);
    state().advance(2, 720);
    expect(state().thetaDeg).toBe(720);
    state().advance(2, 720);
    expect(state().thetaDeg).toBe(2);
    state().setTheta(720, 720);
    state().advance(-2, 720);
    expect(state().thetaDeg).toBe(718);
  });

  it("riproduzione al regime del drive: 12 rpm = 72°/s", () => {
    expect(degreesPerSecond(12)).toBe(72);
    expect(degreesPerSecond(null)).toBe(60);
  });

  it("marcatori: il θ di un meccanismo si ripete a ogni giro della manovella", () => {
    const doc = example();
    // Soglia del progetto alzata: μ minimo 44,4° a φ = 0, cioè θ = 0 (albero principale a k = −1).
    if (doc.simulation_overrides) doc.simulation_overrides.transmission_angle_min_deg = 50;
    const report = analyzeProject(doc);
    const markers = timelineMarkers(report, 720);
    expect(markers.map((m) => [m.code, m.thetaDeg])).toEqual([
      ["four_bar_transmission_angle", 0],
      ["four_bar_transmission_angle", 360],
    ]);
    // Un problema non legato a una manovella resta anche alla fine esatta del periodo.
    report.issues.push({
      code: "motion_peak",
      severity: "warning",
      path: "motions[1]",
      message: "scarto massimo a fine periodo",
      theta_deg: 720,
    });
    expect(timelineMarkers(report, 720).at(-1)).toMatchObject({
      code: "motion_peak",
      thetaDeg: 720,
    });
  });

  it("aprire un progetto riporta la timeline a 0 e ferma la riproduzione", () => {
    state().setTheta(300, 720);
    state().setPlaying(true);
    useProject.getState().load(example() as unknown as Record<string, unknown>, null);
    expect(state()).toMatchObject({ thetaDeg: 0, playing: false });
  });

  it("tracce dei moti: curve solo per i moti valutabili", () => {
    const tracks = motionTracks(analyzeProject(example()));
    expect(tracks.map((t) => [t.id, t.series !== null])).toEqual([
      ["head_lift", true],
      ["leg_swing", true],
    ]);
    expect(tracks[1]?.series?.thetas.at(-1)).toBe(720);
  });
});
