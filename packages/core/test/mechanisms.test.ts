import type { Automa } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  buildKinematicGraph,
  evaluateAt,
  grashofClass,
  keyValue,
  lawProgress,
  type PlanarMechanism,
  type PlanarPose,
  solvePlanar,
  thetaForCrankAngle,
  waveform,
} from "../src";
import { example, minimal } from "./helpers";

type Mechanism = Automa["mechanisms"][number];
type Motion = Automa["motions"][number];

const codes = (doc: unknown) => analyzeProject(doc).issues.map((i) => `${i.severity}:${i.code}`);
const issue = (doc: unknown, code: string) =>
  analyzeProject(doc).issues.find((i) => i.code === code);

const common = {
  enabled: true,
  placement: "internal" as const,
  shaft_id: "a",
  axial_position: 0,
  u_axis: [0, 1, 0] as [number, number, number],
};

/** Progetto minimo (albero `a` con rapporto +1, quindi φ = θ) con un meccanismo. */
function withMechanism(m: Record<string, unknown>, motions: Motion[] = []) {
  const doc = minimal();
  doc.mechanisms = [{ ...common, id: "m", ...m } as Mechanism];
  doc.motions = motions;
  return doc;
}

type P2 = readonly [number, number];
/** Punti notevoli di una posa, con accesso per nome (mancano solo se la posa non si chiude). */
const points = (pose: PlanarPose) =>
  new Proxy(pose.points, {
    get(target, name: string): P2 {
      const p = target[name];
      if (!p) throw new Error(`punto ${name} assente`);
      return p;
    },
  }) as Record<"O" | "A" | "B" | "G" | "P" | "L" | "F", P2>;

const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((a[0] as number) - (b[0] as number), (a[1] as number) - (b[1] as number));

describe("4-bar dell'esempio (docs/schema_json.md §4.1)", () => {
  const report = analyzeProject(example());
  const leg = report.derived?.mechanisms.find((m) => m.id === "leg_4bar");

  it("Grashof manovella-bilanciere, angolo di trasmissione 44,4°–85,3°", () => {
    expect(report.valid).toBe(true);
    expect(leg?.status).toBe("ok");
    expect(leg?.four_bar?.class).toBe("crank_rocker");
    expect(leg?.four_bar?.grashof).toBe(true);
    const [lo, hi] = leg?.four_bar?.transmission_angle_deg ?? [0, 0];
    expect(lo).toBeCloseTo(44.357, 2);
    expect(hi).toBeCloseTo(85.316, 2);
    // ground_pivot su +u: minimo a φ = 0, massimo a φ = 180; albero principale cw (k = −1).
    expect(leg?.four_bar?.transmission_angle_theta_deg).toEqual([0, 180]);
  });

  it("escursione del bilanciere ≈ 43° (86,08°–129,30°) e moto leg_swing confrontato", () => {
    const rocker = leg?.members.rocker;
    expect(rocker?.min).toBeCloseTo(86.077, 1);
    expect(rocker?.max).toBeCloseTo(129.296, 1);
    const swing = report.derived?.motions.find((m) => m.id === "leg_swing");
    expect(swing?.status).toBe("ok");
    expect(swing?.unit).toBe("deg");
    expect(swing?.amplitude_desired).toBe(43);
    expect(swing?.amplitude_obtained).toBeCloseTo(43.22, 1);
  });

  it("camma e 4-bar risultano ok, i disattivati sono segnalati", () => {
    const status = Object.fromEntries(
      (report.derived?.mechanisms ?? []).map((m) => [m.id, m.status]),
    );
    expect(status).toEqual({ cam_head: "ok", leg_4bar: "ok", tail_wave: "disabled" });
    expect(report.derived?.motions.find((m) => m.id === "head_lift")?.status).toBe("ok");
    expect(report.notYetChecked.join(" ")).not.toMatch(/4-bar|camme/);
  });

  it("valutazione a θ: alberi, pose dei meccanismi planari, null per gli altri", () => {
    const doc = example();
    const graph = buildKinematicGraph(doc);
    const state = evaluateAt(doc, graph, 90);
    expect(state.shafts.get("shaft_main")).toBe(-90);
    expect(state.shafts.get("shaft_cam")).toBe(45);
    const byId = Object.fromEntries(state.mechanisms.map((m) => [m.id, m]));
    expect(byId.cam_head?.pose).toBeNull();
    expect(byId.tail_wave?.pose).toBeNull();
    expect(byId.leg_4bar?.crankAngleDeg).toBe(-90);
    expect(byId.leg_4bar?.pose?.closed).toBe(true);
    expect(byId.leg_4bar?.frame?.origin).toEqual(
      [96, 0, 0].map((x, i) => x + (doc.shafts[0]?.position[i] ?? 0)),
    );
  });
});

