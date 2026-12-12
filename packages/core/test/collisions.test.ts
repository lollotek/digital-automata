import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  add,
  analyzeProject,
  analyzeTransmissions,
  buildKinematicGraph,
  buildReportJson,
  type CollisionBody,
  circularWindow,
  collectEnvelopesAt,
  cylVsCyl,
  cylVsObb,
  envelopeContainedInAabb,
  envelopeProtrusionOutsideAabb,
  envelopeSlabCoveredByPorts,
  envelopeSlabPortExcess,
  envelopesIntersect,
  makeCylinder,
  makeObb,
  obbFromAabb,
  obbVsObb,
  orthonormalBasisFromW,
  PENDING_RULES,
  REPORT_VERSION,
  shouldSkipPair,
  unit,
  type V3,
} from "../src/index";
import { example } from "./helpers";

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

function collisionEvent(relPath: string, code: string, path: string) {
  const report = analyzeProject(loadJson(relPath));
  expect(report.valid).toBe(false);
  const issue = report.issues.find((i) => i.code === code && i.path === path);
  expect(issue).toBeDefined();
  const event = report.derived?.collisions.events.find((e) => e.code === code && e.path === path);
  expect(event).toBeDefined();
  return { issue, event };
}

describe("fixture negativi M4 (errori di volume, aperture e collisioni all'angolo θ atteso)", () => {
  it("ruota fuori dalla safe_zone → safe_zone_violation statica su transmissions[0]", () => {
    const { issue, event } = collisionEvent(
      "invalid/gear_outside_safe_zone.automa.json",
      "safe_zone_violation",
      "transmissions[0]",
    );
    expect(issue?.theta_deg).toBeUndefined();
    expect(event?.first_theta_deg).toBeNull();
    expect(event?.max_penetration_mm).toBeCloseTo(16, 3);
  });

  it("parte in zona vietata → forbidden_zone_violation con picco a θ = 180° e finestra 120°–240°", () => {
    const { issue, event } = collisionEvent(
      "invalid/part_in_forbidden_zone.automa.json",
      "forbidden_zone_violation",
      "parts[0]",
    );
    // y = 18·cos θ ± 6 entra nella zona y ≤ −15 per cos θ < −0,5; picco 18 − 9 = 9 mm a θ = 180°.
    expect(issue?.theta_deg).toBe(180);
    expect(event?.max_penetration_mm).toBeCloseTo(9, 3);
    expect(event?.first_theta_deg).toBe(122);
    expect(event?.last_theta_deg).toBe(238);
  });

  it("leva esterna che affonda nel guscio → mount_collision con picco a θ ≈ 255° e finestra limitata", () => {
    const { issue, event } = collisionEvent(
      "invalid/lever_hits_mount.automa.json",
      "mount_collision",
      "parts[0]",
    );
    // Profondità sotto il coperchio: 30·|sin θ| + 8·|cos θ| − 23, massima a 270° − atan(8/30).
    const peak = 270 - (Math.atan(8 / 30) * 180) / Math.PI;
    expect(Math.abs((issue?.theta_deg ?? 0) - peak)).toBeLessThanOrEqual(2);
    expect(event?.max_penetration_mm).toBeCloseTo(Math.hypot(30, 8) - 23, 1);
    expect(event?.first_theta_deg).toBeGreaterThan(200);
    expect(event?.last_theta_deg).toBeLessThan(320);
    expect(event?.first_theta_deg ?? 0).toBeLessThan(event?.last_theta_deg ?? 0);
  });

  it("asta fuori dall'apertura → exit_port_violation con picco a θ = 180° e finestra 120°–240°", () => {
    const { issue, event } = collisionEvent(
      "invalid/rod_outside_exit_port.automa.json",
      "exit_port_violation",
      "parts[0]",
    );
    // Asta y = 18·cos θ ± 3 nel corridoio y ∈ [−12, 24]: esce per cos θ < −0,5, picco 9 mm.
    expect(issue?.theta_deg).toBe(180);
    expect(event?.max_penetration_mm).toBeCloseTo(9, 3);
    expect(event?.first_theta_deg).toBe(122);
    expect(event?.last_theta_deg).toBe(238);
  });

  it("collisione tra due parti mobili → part_collision attorno a θ = 90°", () => {
    const { issue, event } = collisionEvent(
      "invalid/moving_parts_collision.automa.json",
      "part_collision",
      "parts[0]",
    );
    expect(issue?.theta_deg).toBeCloseTo(90, 1);
    // La finestra attraversa θ = 0 (first > last) e contiene il picco.
    expect(event?.first_theta_deg ?? 0).toBeGreaterThan(event?.last_theta_deg ?? 0);
    expect(event?.last_theta_deg ?? 0).toBeGreaterThanOrEqual(90);
  });
});

