import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildKinematicGraph,
  type ContinuousShaftMotion,
  formatRational,
  type KinematicGraph,
  resolveShaftAngleDeg,
  shaftAngleDeg,
  toNumber,
} from "../src";
import { example, minimal, shaft, spur } from "./helpers";

const codes = (doc: Parameters<typeof buildKinematicGraph>[0]) =>
  buildKinematicGraph(doc).diagnostics.map((d) => `${d.severity}:${d.code}`);

const cont = (g: KinematicGraph, id: string): ContinuousShaftMotion | undefined => {
  const s = g.shafts.get(id);
  return s?.mode === "continuous" ? s : undefined;
};

describe("grafo cinematico: esempio v0.5 (schema_json.md §4.1)", () => {
  const g = buildKinematicGraph(example());

  it("rapporto 1/2 con verso invertito e periodo macchina di 720°", () => {
    expect(g.diagnostics).toEqual([]);
    expect(g.driveId).toBe("drive_crank");
    const main = cont(g, "shaft_main");
    const cam = cont(g, "shaft_cam");
    // Manovella cw attorno a +X: θ avanza in verso cw, quindi k = -1.
    expect(main && formatRational(main.ratio)).toBe("-1");
    expect(main?.direction).toBe("cw");
    // Ruote esterne su assi concordi: verso opposto, 18/36.
    expect(cam && formatRational(cam.ratio)).toBe("1/2");
    expect(cam?.direction).toBe("ccw");
    expect(cam?.rpm).toBe(6);
    expect(cam?.via).toBe("gear_main_to_cam");
    expect(g.machinePeriodDeg).toBe(720);
  });

  it("angolo degli alberi in funzione di θ", () => {
    expect(shaftAngleDeg(g, "shaft_main", 90)).toBe(-90);
    expect(shaftAngleDeg(g, "shaft_cam", 720)).toBe(360);
  });

  it("invertire il drive inverte tutti i versi", () => {
    const doc = example();
    const drive = doc.drives[0];
    if (drive) drive.direction = "ccw";
    const gg = buildKinematicGraph(doc);
    expect(cont(gg, "shaft_main")?.direction).toBe("ccw");
    expect(cont(gg, "shaft_cam")?.direction).toBe("cw");
  });

  it("un asse condotto orientato al contrario cambia il segno ma non il moto fisico", () => {
    const doc = example();
    const cam = doc.shafts[1];
    if (cam) cam.axis = [-1, 0, 0];
    const k = cont(buildKinematicGraph(doc), "shaft_cam")?.ratio;
    expect(k && formatRational(k)).toBe("-1/2"); // cw attorno a -X = ccw attorno a +X
  });
});

