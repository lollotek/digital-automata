import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  analyzeProject,
  bevelPairFramesAt,
  frameToQuaternionWxyz,
  partOrientedWorldFrame,
  planarMemberFramesAt,
  type RigidFrame3D,
  rackPinionFramesAt,
  radialCamFramesAt,
  shaftFrameAt,
  spurPairFramesAt,
  type V3,
  waveStageFramesAt,
} from "@da/core";
import { describe, expect, it } from "vitest";
import { BLENDER_MANIFEST_VERSION, buildBlenderManifest } from "../src";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

function loadFixture(name: string) {
  const raw = JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as unknown;
  return analyzeProject(raw);
}

function expectVec3Close(a: V3, b: V3, tol = 1e-4) {
  expect(Math.abs(a[0] - b[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(a[1] - b[1])).toBeLessThanOrEqual(tol);
  expect(Math.abs(a[2] - b[2])).toBeLessThanOrEqual(tol);
}

function expectFrameClose(a: RigidFrame3D, b: RigidFrame3D, tol = 1e-4) {
  expectVec3Close(a.origin, b.origin, tol);
  expectVec3Close(a.u, b.u, tol);
  expectVec3Close(a.v, b.v, tol);
  expectVec3Close(a.w, b.w, tol);
}

describe("M9: parità pose3d.ts ↔ buildBlenderManifest e animazione campionata", () => {
  it("le pose del manifest Blender v2 coincidono con le API unificate di pose3d.ts", () => {
    const fixtures = [
      "pedestal_head_and_leg.automa.json",
      "wall_bevel_and_linkages.automa.json",
      "woodpecker_cam_wave_rack.automa.json",
    ];

    for (const fname of fixtures) {
      const report = loadFixture(fname);
      expect(report.valid, fname).toBe(true);
      const doc = report.data;
      const graph = report.graph;
      if (!doc || !graph) continue;
      const manifest = buildBlenderManifest(report);
      expect(manifest.blender_manifest_version).toBe(BLENDER_MANIFEST_VERSION);
      const byId = new Map(manifest.objects.map((o) => [o.automa_id, o]));

      // Alberi
      for (const s of doc.shafts) {
        const sf = shaftFrameAt(doc, graph, s.id, 0);
        const obj = byId.get(s.id);
        expect(sf && obj, `${fname}:${s.id}`).toBeTruthy();
        if (sf && obj) expectFrameClose(obj.frame, sf.startFrame);
      }

      // Trasmissioni (spur_pair, bevel_pair_90, rack_pinion — nessun salto silenzioso)
      for (const t of doc.transmissions) {
        if (t.kind === "spur_pair") {
          const geom = report.transmissions?.spur.get(t.id);
          const frames = geom ? spurPairFramesAt(doc, graph, t, geom, 0) : null;
          const d1 = byId.get(`${t.id}_driver`);
          const d2 = byId.get(`${t.id}_driven`);
          expect(frames, `${fname}:${t.id}`).not.toBeNull();
          expect(d1, `${fname}:${t.id}_driver`).toBeDefined();
          expect(d2, `${fname}:${t.id}_driven`).toBeDefined();
          if (frames && d1 && d2) {
            expectFrameClose(d1.frame, frames.driverFrame);
            expectFrameClose(d2.frame, frames.drivenFrame);
          }
        } else if (t.kind === "bevel_pair_90") {
          const geom = report.transmissions?.bevel.get(t.id);
          const frames = geom ? bevelPairFramesAt(doc, graph, t, geom, 0) : null;
          const d1 = byId.get(`${t.id}_driver`);
          const d2 = byId.get(`${t.id}_driven`);
          expect(frames, `${fname}:${t.id}`).not.toBeNull();
          expect(d1, `${fname}:${t.id}_driver`).toBeDefined();
          expect(d2, `${fname}:${t.id}_driven`).toBeDefined();
          if (frames && d1 && d2) {
            expectFrameClose(d1.frame, frames.driver.heelFrame);
            expectFrameClose(d2.frame, frames.driven.heelFrame);
          }
        } else if (t.kind === "rack_pinion") {
          const frames = rackPinionFramesAt(doc, graph, t, 0);
          const pinion = byId.get(`${t.id}_pinion`);
          const rack = byId.get(`${t.id}_rack`);
          expect(frames, `${fname}:${t.id}`).not.toBeNull();
          expect(pinion, `${fname}:${t.id}_pinion`).toBeDefined();
          expect(rack, `${fname}:${t.id}_rack`).toBeDefined();
          if (frames && pinion && rack) {
            expectFrameClose(pinion.frame, frames.pinionFrame);
            expectFrameClose(rack.frame, frames.rackFrame);
          }
        }
      }

      // Meccanismi (radial_cam, four_bar, multi_phase_wave — nessun salto silenzioso)
      for (const m of doc.mechanisms) {
        if (!m.enabled) continue;
        if (m.kind === "radial_cam") {
          const cf = radialCamFramesAt(doc, graph, m, 0);
          const obj = byId.get(m.id);
          expect(cf && obj, `${fname}:${m.id}`).toBeTruthy();
          if (cf && obj) expectFrameClose(obj.frame, cf.camFrame);
        } else if (m.kind === "four_bar") {
          const pf = planarMemberFramesAt(doc, graph, m, 0);
          const coupler = byId.get(`${m.id}_coupler`);
          const rocker = byId.get(`${m.id}_rocker`);
          expect(pf?.members.coupler && coupler, `${fname}:${m.id}_coupler`).toBeTruthy();
          expect(pf?.members.rocker && rocker, `${fname}:${m.id}_rocker`).toBeTruthy();
          if (pf?.members.coupler && coupler) expectFrameClose(coupler.frame, pf.members.coupler);
          if (pf?.members.rocker && rocker) expectFrameClose(rocker.frame, pf.members.rocker);
        } else if (m.kind === "multi_phase_wave") {
          const wf = waveStageFramesAt(doc, graph, m, 0);
          expect(wf, `${fname}:${m.id}`).not.toBeNull();
          if (wf) {
            for (const seg of wf.stages) {
              const crankId =
                m.stage.kind === "eccentric"
                  ? `${m.id}_seg${seg.index}_disc`
                  : `${m.id}_seg${seg.index}_crank`;
              const obj = byId.get(crankId);
              expect(obj, `${fname}:${crankId}`).toBeDefined();
              if (obj) expectFrameClose(obj.frame, seg.crankFrame);
            }
          }
        }
      }

      // Parti (con orientamento proxy.axis / proxy.normal)
      for (const p of doc.parts) {
        const wf = partOrientedWorldFrame(doc, graph, p, 0);
        const obj = byId.get(p.id);
        expect(wf && obj, `${fname}:${p.id}`).toBeTruthy();
        if (wf && obj) expectFrameClose(obj.frame, wf);
      }
    }
  });

  it("campiona l'animazione completa (sampled_frames) per bielle, bilancieri e parti mobili con quaternioni continui", () => {
    const report = loadFixture("pedestal_head_and_leg.automa.json");
    const manifest = buildBlenderManifest(report);
    const byId = new Map(manifest.objects.map((o) => [o.automa_id, o]));

    for (const id of ["leg_4bar_coupler", "leg_4bar_rocker", "part_head", "part_leg"]) {
      const obj = byId.get(id);
      expect(obj?.animation, id).toBeDefined();
      expect(obj?.animation?.kind).toBe("sampled_frames");
      const samples = obj?.animation?.samples ?? [];
      expect(samples.length).toBeGreaterThan(10);
      expect(samples[0]?.theta_deg).toBe(0);
      expect(samples.at(-1)?.theta_deg).toBe(manifest.machine_period_deg);

      // Verifica continuità di emisfero sui quaternioni (nessun flip improvviso)
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1]?.quat_wxyz;
        const b = samples[i]?.quat_wxyz;
        if (!a || !b) continue;
        const qDot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        expect(qDot).toBeGreaterThanOrEqual(0);
      }
    }

    // Il piedistallo fisso (`mount: true`) non deve avere `animation`
    expect(byId.get("part_pedestal_shell")?.animation).toBeUndefined();

    // `frameToQuaternionWxyz` produce quaternioni unitari
    const headFrame = byId.get("part_head")?.frame;
    expect(headFrame).toBeDefined();
    if (headFrame) {
      const q = frameToQuaternionWxyz(headFrame);
      expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 5);
    }
  });

  it("espone json_pointer_base su tutti gli oggetti di controllo per la generazione patch D009", () => {
    const report = loadFixture("pedestal_head_and_leg.automa.json");
    const manifest = buildBlenderManifest(report);
    for (const ctrl of manifest.controls) {
      expect(ctrl.json_pointer_base.startsWith("/")).toBe(true);
    }
    const portCtrl = manifest.controls.find(
      (c) => c.automa_id === "ctrl_exit_port_port_follower_rod",
    );
    expect(portCtrl?.json_pointer_base).toBe("/mount/exit_ports/0");
  });
});