describe("corridoi exit_ports: verifica analitica della porzione dentro la parete", () => {
  // Parete superiore z ∈ [60, 65]; corridoio box largo 14 mm in X centrato nell'origine.
  const slab = { min: [-70, -50, 60] as V3, max: [70, 50, 65] as V3 };
  const port = makeObb(
    [0, 0, 65],
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [7, 8, 6],
  );

  it("un'asta lunga che sfiora il bordo del corridoio entrando nella parete piena è segnalata", () => {
    // Asse a x = 6, raggio 3: la superficie arriva a x = 9, 2 mm dentro la parete piena.
    // Le stazioni assiali di un campionamento discreto (11 mm) non cadono nella lastra da 5 mm.
    const rod = makeCylinder([6, 0, 62.5], [0, 0, 1], 3, 50);
    expect(envelopeSlabCoveredByPorts(rod, slab, [port])).toBe(false);
    expect(envelopeSlabPortExcess(rod, slab, [port])).toBeGreaterThan(1.9);
    expect(envelopeSlabPortExcess(rod, slab, [port])).toBeLessThan(2.1);
  });

  it("un'asta interamente nel corridoio è ammessa, senza corridoi è sempre fuori", () => {
    const rod = makeCylinder([2, 0, 62.5], [0, 0, 1], 3, 50);
    expect(envelopeSlabPortExcess(rod, slab, [port])).toBe(0);
    expect(envelopeSlabPortExcess(rod, slab, [])).toBe(Number.POSITIVE_INFINITY);
  });

  it("un box inclinato è contenuto solo se tutti i vertici della porzione stanno nel corridoio", () => {
    const tilt = (20 * Math.PI) / 180;
    const axes: [V3, V3, V3] = [
      [Math.cos(tilt), 0, -Math.sin(tilt)],
      [0, 1, 0],
      [Math.sin(tilt), 0, Math.cos(tilt)],
    ];
    const thin = makeObb([0, 0, 62.5], axes, [1, 2, 30]);
    expect(envelopeSlabPortExcess(thin, slab, [port])).toBe(0);
    const wide = makeObb([0, 0, 62.5], axes, [7, 2, 30]);
    expect(envelopeSlabPortExcess(wide, slab, [port])).toBeGreaterThan(0);
  });
});