describe("regole del grafo (schema_json.md §5.2)", () => {
  it("albero non raggiunto da nessun drive", () => {
    const doc = minimal();
    doc.shafts.push(shaft("idle", { position: [0, 30, 0] }));
    expect(codes(doc)).toEqual(["error:shaft_not_driven"]);
  });

  it("due drive sullo stesso albero di trasmissione", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 20, 0] }));
    doc.transmissions.push(spur("g", "a", "b", 20, 20));
    doc.drives.push({
      id: "motor",
      kind: "motor",
      shaft_id: "b",
      shaft_end: "max",
      rpm: 5,
      direction: "cw",
    });
    expect(codes(doc)).toContain("error:shaft_multiple_drives");
  });

  it("un secondo drive su alberi separati non è collegato al θ principale", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 50, 0] }));
    doc.drives.push({
      id: "motor",
      kind: "motor",
      shaft_id: "b",
      shaft_end: "max",
      rpm: 5,
      direction: "cw",
    });
    expect(codes(doc)).toEqual(["error:shaft_not_driven_by_master"]);
  });

  it("ciclo di trasmissioni", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 20, 0] }), shaft("c", { position: [0, 0, 20] }));
    doc.transmissions.push(
      spur("ab", "a", "b", 20, 20),
      spur("bc", "b", "c", 20, 20),
      spur("ca", "c", "a", 20, 20),
    );
    expect(codes(doc)).toEqual(["error:transmission_cycle"]);
  });

  it("trasmissione percorsa al contrario: avviso e rapporto inverso", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 30, 0] }));
    doc.transmissions.push(spur("ba", "b", "a", 10, 30)); // il drive è sull'albero "condotto"
    const g = buildKinematicGraph(doc);
    expect(g.diagnostics.map((d) => `${d.severity}:${d.code}`)).toEqual([
      "warning:transmission_reversed",
    ]);
    expect(formatRational(cont(g, "b")?.ratio ?? { num: 0, den: 1 })).toBe("-3");
    expect(g.machinePeriodDeg).toBe(360);
  });

  it("spur_pair su alberi non paralleli", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 20, 0], axis: [0, 0, 1] }));
    doc.transmissions.push(spur("g", "a", "b", 20, 20));
    expect(codes(doc)).toEqual(["error:gear_axes_not_parallel", "error:shaft_not_driven"]);
  });

  it("periodo macchina oltre il massimo: avviso", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 35, 0] }));
    doc.transmissions.push(spur("g", "a", "b", 17, 53));
    const g = buildKinematicGraph(doc);
    expect(g.machinePeriodDeg).toBe(360 * 53);
    expect(g.diagnostics.map((d) => d.code)).toEqual(["machine_period_too_long"]);
    expect(buildKinematicGraph(doc, { maxMachinePeriodDeg: 20000 }).diagnostics).toEqual([]);
  });

  it("albero principale mosso tramite trasmissione: θ segue il suo verso", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 30, 0] }));
    doc.transmissions.push(spur("g", "a", "b", 10, 30));
    doc.timeline.master_shaft_id = "b";
    const g = buildKinematicGraph(doc);
    expect(g.diagnostics).toEqual([]);
    expect(formatRational(cont(g, "b")?.ratio ?? { num: 0, den: 1 })).toBe("-1");
    expect(formatRational(cont(g, "a")?.ratio ?? { num: 0, den: 1 })).toBe("3");
    expect(cont(g, "a")?.rpm).toBe(10);
    expect(cont(g, "b")?.rpm).toBeCloseTo(10 / 3, 12);
    expect(g.machinePeriodDeg).toBe(360);
  });
});

describe("coppia conica a 90°", () => {
  const bevel = (driven: Partial<ReturnType<typeof shaft>>, axialPosition = 10) => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { axis: [0, 0, 1], span: [0, 30], ...driven }));
    doc.transmissions.push({
      id: "bev",
      kind: "bevel_pair_90",
      driver_shaft_id: "a",
      driven_shaft_id: "b",
      axial_position: axialPosition,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 4,
      teeth_driver: 15,
      teeth_driven: 30,
    });
    return buildKinematicGraph(doc);
  };

  it("verso dal rotolamento dei coni primitivi", () => {
    // Ruota motrice su +X, condotta su +Z: v = ω×r nel contatto impone ω2 = -(z1/z2)·ω1.
    const g = bevel({});
    expect(g.diagnostics).toEqual([]);
    expect(formatRational(cont(g, "b")?.ratio ?? { num: 0, den: 1 })).toBe("-1/2");
    expect(g.machinePeriodDeg).toBe(720);
  });

  it("ruota motrice o condotta sull'altro lato del vertice: verso opposto", () => {
    expect(toNumber(cont(bevel({}, -10), "b")?.ratio ?? { num: 0, den: 1 })).toBe(0.5);
    expect(toNumber(cont(bevel({ span: [-30, 0] }), "b")?.ratio ?? { num: 0, den: 1 })).toBe(0.5);
  });

  it("albero condotto che attraversa il vertice: avviso", () => {
    const g = bevel({ span: [-5, 30] });
    expect(g.diagnostics.map((d) => `${d.severity}:${d.code}`)).toEqual([
      "warning:bevel_side_ambiguous",
    ]);
  });

  it("assi non perpendicolari o che non si incontrano", () => {
    expect(bevel({ axis: [1, 0, 1] }).diagnostics[0]?.code).toBe("bevel_axes_not_perpendicular");
    expect(bevel({ position: [0, 5, 0] }).diagnostics[0]?.code).toBe("bevel_axes_not_intersecting");
  });
});

