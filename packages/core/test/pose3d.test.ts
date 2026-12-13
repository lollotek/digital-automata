import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Automa } from "@da/schema";
import { validateAutoma } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  buildKinematicGraph,
  checkParentAttachPlacement,
  cross,
  DEFAULT_LAYER_STEP_MM,
  dot,
  frameToWorld,
  mechanismInputAngleDeg,
  norm,
  partWorldFrame,
  type RigidFrame3D,
  resolveAttachFrame,
  resolveShaftAngleDeg,
  solvePlanar,
} from "../src";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const loadFixture = (name: string): Automa =>
  JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as Automa;

function expectRightHandedOrthonormal(f: RigidFrame3D) {
  expect(norm(f.u)).toBeCloseTo(1, 9);
  expect(norm(f.v)).toBeCloseTo(1, 9);
  expect(norm(f.w)).toBeCloseTo(1, 9);
  expect(dot(f.u, f.v)).toBeCloseTo(0, 9);
  expect(dot(f.u, f.w)).toBeCloseTo(0, 9);
  expect(dot(f.v, f.w)).toBeCloseTo(0, 9);
  const uv = cross(f.u, f.v);
  expect(uv[0]).toBeCloseTo(f.w[0], 9);
  expect(uv[1]).toBeCloseTo(f.w[1], 9);
  expect(uv[2]).toBeCloseTo(f.w[2], 9);
}

