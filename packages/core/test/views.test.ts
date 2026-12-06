/** Funzioni del core per la timeline e le viste 2D (PR web-timeline-2d). */
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  buildKinematicGraph,
  crankCycle,
  motionSeries,
  type PlanarMechanism,
  spurPairPlane,
  transmissionAngleDeg,
} from "../src";
import { example } from "./helpers";

describe("curve dei moti", () => {
  const doc = example();
  const graph = buildKinematicGraph(doc);
  const report = analyzeProject(doc);

  it("leg_swing: voluto e ottenuto sul periodo, lo scarto è quello del report", () => {
    const motion = doc.motions.find((m) => m.id === "leg_swing");
    const series = motion && motionSeries(doc, graph, motion);
    expect(series?.unit).toBe("deg");
    expect(series?.thetas[0]).toBe(0);
    expect(series?.thetas.at(-1)).toBe(720);
    expect(series?.obtained).toHaveLength(series?.thetas.length ?? 0);
    const deviations = (series?.thetas ?? []).map((_, j) =>
      Math.abs((series?.obtained[j] as number) - (series?.desired[j] as number)),
    );
    const derived = report.derived?.motions.find((m) => m.id === "leg_swing");
    expect(Math.max(...deviations)).toBeCloseTo(derived?.max_deviation ?? -1, 12);
  });

  it("moti valutabili (camma) e non valutabili (meccanismo disattivato)", () => {
    const head = doc.motions.find((m) => m.id === "head_lift");
    const headSeries = head ? motionSeries(doc, graph, head) : null;
    expect(headSeries).not.toBeNull();
    expect(headSeries?.unit).toBe("mm");
    const leg = doc.mechanisms.find((m) => m.id === "leg_4bar");
    if (leg) leg.enabled = false;
    const swing = doc.motions.find((m) => m.id === "leg_swing");
    expect(swing && motionSeries(doc, buildKinematicGraph(doc), swing)).toBeNull();
  });
});

describe("pose per la vista 2D", () => {
  const leg = example().mechanisms.find((m) => m.id === "leg_4bar") as PlanarMechanism;
  const report = analyzeProject(example());
  const fourBar = report.derived?.mechanisms.find((m) => m.id === "leg_4bar")?.four_bar;

  it("un giro di manovella: pose chiuse, punto di biella su una curva chiusa", () => {
    const cycle = crankCycle(leg, 2);
    expect(cycle).toHaveLength(180);
    expect(cycle.every((p) => p.closed && p.points.P)).toBe(true);
  });

  it("angolo di trasmissione della posa tra gli estremi del report", () => {
    const [lo, hi] = fourBar?.transmission_angle_deg ?? [0, 0];
    const mus = crankCycle(leg, 0.5).map((p) => transmissionAngleDeg(p) as number);
    expect(Math.min(...mus)).toBeCloseTo(lo, 3);
    expect(Math.max(...mus)).toBeCloseTo(hi, 3);
  });

  it("piano della coppia cilindrica: condotta a interasse, assi concordi", () => {
    const doc = example();
    const t = doc.transmissions[0];
    const [a, b] = doc.shafts;
    if (t?.kind !== "spur_pair" || !a || !b) throw new Error("esempio cambiato");
    const plane = spurPairPlane(t, a, b);
    expect(plane?.shaftDistance).toBeCloseTo(33.75, 9);
    expect(plane?.drivenSense).toBe(1);
    expect(plane?.origin).toEqual([-30, -15, 20]);
    // u punta dall'asse motore all'asse condotto.
    expect(plane?.u[1]).toBeCloseTo(27 / 33.75, 9);
    expect(plane?.u[2]).toBeCloseTo(20.25 / 33.75, 9);
  });
});