describe("proprietà: periodo macchina", () => {
  /** Catena di spur_pair a → s1 → s2 …, con denti casuali. */
  const chain = fc.array(
    fc.record({
      z1: fc.integer({ min: 5, max: 30 }),
      z2: fc.integer({ min: 5, max: 30 }),
      flip: fc.boolean(),
    }),
    { minLength: 1, maxLength: 3 },
  );

  it("è il minimo multiplo di 360° in cui tutti gli alberi tornano in fase", () => {
    fc.assert(
      fc.property(chain, fc.constantFrom<"cw" | "ccw">("cw", "ccw"), (stages, dir) => {
        const doc = minimal();
        const drive = doc.drives[0];
        if (drive) drive.direction = dir;
        stages.forEach((s, i) => {
          const from = i === 0 ? "a" : `s${i}`;
          doc.shafts.push(
            shaft(`s${i + 1}`, {
              position: [0, 20 * (i + 1), 0],
              axis: s.flip ? [-1, 0, 0] : [1, 0, 0],
            }),
          );
          doc.transmissions.push(spur(`g${i}`, from, `s${i + 1}`, s.z1, s.z2));
        });
        const g = buildKinematicGraph(doc, { maxMachinePeriodDeg: Number.POSITIVE_INFINITY });
        expect(g.diagnostics).toEqual([]);
        const period = g.machinePeriodDeg as number;
        const inPhase = (theta: number) =>
          doc.shafts.every((s) => {
            const turns = shaftAngleDeg(g, s.id, theta) / 360;
            return Math.abs(turns - Math.round(turns)) < 1e-9;
          });
        expect(inPhase(period)).toBe(true);
        for (let n = 1; n < period / 360; n++) expect(inPhase(360 * n)).toBe(false);
        // Ogni coppia esterna inverte il verso rispetto all'asse comune.
        const last = cont(g, `s${stages.length}`);
        const axisSign = stages[stages.length - 1]?.flip ? -1 : 1;
        const physical = Math.sign(toNumber(last?.ratio ?? { num: 0, den: 1 })) * axisSign;
        const expected = (dir === "ccw" ? 1 : -1) * (stages.length % 2 === 0 ? 1 : -1);
        expect(physical).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });
});

describe("tolleranze sul vertice dei coni (assi obliqui)", () => {
  const oblique = (axialPosition: number, span: [number, number]) => {
    const doc = minimal();
    const a = doc.shafts[0];
    if (a) a.axis = [1, 1, 0];
    // Asse condotto per [5, 5, 0], perpendicolare: il vertice è a 5·√2 lungo l'asse motore.
    doc.shafts.push(shaft("b", { position: [5, 5, 0], axis: [-1, 1, 0], span }));
    doc.transmissions.push({
      id: "bev",
      kind: "bevel_pair_90",
      driver_shaft_id: "a",
      driven_shaft_id: "b",
      axial_position: axialPosition,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 4,
      teeth_driver: 16,
      teeth_driven: 32,
    });
    return buildKinematicGraph(doc).diagnostics.map((d) => `${d.severity}:${d.code}`);
  };

  it("ruota motrice nel vertice, a meno dei residui numerici", () => {
    expect(oblique(5 * Math.SQRT2, [0, 20])).toEqual([
      "error:bevel_gear_at_apex",
      "error:shaft_not_driven",
    ]);
  });

  it("span che inizia esattamente al vertice: nessun avviso di lato ambiguo", () => {
    expect(oblique(5 * Math.SQRT2 + 16, [0, 20])).toEqual([]);
    expect(oblique(5 * Math.SQRT2 + 16, [-20, 0])).toEqual([]);
  });
});

describe("overflow dei rapporti", () => {
  it("catena di stadi coprimi oltre gli interi sicuri: errore, nessuna eccezione", () => {
    const doc = minimal();
    const primes = [97, 89, 83, 79, 73, 71, 67, 61, 59, 53];
    primes.forEach((p, i) => {
      doc.shafts.push(shaft(`s${i + 1}`, { position: [0, 20 * (i + 1), 0] }));
      doc.transmissions.push(spur(`g${i}`, i === 0 ? "a" : `s${i}`, `s${i + 1}`, 5, p));
    });
    const g = buildKinematicGraph(doc);
    expect(g.diagnostics.map((d) => d.code)).toEqual(["ratio_overflow"]);
    expect(g.machinePeriodDeg).toBeNull();
    expect(g.shafts.size).toBe(0);
  });
});

describe("M10 — alberi oscillanti (driven_by) e rilevamento cicli DAG", () => {
  it("propaga l'oscillazione di un bilanciere 4-bar a un albero oscillante e a una cremagliera alternata", () => {
    const doc = minimal();
    doc.mechanisms.push({
      id: "rocker_drive",
      kind: "four_bar",
      enabled: true,
      placement: "internal",
      shaft_id: "a",
      axial_position: 0,
      u_axis: [0, 1, 0],
      crank: 10,
      coupler: 36,
      rocker: 28,
      ground_pivot: [36, 0],
      assembly_branch: "open",
    });
    doc.shafts.push(
      shaft("osc", {
        position: [0, 36, 0],
        driven_by: { mechanism_id: "rocker_drive", member: "rocker", angle_offset_deg: 0 },
      }),
    );
    const g = buildKinematicGraph(doc);
    expect(g.diagnostics).toEqual([]);
    expect(g.machinePeriodDeg).toBe(360);
    const osc = g.shafts.get("osc");
    expect(osc?.mode).toBe("oscillating");
    if (osc?.mode === "oscillating") {
      expect(osc.rangeDeg).not.toBeNull();
      const span = (osc.rangeDeg?.[1] ?? 0) - (osc.rangeDeg?.[0] ?? 0);
      expect(span).toBeGreaterThan(20);
      expect(span).toBeLessThan(120);
    }
    const a0 = resolveShaftAngleDeg(doc, g, "osc", 0);
    const a360 = resolveShaftAngleDeg(doc, g, "osc", 360);
    expect(a0).not.toBeNull();
    expect(a360).toBeCloseTo(a0 ?? 0, 5);
  });

  it("rileva un ciclo cinematico driven_by ↔ meccanismo come errore kinematic_cycle", () => {
    const doc = minimal();
    doc.shafts.push(
      shaft("osc_a", {
        position: [0, 30, 0],
        driven_by: { mechanism_id: "m_b", member: "crank" },
      }),
      shaft("osc_b", {
        position: [0, 60, 0],
        driven_by: { mechanism_id: "m_a", member: "crank" },
      }),
    );
    doc.mechanisms.push(
      {
        id: "m_a",
        kind: "crank_direct",
        enabled: true,
        placement: "internal",
        shaft_id: "osc_a",
        axial_position: 0,
        u_axis: [0, 1, 0],
        radius: 10,
      },
      {
        id: "m_b",
        kind: "crank_direct",
        enabled: true,
        placement: "internal",
        shaft_id: "osc_b",
        axial_position: 0,
        u_axis: [0, 1, 0],
        radius: 10,
      },
    );
    const g = buildKinematicGraph(doc);
    expect(g.diagnostics.some((d) => d.severity === "error" && d.code === "kinematic_cycle")).toBe(
      true,
    );
  });
});