describe("circularWindow (finestra θ sul periodo macchina letto in modo circolare)", () => {
  const thetas = Array.from({ length: 36 }, (_, i) => i * 10);
  it("finestra senza attraversare θ = 0", () => {
    expect(circularWindow([12, 13, 14], thetas, 360)).toEqual({ first: 120, last: 140 });
  });
  it("finestra che attraversa θ = 0 (first > last)", () => {
    expect(circularWindow([0, 1, 34, 35], thetas, 360)).toEqual({ first: 340, last: 10 });
  });
  it("due finestre: sceglie l'arco più stretto che le contiene", () => {
    expect(circularWindow([2, 3, 30, 31], thetas, 360)).toEqual({ first: 300, last: 30 });
  });
  it("violazione su tutto il ciclo", () => {
    expect(
      circularWindow(
        thetas.map((_, i) => i),
        thetas,
        360,
      ),
    ).toEqual({ first: 0, last: 350 });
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

describe("esclusione delle coppie: solo corpi collegati direttamente", () => {
  function bodiesOf(doc: ReturnType<typeof example>, thetaDeg = 0): Map<string, CollisionBody> {
    const graph = buildKinematicGraph(doc);
    const tx = analyzeTransmissions(doc, graph);
    return new Map(collectEnvelopesAt(doc, graph, tx, thetaDeg).map((b) => [b.key, b]));
  }
  const pair = (bodies: Map<string, CollisionBody>, a: string, b: string) => {
    const ba = bodies.get(a);
    const bb = bodies.get(b);
    expect(ba, a).toBeDefined();
    expect(bb, b).toBeDefined();
    return shouldSkipPair(ba as CollisionBody, bb as CollisionBody);
  };

  it("4-bar: esclusi i membri con un perno in comune, controllati quelli non adiacenti", () => {
    const bodies = bodiesOf(example());
    expect(pair(bodies, "mech:leg_4bar:crank", "mech:leg_4bar:coupler")).toBe(true);
    expect(pair(bodies, "mech:leg_4bar:coupler", "mech:leg_4bar:rocker")).toBe(true);
    expect(pair(bodies, "mech:leg_4bar:crank", "mech:leg_4bar:rocker")).toBe(false);
    // Parte sulla biella: esclusa dalla biella e dai membri adiacenti, non da altri meccanismi.
    expect(pair(bodies, "part:part_leg", "mech:leg_4bar:coupler")).toBe(true);
    expect(pair(bodies, "part:part_leg", "mech:leg_4bar:rocker")).toBe(true);
    expect(pair(bodies, "part:part_leg", "mech:cam_head:cam")).toBe(false);
    // Convenzione manovella a sbalzo: i membri non si controllano contro l'albero che li aziona…
    expect(pair(bodies, "mech:leg_4bar:coupler", "shaft:shaft_main")).toBe(true);
    // …ma sì contro gli altri alberi.
    expect(pair(bodies, "mech:leg_4bar:coupler", "shaft:shaft_cam")).toBe(false);
  });

  it("camma: cedente escluso dalla camma, ingranaggi in presa esclusi tra loro", () => {
    const bodies = bodiesOf(example());
    expect(pair(bodies, "part:part_head", "mech:cam_head:cam")).toBe(true);
    expect(pair(bodies, "tx:gear_main_to_cam:driver", "tx:gear_main_to_cam:driven")).toBe(true);
    expect(pair(bodies, "tx:gear_main_to_cam:driven", "mech:leg_4bar:crank")).toBe(false);
  });

  it("onda multi-fase: stadi diversi controllati tra loro", () => {
    const doc = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "woodpecker_cam_wave_rack.automa.json"), "utf8"),
    );
    const bodies = bodiesOf(doc);
    expect(pair(bodies, "mech:crest_wave:s0:crank", "mech:crest_wave:s0:yoke")).toBe(true);
    expect(pair(bodies, "mech:crest_wave:s0:crank", "mech:crest_wave:s1:crank")).toBe(false);
    expect(pair(bodies, "mech:crest_wave:s0:yoke", "mech:crest_wave:s1:yoke")).toBe(false);
  });

  it("una parte sul bilanciere che invade la manovella dello stesso 4-bar è segnalata", () => {
    const doc = example();
    doc.parts.push({
      id: "part_rocker_block",
      placement: "external",
      attach: { mechanism_id: "leg_4bar", member: "rocker" },
      joint_type: "fixed",
      proxy: { shape: "box", size: [400, 400, 4], anchor: "center", offset: [0, 0, 0] },
      imported_mesh: null,
      fabrication: { process: "fdm", exports: ["stl"] },
      blender: { split: false, locked_manual_edits: false, role: "mechanical" },
    });
    const report = analyzeProject(doc);
    const hit = report.derived?.collisions.events.find(
      (e) =>
        e.code === "part_collision" &&
        ((e.target_id === "part_rocker_block" && e.other_id === "leg_4bar") ||
          (e.target_id === "leg_4bar" && e.other_id === "part_rocker_block")),
    );
    expect(hit).toBeDefined();
    // Il percorso del secondo corpo serve alla PWA per evidenziarlo in allarme.
    const legIdx = doc.mechanisms.findIndex((m) => m.id === "leg_4bar");
    const partPath = `parts[${doc.parts.length - 1}]`;
    expect([hit?.path, hit?.other_path].sort()).toEqual([`mechanisms[${legIdx}]`, partPath].sort());
  });
});

describe("copertura aggiuntiva M4: fase snap stretta, supporto wall e proxy plane", () => {
  it("campionamento adattivo intercetta una fase snap stretta compresa tra due campioni base", () => {
    // Con baseStepDeg = 20 i campioni base cadono a 0, 20, 40, ..., 340°. Salita e ricaduta
    // stanno tutte dentro [180, 200] e il cedente ha alzata 0 su entrambi gli estremi: lo
    // spostamento tra i due campioni base è nullo, quindi solo il controllo sull'arco delle fasi
    // `drop`/`snap` può far infittire l'intervallo. Con `cycloidal` al posto di `snap` non si infittisce.
    const sampleWith = (law: "snap" | "cycloidal") => {
      const doc = loadJson("benchmark_woodpecker.automa.json") as ReturnType<typeof example>;
      const cam = doc.mechanisms.find((m) => m.kind === "radial_cam");
      expect(cam?.kind).toBe("radial_cam");
      if (cam?.kind === "radial_cam") {
        cam.phases = [
          { from_deg: 0, to_deg: 184, law: "dwell", to_lift: 0 },
          { from_deg: 184, to_deg: 187, law: "cycloidal", to_lift: 2 },
          { from_deg: 187, to_deg: 190, law, to_lift: 0 },
          { from_deg: 190, to_deg: 360, law: "dwell", to_lift: 0 },
        ];
      }
      return analyzeProject(doc, { baseStepDeg: 20 }).derived?.collisions;
    };
    const snap = sampleWith("snap");
    expect(snap?.adaptive_refinements).toBeGreaterThan(0);
    expect(snap?.min_step_deg).toBeLessThan(20);
    const control = sampleWith("cycloidal");
    expect(control?.adaptive_refinements).toBe(0);
  });

  it("segnala violazioni su supporto wall e su parti con proxy plane", () => {
    const wall = loadJson("wall_bevel_and_linkages.automa.json") as ReturnType<typeof example>;
    // Parte esterna a piastra (`plane`) posizionata dentro il pannello della parete (y = 2)
    wall.parts.push({
      id: "part_wall_plane_hit",
      placement: "external",
      attach: { mount: true },
      joint_type: "fixed",
      proxy: {
        shape: "plane",
        size: [20, 20],
        normal: [0, 1, 0],
        anchor: "center",
        offset: [0, 2, 0],
      },
      imported_mesh: null,
      fabrication: { process: "fdm", exports: ["stl"] },
      blender: { split: false, locked_manual_edits: false, role: "mechanical" },
    });
    const report = analyzeProject(wall);
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (i) => i.code === "mount_collision" && i.message.includes("part_wall_plane_hit"),
      ),
    ).toBe(true);
  });
});