describe("contratto unico di posa 3D nel core (D017)", () => {
  it("risolve tutte le parti dei 3 fixture come terne ortonormali destrorse", () => {
    for (const file of [
      "pedestal_head_and_leg.automa.json",
      "wall_bevel_and_linkages.automa.json",
      "woodpecker_cam_wave_rack.automa.json",
    ]) {
      const doc = loadFixture(file);
      const graph = buildKinematicGraph(doc);
      for (const theta of [0, 90, 180, 360]) {
        for (const part of doc.parts) {
          const frame = partWorldFrame(doc, graph, part, theta);
          expect(frame, `${file} ${part.id} @ ${theta}°`).not.toBeNull();
          if (frame) expectRightHandedOrthonormal(frame);
        }
      }
    }
  });

  it("mount, shaft_id, radial_cam, multi_phase_wave e rack_pinion seguono schema_json.md §2", () => {
    const ped = loadFixture("pedestal_head_and_leg.automa.json");
    const pedGraph = buildKinematicGraph(ped);

    // 1. Mount: origine e assi canonici
    const mf = resolveAttachFrame(ped, pedGraph, { mount: true }, 45);
    expect(mf).toEqual({
      origin: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 1, 0],
      w: [0, 0, 1],
    });

    // 2. Shaft: ruota attorno ad axis con rapporto con segno k
    const s0 = resolveAttachFrame(ped, pedGraph, { shaft_id: "shaft_main" }, 0);
    const s90 = resolveAttachFrame(ped, pedGraph, { shaft_id: "shaft_main" }, 90);
    expect(s0).not.toBeNull();
    expect(s90).not.toBeNull();
    if (s0 && s90) {
      expect(s0.origin).toEqual([0, -15, 20]);
      // shaft_main ha k = -1 (cw): ruotando di 90° u diventa perpendicolare a u(0)
      expect(dot(s0.u, s90.u)).toBeCloseTo(0, 9);
    }

    // 3. Camma traslante (cam_head): a θ = 360° (alzata 6 mm), Z del centro rullo = 40,25 + 14,866 + 6 = 61,116
    const camTop = resolveAttachFrame(
      ped,
      pedGraph,
      { mechanism_id: "cam_head", member: "follower" },
      360,
    );
    expect(camTop?.origin[2]).toBeCloseTo(40.25 + Math.sqrt(221) + 6, 3);
    expect(camTop?.u).toEqual([0, 0, 1]);

    // 4. Onda multi-fase (woodpecker crest_wave): segment_2 spostato lungo axis (+X) di 2 × pitch = 16 mm
    const wp = loadFixture("woodpecker_cam_wave_rack.automa.json");
    const wpGraph = buildKinematicGraph(wp);
    const seg0 = resolveAttachFrame(
      wp,
      wpGraph,
      { mechanism_id: "crest_wave", member: "segment_0" },
      0,
    );
    const seg2 = resolveAttachFrame(
      wp,
      wpGraph,
      { mechanism_id: "crest_wave", member: "segment_2" },
      0,
    );
    expect(seg0).not.toBeNull();
    expect(seg2).not.toBeNull();
    if (seg0 && seg2) {
      expect(seg2.origin[0] - seg0.origin[0]).toBeCloseTo(16, 6);
    }

    // 5. Cremagliera (woodpecker rack_slide): a θ = 0 su −v = −Z a distanza 9 mm; a θ = 180° avanza di 9π lungo +Y
    const r0 = resolveAttachFrame(
      wp,
      wpGraph,
      { transmission_id: "rack_slide", member: "rack" },
      0,
    );
    const r180 = resolveAttachFrame(
      wp,
      wpGraph,
      { transmission_id: "rack_slide", member: "rack" },
      180,
    );
    expect(r0?.origin[2]).toBeCloseTo(25 - 9, 6);
    expect(r180?.origin[1]).toBeCloseTo(9 * Math.PI, 6);
    expect(r180?.u).toEqual([0, 1, 0]);
  });

  it("applica lo scostamento del livello `layer` lungo l'asse dell'albero e restituisce null su meccanismo disattivato", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const graph = buildKinematicGraph(doc);
    // tail_wave è disattivato → null
    expect(
      resolveAttachFrame(doc, graph, { mechanism_id: "tail_wave", member: "segment_0" }, 0),
    ).toBeNull();

    const base = resolveAttachFrame(doc, graph, { mechanism_id: "leg_4bar", member: "rocker" }, 0);
    if (doc.mechanisms[1]) doc.mechanisms[1].layer = 2;
    const shifted = resolveAttachFrame(
      doc,
      graph,
      { mechanism_id: "leg_4bar", member: "rocker" },
      0,
    );
    expect(base).not.toBeNull();
    expect(shifted).not.toBeNull();
    if (base && shifted) {
      expect(shifted.origin[0] - base.origin[0]).toBeCloseTo(2 * DEFAULT_LAYER_STEP_MM, 9);
      // frameToWorld trasla lungo (u, v, w)
      const pt = frameToWorld(shifted, [3, 4, 5]);
      expect(
        norm([pt[0] - shifted.origin[0], pt[1] - shifted.origin[1], pt[2] - shifted.origin[2]]),
      ).toBeCloseTo(Math.hypot(3, 4, 5), 9);
    }
  });

  it("proprietà (fast-check): terna ortonormale destrorsa a qualsiasi θ su leg_4bar e cam_head", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    const graph = buildKinematicGraph(doc);
    fc.assert(
      fc.property(fc.double({ min: -720, max: 1440, noNaN: true }), (theta) => {
        const f1 = resolveAttachFrame(
          doc,
          graph,
          { mechanism_id: "leg_4bar", member: "coupler_point" },
          theta,
        );
        const f2 = resolveAttachFrame(
          doc,
          graph,
          { mechanism_id: "cam_head", member: "follower" },
          theta,
        );
        expect(f1).not.toBeNull();
        expect(f2).not.toBeNull();
        if (f1) expectRightHandedOrthonormal(f1);
        if (f2) expectRightHandedOrthonormal(f2);
      }),
      { numRuns: 40 },
    );
  });

  it("M10 (parent_attach): il frame di un meccanismo figlio resta rigidamente ancorato al membro padre a qualsiasi θ", () => {
    const doc = loadFixture("pedestal_head_and_leg.automa.json");
    doc.mechanisms.push({
      id: "seg_child",
      kind: "crank_direct",
      enabled: true,
      placement: "external",
      shaft_id: "shaft_main",
      axial_position: 0,
      u_axis: [1, 0, 0],
      radius: 12,
      parent_attach: { mechanism_id: "leg_4bar", member: "rocker" },
      parent_offset: [15, 0, 0],
    });
    const graph = buildKinematicGraph(doc);
    expect(graph.diagnostics).toEqual([]);
    fc.assert(
      fc.property(fc.double({ min: 0, max: 720, noNaN: true }), (theta) => {
        const parent = resolveAttachFrame(
          doc,
          graph,
          { mechanism_id: "leg_4bar", member: "rocker" },
          theta,
        );
        const child = resolveAttachFrame(
          doc,
          graph,
          { mechanism_id: "seg_child", member: "crank" },
          theta,
        );
        expect(parent).not.toBeNull();
        expect(child).not.toBeNull();
        if (!parent || !child) return;
        expectRightHandedOrthonormal(child);
        const expectedOrigin = frameToWorld(parent, [15, 0, 0]);
        for (let k = 0; k < 3; k++) {
          expect(child.origin[k]).toBeCloseTo(expectedOrigin[k] as number, 6);
        }
      }),
      { numRuns: 30 },
    );
  });
});

