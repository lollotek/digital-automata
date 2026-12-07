import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Automa } from "@da/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildKinematicGraph,
  cross,
  DEFAULT_LAYER_STEP_MM,
  dot,
  frameToWorld,
  norm,
  partWorldFrame,
  type RigidFrame3D,
  resolveAttachFrame,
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
});