describe("solutori planari: proprietà dei vincoli", () => {
  const phi = fc.double({ min: -720, max: 720, noNaN: true });

  it("4-bar: |AB| = biella e |GB| = bilanciere a ogni angolo, periodico su 360°", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 20, noNaN: true }),
        fc.double({ min: 5, max: 60, noNaN: true }),
        fc.double({ min: 5, max: 60, noNaN: true }),
        fc.double({ min: 5, max: 60, noNaN: true }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        fc.boolean(),
        phi,
        (crank, coupler, rocker, g, gAngle, open, angle) => {
          fc.pre(
            g + crank <= coupler + rocker - 1e-3 &&
              Math.abs(g - crank) >= Math.abs(coupler - rocker) + 1e-3,
          );
          const r = (gAngle * Math.PI) / 180;
          const m = {
            kind: "four_bar",
            crank,
            coupler,
            rocker,
            ground_pivot: [g * Math.cos(r), g * Math.sin(r)],
            assembly_branch: open ? "open" : "crossed",
          } as PlanarMechanism;
          const pose = solvePlanar(m, angle);
          expect(pose.closed).toBe(true);
          const { A, B, G } = points(pose);
          expect(Math.abs(dist(A, B) - coupler)).toBeLessThan(1e-9);
          expect(Math.abs(dist(G, B) - rocker)).toBeLessThan(1e-9);
          const again = points(solvePlanar(m, angle + 360)).B;
          expect(dist(again, B)).toBeLessThan(1e-9);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("biella-manovella: |AB| = biella e cursore sulla guida disassata", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 20, noNaN: true }),
        fc.double({ min: 0, max: 40, noNaN: true }),
        fc.double({ min: -10, max: 10, noNaN: true }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        phi,
        (crank, extra, offset, dirAngle, angle) => {
          const rod = crank + Math.abs(offset) + extra + 1e-3;
          const r = (dirAngle * Math.PI) / 180;
          const d: [number, number] = [Math.cos(r), Math.sin(r)];
          const m = {
            kind: "slider_crank",
            crank,
            rod,
            guide_offset: offset,
            direction: [3 * d[0], 3 * d[1]],
          };
          const pose = solvePlanar(m as PlanarMechanism, angle);
          const { A, B } = points(pose);
          expect(Math.abs(dist(A, B) - rod)).toBeLessThan(1e-9);
          expect(Math.abs(-d[1] * B[0] + d[0] * B[1] - offset)).toBeLessThan(1e-9);
          expect(pose.members.slider?.value).toBeCloseTo(d[0] * B[0] + d[1] * B[1], 9);
        },
      ),
    );
  });

  it("glifo oscillante: la leva passa per il perno di manovella", () => {
    fc.assert(
      fc.property(fc.double({ min: 15, max: 40, noNaN: true }), phi, (pivotDistance, angle) => {
        const m = {
          kind: "slotted_lever",
          crank: 10,
          lever_pivot: [-pivotDistance, 0],
          lever_length: 60,
        };
        const pose = solvePlanar(m as PlanarMechanism, angle);
        const { A, P, L } = points(pose);
        const cross = (L[0] - P[0]) * (A[1] - P[1]) - (L[1] - P[1]) * (A[0] - P[0]);
        expect(Math.abs(cross)).toBeLessThan(1e-9);
        expect(dist(P, L)).toBeCloseTo(60, 9);
      }),
    );
  });

  it("eccentrico e glifo di Scott: moto sinusoidale esatto lungo la guida", () => {
    fc.assert(
      fc.property(fc.double({ min: -180, max: 180, noNaN: true }), phi, (dirAngle, angle) => {
        const r = (dirAngle * Math.PI) / 180;
        const direction = [Math.cos(r), Math.sin(r)];
        const expected = 4 * Math.cos(((angle - dirAngle) * Math.PI) / 180);
        const ecc = solvePlanar(
          { kind: "eccentric", eccentricity: 4, collar_radius: 9, direction } as PlanarMechanism,
          angle,
        );
        const yoke = solvePlanar(
          { kind: "scotch_yoke", crank_radius: 4, direction } as PlanarMechanism,
          angle,
        );
        expect(ecc.members.follower?.value).toBeCloseTo(expected, 9);
        expect(yoke.members.slider?.value).toBeCloseTo(expected, 9);
      }),
    );
  });

  it("4-bar: ramo open con B verso +v quando G sta su +u, crossed simmetrico", () => {
    const base = { kind: "four_bar", crank: 10, coupler: 40, rocker: 30, ground_pivot: [38, 0] };
    const open = solvePlanar({ ...base, assembly_branch: "open" } as PlanarMechanism, 0);
    const crossed = solvePlanar({ ...base, assembly_branch: "crossed" } as PlanarMechanism, 0);
    expect(points(open).B[1]).toBeGreaterThan(0);
    expect(points(crossed).B[1]).toBeCloseTo(-(points(open).B[1] as number), 9);
  });

  it("4-bar: il bilanciere si muove con continuità (passo 0,1°)", () => {
    const m = example().mechanisms.find((x) => x.id === "leg_4bar") as PlanarMechanism;
    let prev = solvePlanar(m, 0).members.rocker?.value as number;
    for (let a = 0.1; a <= 360; a += 0.1) {
      const v = solvePlanar(m, a).members.rocker?.value as number;
      expect(Math.abs(v - prev)).toBeLessThan(0.5);
      prev = v;
    }
  });
});