describe("parent_attach a semantica assoluta (D019)", () => {
  /** Angolo con segno (gradi) da `a` a `b` attorno a `axis`. */
  const signedAngle = (a: readonly number[], b: readonly number[], axis: readonly number[]) => {
    const c = cross(a as [number, number, number], b as [number, number, number]);
    return (
      (Math.atan2(dot(c, axis as [number, number, number]), dot(a as never, b as never)) * 180) /
      Math.PI
    );
  };
  const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;

  it("la manovella di un figlio coassiale al perno del padre segue il proprio albero 1:1 nel mondo", () => {
    const doc = loadFixture("articulated_koi_spine.automa.json");
    const graph = buildKinematicGraph(doc);
    expect(graph.diagnostics).toEqual([]);
    const crank0 = resolveAttachFrame(
      doc,
      graph,
      { mechanism_id: "spine_seg_1", member: "crank" },
      0,
    );
    const alpha0 = resolveShaftAngleDeg(doc, graph, "shaft_tail", 0);
    expect(crank0).not.toBeNull();
    expect(alpha0).not.toBeNull();
    for (let theta = 0; theta <= 360; theta += 15) {
      const crank = resolveAttachFrame(
        doc,
        graph,
        { mechanism_id: "spine_seg_1", member: "crank" },
        theta,
      );
      const alpha = resolveShaftAngleDeg(doc, graph, "shaft_tail", theta);
      if (!crank || !crank0 || alpha === null || alpha0 === null) throw new Error("posa nulla");
      // L'albero `shaft_tail` ha asse +X come il piano del padre: rotazione del mondo = Δα.
      expect(wrap(signedAngle(crank0.u, crank.u, crank.w) - (alpha - alpha0))).toBeCloseTo(0, 6);
      // Il centro della manovella resta sull'asse dell'albero (coassiale al perno del braccio).
      expect(Math.hypot(crank.origin[1] - 30, crank.origin[2] - 26)).toBeLessThan(1e-6);
    }
  });

  it("segnala parent_attach_off_shaft se il figlio si allontana dall'asse o esce dallo span", () => {
    const doc = loadFixture("articulated_koi_spine.automa.json");
    const child = doc.mechanisms.find((m) => m.id === "spine_seg_1");
    if (!child) throw new Error("fixture senza spine_seg_1");
    child.parent_offset = [20, 0, 130];
    const graph = buildKinematicGraph(doc);
    const diags = checkParentAttachPlacement(doc, graph);
    expect(diags.map((d) => [d.code, d.path])).toEqual([
      ["parent_attach_off_shaft", "mechanisms[1].parent_attach"],
      ["parent_attach_off_shaft", "mechanisms[1].parent_offset"],
    ]);
    expect(diags.every((d) => d.severity === "warning")).toBe(true);
    expect(analyzeProject(doc).issues.some((i) => i.code === "parent_attach_off_shaft")).toBe(true);
  });

  it("rifiuta un figlio il cui albero non è parallelo all'asse della catena", () => {
    const doc = loadFixture("articulated_koi_spine.automa.json");
    const tail = doc.shafts.find((s) => s.id === "shaft_tail");
    if (!tail) throw new Error("fixture senza shaft_tail");
    tail.axis = [0, 1, 0];
    const report = validateAutoma(doc);
    expect(report.issues.map((i) => [i.code, i.path])).toContainEqual([
      "parent_attach_axis_mismatch",
      "mechanisms[1].shaft_id",
    ]);
  });

  it("compensa u_axis del figlio in mechanismInputAngleDeg e calcola θ reale in analyzeMechanisms", () => {
    const doc = loadFixture("articulated_koi_spine.automa.json");
    const child = doc.mechanisms.find((m) => m.id === "spine_seg_1");
    if (child?.kind !== "four_bar") throw new Error("fixture senza spine_seg_1");

    const baseGraph = buildKinematicGraph(doc);
    const crank0Base = resolveAttachFrame(
      doc,
      baseGraph,
      { mechanism_id: "spine_seg_1", member: "crank" },
      0,
    );

    // Ruotare `u_axis` del figlio di +90° nel piano padre non deve spostare la fase assoluta della manovella a θ = 0.
    child.u_axis = [0, 1, 0];
    const rotGraph = buildKinematicGraph(doc);
    const crank0Rot = resolveAttachFrame(
      doc,
      rotGraph,
      { mechanism_id: "spine_seg_1", member: "crank" },
      0,
    );
    expect(crank0Base).not.toBeNull();
    expect(crank0Rot).not.toBeNull();
    if (crank0Base && crank0Rot) {
      expect(wrap(signedAngle(crank0Base.u, crank0Rot.u, crank0Rot.w))).toBeCloseTo(0, 6);
    }

    // L'angolo θ riportato per l'estremo di μ del figlio corrisponde al reale φ(θ) = s·α(θ) − β(θ).
    const report = analyzeProject(doc);
    const derivedChild = report.derived?.mechanisms.find((m) => m.id === "spine_seg_1");
    const minMuTheta = derivedChild?.four_bar?.transmission_angle_theta_deg?.[0];
    const minMu = derivedChild?.four_bar?.transmission_angle_deg?.[0];
    expect(minMuTheta).toBeTypeOf("number");
    expect(minMu).toBeTypeOf("number");
    if (minMuTheta !== undefined && minMu !== undefined && report.graph) {
      const phi = mechanismInputAngleDeg(doc, report.graph, child, minMuTheta);
      expect(phi).not.toBeNull();
      if (phi !== null) {
        const pose = solvePlanar(child, phi);
        expect(pose.closed).toBe(true);
        const a = pose.points.A;
        const g = pose.points.G;
        if (a && g) {
          const d = Math.hypot(a[0] - g[0], a[1] - g[1]);
          const cosMu =
            (child.coupler * child.coupler + child.rocker * child.rocker - d * d) /
            (2 * child.coupler * child.rocker);
          const actualMu = (Math.acos(Math.max(-1, Math.min(1, cosMu))) * 180) / Math.PI;
          expect(actualMu).toBeCloseTo(minMu, 2);
        }
      }
    }
  });
});