describe("diagnostica dei meccanismi (schema_json.md §5.4)", () => {
  it("classificazione di Grashof", () => {
    expect(grashofClass(10, 40, 30, 38).class).toBe("crank_rocker");
    expect(grashofClass(30, 40, 35, 10).class).toBe("double_crank");
    expect(grashofClass(30, 10, 35, 38).class).toBe("double_rocker");
    expect(grashofClass(30, 40, 10, 38).class).toBe("rocker_crank");
    expect(grashofClass(20, 25, 30, 50).class).toBe("non_grashof");
    expect(grashofClass(10, 40, 30, 20).changePoint).toBe(true);
  });

  it("θ di una posizione di manovella con rapporto e fase", () => {
    expect(thetaForCrankAngle(1, 0, 90)).toBe(90);
    expect(thetaForCrankAngle(-1, 0, 90)).toBe(270);
    expect(thetaForCrankAngle(0.5, 10, 100)).toBe(180);
    expect(thetaForCrankAngle(2, 0, 360)).toBe(0);
  });

  it("4-bar che non si chiude: errore con il θ della condizione peggiore", () => {
    const far = example();
    const leg = far.mechanisms.find((m) => m.id === "leg_4bar") as Extract<
      Mechanism,
      { kind: "four_bar" }
    >;
    leg.crank = 35; // g + a = 73 > b + c = 70: manovella opposta a G (φ = 180)
    expect(issue(far, "four_bar_not_closing")).toMatchObject({ severity: "error", theta_deg: 180 });
    expect(analyzeProject(far).derived?.mechanisms.find((m) => m.id === "leg_4bar")?.status).toBe(
      "not_closing",
    );
    leg.crank = 30; // |g − a| = 8 < |b − c| = 10: manovella verso G (φ = 0)
    expect(issue(far, "four_bar_not_closing")).toMatchObject({ theta_deg: 0 });
  });

  it("angolo di trasmissione sotto soglia: avviso; il progetto prevale sulle Impostazioni", () => {
    const doc = example();
    expect(codes(doc)).not.toContain("warning:four_bar_transmission_angle");
    (
      doc.simulation_overrides as { transmission_angle_min_deg?: number }
    ).transmission_angle_min_deg = 50;
    expect(issue(doc, "four_bar_transmission_angle")).toMatchObject({
      severity: "warning",
      theta_deg: 0,
    });
    delete (doc.simulation_overrides as { transmission_angle_min_deg?: number })
      .transmission_angle_min_deg;
    expect(
      analyzeProject(doc, { transmissionAngleMinDeg: 50 }).issues.map((i) => i.code),
    ).toContain("four_bar_transmission_angle");
  });

  it("punto di cambio ramo: avviso", () => {
    const doc = withMechanism({
      kind: "four_bar",
      crank: 10,
      coupler: 40,
      rocker: 30,
      ground_pivot: [20, 0],
      assembly_branch: "open",
    });
    expect(codes(doc)).toContain("warning:four_bar_change_point");
  });

  it("biella-manovella troppo corta: errore", () => {
    const doc = withMechanism({
      kind: "slider_crank",
      crank: 10,
      rod: 12,
      guide_offset: 5,
      direction: [1, 0],
    });
    // Guida su v = +5: la biella non arriva quando la manovella punta verso −v (φ = −90).
    expect(issue(doc, "slider_crank_not_closing")).toMatchObject({
      severity: "error",
      theta_deg: 270,
    });
    expect(
      codes(
        withMechanism({
          kind: "slider_crank",
          crank: 10,
          rod: 15,
          guide_offset: 5,
          direction: [1, 0],
        }),
      ),
    ).toEqual([]);
  });

  it("glifo oscillante: perno sul cerchio di manovella o leva corta", () => {
    const lever = (pivot: number, length: number) =>
      withMechanism({
        kind: "slotted_lever",
        crank: 10,
        lever_pivot: [pivot, 0],
        lever_length: length,
      });
    expect(codes(lever(10, 40))).toEqual(["error:slotted_lever_singular"]);
    expect(issue(lever(-25, 30), "slotted_lever_too_short")).toMatchObject({ theta_deg: 0 });
    expect(codes(lever(-25, 35))).toEqual([]);
  });

  it("eccentrico con collare più piccolo dell'albero: avviso", () => {
    const ecc = (collar: number) =>
      withMechanism({
        kind: "eccentric",
        eccentricity: 3,
        collar_radius: collar,
        direction: [1, 0],
      });
    expect(codes(ecc(4))).toEqual(["warning:eccentric_collar_too_small"]);
    expect(codes(ecc(5))).toEqual([]);
  });

  it("meccanismi disattivati: nessuna verifica", () => {
    const doc = withMechanism({
      kind: "slider_crank",
      crank: 10,
      rod: 12,
      guide_offset: 5,
      direction: [1, 0],
    });
    (doc.mechanisms[0] as Mechanism).enabled = false;
    expect(codes(doc)).toEqual([]);
  });
});

describe("moti desiderati", () => {
  const crank = { kind: "crank_direct", radius: 5 };
  const motion = (over: Partial<Motion>): Motion => ({
    id: "mo",
    target: { mechanism_id: "m", member: "crank" },
    kind: "rotate",
    ...over,
  });

  it("leggi di raccordo e chiavi", () => {
    expect(lawProgress("linear", 0.25)).toBe(0.25);
    expect(lawProgress("fast", 0.5)).toBe(0.25);
    expect(lawProgress("smooth", 0.5)).toBeCloseTo(0.5, 12);
    expect(lawProgress("hold", 0.99)).toBe(0);
    const keys = [
      { theta_deg: 10, value: 0 },
      { theta_deg: 20, value: 10, law: "linear" as const },
      { theta_deg: 30, value: 0, law: "hold" as const },
    ];
    expect(keyValue(keys, 0)).toBe(0);
    expect(keyValue(keys, 15)).toBe(5);
    expect(keyValue(keys, 29)).toBe(10);
    expect(keyValue(keys, 40)).toBe(0);
  });

  it("forma d'onda: minimo alla fase, massimo a fine andata (ritorno rapido)", () => {
    expect(waveform(40, 360, 30, 1, 30)).toBeCloseTo(-20, 12);
    expect(waveform(40, 360, 30, 1, 210)).toBeCloseTo(20, 12);
    expect(waveform(40, 360, 0, 2, 240)).toBeCloseTo(20, 12);
    expect(waveform(40, 360, 0, 2, 360)).toBeCloseTo(-20, 12);
  });

  it("rotazione 1:1 della manovella: scostamento nullo", () => {
    const report = analyzeProject(withMechanism(crank, [motion({ params: { ratio: 1 } })]));
    const mo = report.derived?.motions[0];
    expect(mo?.status).toBe("ok");
    expect(mo?.max_deviation).toBeLessThan(1e-9);
  });

  it("chiavi che riproducono il moto ottenuto: scostamento nullo; tratto fuori: scostamento al θ giusto", () => {
    const keys = [
      { theta_deg: 0, value: 0 },
      { theta_deg: 180, value: 180, law: "linear" as const },
      { theta_deg: 360, value: 360, law: "linear" as const },
    ];
    const ok = analyzeProject(withMechanism(crank, [motion({ kind: "oscillate", keys })]));
    expect(ok.derived?.motions[0]?.max_deviation).toBeLessThan(1e-9);
    const off = structuredClone(keys);
    (off[1] as { value: number }).value = 170;
    const report = analyzeProject(withMechanism(crank, [motion({ kind: "oscillate", keys: off })]));
    expect(report.derived?.motions[0]).toMatchObject({ theta_deg: 180 });
    expect(report.derived?.motions[0]?.max_deviation).toBeCloseTo(10, 9);
  });

  it("tipo di moto incoerente con il membro: errore", () => {
    const doc = withMechanism(crank, [motion({ kind: "translate", params: { amplitude_mm: 4 } })]);
    expect(codes(doc)).toEqual(["error:motion_target_kind"]);
  });

  it("parametri incompleti: errore", () => {
    const doc = withMechanism(crank, [motion({ kind: "oscillate", params: { period_deg: 360 } })]);
    expect(codes(doc)).toEqual(["error:motion_params_incomplete"]);
  });

  it("chiavi che non coprono il periodo o non cicliche: avvisi", () => {
    const partial = withMechanism(crank, [
      motion({
        kind: "oscillate",
        keys: [
          { theta_deg: 0, value: 0 },
          { theta_deg: 180, value: 10 },
        ],
      }),
    ]);
    expect(codes(partial)).toEqual(["warning:motion_keys_coverage"]);
    const open = withMechanism(crank, [
      motion({
        kind: "oscillate",
        keys: [
          { theta_deg: 0, value: 0 },
          { theta_deg: 360, value: 10 },
        ],
      }),
    ]);
    expect(codes(open)).toEqual(["warning:motion_not_cyclic"]);
  });
});

describe("casi limite", () => {
  it("meccanismi esattamente al limite: la posa si chiude anche con il piano ruotato", () => {
    for (let deg = 0; deg < 360; deg += 7) {
      const r = (deg * Math.PI) / 180;
      const c = Math.cos(r);
      const s = Math.sin(r);
      const changePoint = {
        kind: "four_bar",
        crank: 10,
        coupler: 40,
        rocker: 30,
        ground_pivot: [20 * c, 20 * s],
        assembly_branch: "open",
      } as PlanarMechanism;
      expect(solvePlanar(changePoint, deg).closed).toBe(true);
      expect(solvePlanar(changePoint, deg + 180).closed).toBe(true);
      const slider = {
        kind: "slider_crank",
        crank: 10,
        rod: 15,
        guide_offset: 5,
        direction: [c, s],
      };
      expect(solvePlanar(slider as PlanarMechanism, deg - 90).closed).toBe(true);
      const lever = {
        kind: "slotted_lever",
        crank: 10,
        lever_pivot: [25 * c, 25 * s],
        lever_length: 35,
      };
      expect(solvePlanar(lever as PlanarMechanism, deg + 180).closed).toBe(true);
      // Oltre la tolleranza la posa resta aperta.
      const short = { ...slider, rod: 14.99 };
      expect(solvePlanar(short as PlanarMechanism, deg - 90).closed).toBe(false);
    }
  });

  it("4-bar al limite: moti valutabili, nessuno 'unavailable'", () => {
    const doc = withMechanism(
      {
        kind: "four_bar",
        crank: 10,
        coupler: 40,
        rocker: 30,
        ground_pivot: [20 * Math.cos(1), 20 * Math.sin(1)],
        assembly_branch: "open",
      },
      [
        {
          id: "mo",
          target: { mechanism_id: "m", member: "rocker" },
          kind: "oscillate",
          params: { amplitude_deg: 40 },
        },
      ],
    );
    const report = analyzeProject(doc);
    expect(report.derived?.mechanisms[0]?.status).toBe("ok");
    expect(report.derived?.motions[0]?.status).toBe("ok");
  });

  it("4-bar con i perni che coincidono: errore four_bar_singular", () => {
    const doc = withMechanism({
      kind: "four_bar",
      crank: 10,
      coupler: 30,
      rocker: 30,
      ground_pivot: [0, 10],
      assembly_branch: "open",
    });
    expect(issue(doc, "four_bar_singular")).toMatchObject({ severity: "error", theta_deg: 90 });
    expect(analyzeProject(doc).derived?.mechanisms[0]?.status).toBe("not_closing");
  });

  it("moto senza keys né params: errore di schema e stato 'unavailable'", () => {
    const doc = example();
    delete (doc.motions[1] as { params?: unknown }).params;
    const report = analyzeProject(doc);
    expect(report.valid).toBe(false);
    expect(report.derived?.motions[1]).toMatchObject({
      status: "unavailable",
      max_deviation: null,
    });
  });

  it("albero veloce e passo grosso: la rotazione si segue senza saltare giri", () => {
    const doc = minimal();
    doc.timeline.base_step_deg = 90;
    doc.shafts.push({
      ...(doc.shafts[0] as Automa["shafts"][number]),
      id: "b",
      position: [0, 0, 20],
    });
    doc.transmissions.push({
      id: "g",
      kind: "spur_pair",
      driver_shaft_id: "a",
      driven_shaft_id: "b",
      axial_position: 0,
      design_mode: "from_teeth",
      module: 1,
      teeth_driver: 30,
      teeth_driven: 10,
      profile_shift_driver: 0,
      profile_shift_driven: 0,
      pressure_angle_deg: 20,
      face_width: 4,
    });
    doc.mechanisms = [{ ...common, id: "m", shaft_id: "b", kind: "crank_direct", radius: 5 }];
    doc.motions = [
      {
        id: "r",
        target: { mechanism_id: "m", member: "crank" },
        kind: "rotate",
        params: { ratio: 3 },
      },
    ];
    const motion = analyzeProject(doc).derived?.motions[0];
    expect(motion?.status).toBe("ok");
    expect(motion?.max_deviation).toBeLessThan(1e-9);
  });

  it("targetMemberKind: camma oscillante, onda 4-bar e cremagliera", () => {
    const doc = example();
    // 1. Camma oscillante → accetta oscillate (pending in M1), rifiuta translate.
    if (doc.mechanisms[0]?.kind === "radial_cam") {
      doc.mechanisms[0].follower = {
        motion: "oscillating",
        contact: "roller",
        roller_radius: 2,
        pivot: [25, 0],
        arm_length: 28,
        assembly_branch: "open",
        return: "gravity",
      };
    }
    doc.motions[0] = {
      id: "head_osc",
      target: { mechanism_id: "cam_head", member: "follower" },
      kind: "oscillate",
      params: { amplitude_deg: 20, period_deg: 720 },
    };
    // 2. Cremagliera → accetta translate (pending in M1).
    doc.mount.size = [180, 240, 140];
    doc.mount.safe_zone = { min: [-80, -110, -40], max: [80, 110, 120] };
    doc.mount.forbidden_zones = [];
    doc.parts = [];
    doc.transmissions.push({
      id: "rack_1",
      kind: "rack_pinion",
      driver_shaft_id: "shaft_main",
      axial_position: 30,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 4,
      teeth_pinion: 14,
      profile_shift_pinion: 0,
      rack_direction: [0, 1, 0],
      rack_length: 60,
    });
    doc.motions.push({
      id: "rack_move",
      target: { transmission_id: "rack_1", member: "rack" },
      kind: "translate",
      params: { amplitude_mm: 20 },
    });
    const r = analyzeProject(doc);
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.derived?.motions[0]).toMatchObject({ id: "head_osc", status: "ok", unit: "deg" });
    expect(r.derived?.motions[2]).toMatchObject({ id: "rack_move", status: "ok", unit: "mm" });

    // 3. Onda 4-bar senza coupler_point → angolo; con coupler_point → path.
    doc.mechanisms[2] = {
      ...common,
      id: "wave_4bar",
      shaft_id: "shaft_main",
      kind: "multi_phase_wave",
      stage: {
        kind: "four_bar",
        crank: 10,
        coupler: 40,
        rocker: 30,
        ground_pivot: [38, 0],
        assembly_branch: "open",
      },
      segment_count: 3,
      phase_step_deg: 30,
      pitch: 8,
    };
    doc.motions.push({
      id: "wave_bad",
      target: { mechanism_id: "wave_4bar", member: "segment_0" },
      kind: "translate",
      params: { amplitude_mm: 10 },
    });
    expect(analyzeProject(doc).issues.map((i) => i.code)).toContain("motion_target_kind");
  });

  it("periodo macchina enorme: nessun stack overflow e campioni limitati", () => {
    const doc = minimal();
    doc.shafts.push(
      { ...(doc.shafts[0] as Automa["shafts"][number]), id: "b", position: [0, 0, 35] },
      { ...(doc.shafts[0] as Automa["shafts"][number]), id: "c", position: [0, 39, 35] },
    );
    doc.transmissions.push(
      {
        id: "g1",
        kind: "spur_pair",
        driver_shaft_id: "a",
        driven_shaft_id: "b",
        axial_position: 0,
        design_mode: "from_teeth",
        module: 1,
        teeth_driver: 17,
        teeth_driven: 53,
        profile_shift_driver: 0,
        profile_shift_driven: 0,
        pressure_angle_deg: 20,
        face_width: 4,
      },
      {
        id: "g2",
        kind: "spur_pair",
        driver_shaft_id: "b",
        driven_shaft_id: "c",
        axial_position: 10,
        design_mode: "from_teeth",
        module: 1,
        teeth_driver: 19,
        teeth_driven: 59,
        profile_shift_driver: 0,
        profile_shift_driven: 0,
        pressure_angle_deg: 20,
        face_width: 4,
      },
    );
    doc.mechanisms = [
      {
        ...common,
        id: "m",
        shaft_id: "c",
        kind: "scotch_yoke",
        crank_radius: 5,
        direction: [1, 0],
      },
    ];
    doc.motions = [
      {
        id: "s",
        target: { mechanism_id: "m", member: "slider" },
        kind: "translate",
        params: { amplitude_mm: 10, period_deg: 360 },
      },
    ];
    const report = analyzeProject(doc);
    expect(report.issues.map((i) => i.code)).toContain("machine_period_too_long");
    expect(report.issues.map((i) => i.code)).toContain("motion_sampling_capped");
    expect(report.derived?.motions[0]?.status).toBe("ok");
  });

  it("chiavi miste scalari/punti: nessun NaN; grafo fallito: nessun falso motion_keys_coverage", () => {
    const doc = example();
    // Chiavi miste (già errore strutturale) non devono produrre NaN in analyzeMotions.
    doc.motions[0] = {
      id: "mixed",
      target: { mechanism_id: "leg_4bar", member: "rocker" },
      kind: "oscillate",
      keys: [
        { theta_deg: 0, value: 90 },
        { theta_deg: 720, value: [1, 2] },
      ],
    };
    const rMixed = analyzeProject(doc);
    expect(rMixed.derived?.motions[0]?.status).toBe("unavailable");

    // Grafo non valido (albero principale senza drive): non segnala falso motion_keys_coverage.
    const broken = example();
    broken.drives[0] = { ...(broken.drives[0] as Automa["drives"][number]), shaft_id: "shaft_cam" };
    broken.transmissions = [];
    const rBroken = analyzeProject(broken);
    expect(rBroken.issues.map((i) => i.code)).toContain("shaft_not_driven");
    expect(rBroken.issues.map((i) => i.code)).not.toContain("motion_keys_coverage");
  });
});
