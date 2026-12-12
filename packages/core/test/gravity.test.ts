import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import { analyzeProject } from "../src";

const FIXTURE = resolve(import.meta.dirname, "../../../fixtures/pedestal_head_and_leg.automa.json");
const example = (): Automa => JSON.parse(readFileSync(FIXTURE, "utf8")) as Automa;

describe("gravità sull'esempio completo (docs/schema_json.md §4.1)", () => {
  const report = analyzeProject(example());

  it("caduta 6 mm in 30°: richiesti ≈ 54 mm/s² a 12 rpm, limite distacco ≈ 161 rpm (≈ 114 rpm con margine 0,5)", () => {
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.notYetChecked).toEqual([]);

    const g = report.derived?.gravity.find((x) => x.mechanism_id === "cam_head");
    expect(g).toBeDefined();
    expect(g?.motion).toBe("translating");
    expect(g?.effective_gravity_mm_s2).toBeCloseTo(9810, 3);
    // 432/π · (2π·6/60)² ≈ 54,29 mm/s²
    expect(g?.required_accel_mm_s2).toBeCloseTo(54.29, 1);
    // Limite senza margine ≈ 161,3 rpm manovella; con margine 0,5 ≈ 114,1 rpm
    expect(g?.max_rpm_crank).toBeCloseTo(161.3, 0);
    expect(g?.max_rpm_crank_with_margin).toBeCloseTo(114.1, 0);
    // Punto critico nella prima metà della caduta (φ ≈ 187,5°, θ ≈ 375°)
    expect(g?.critical_theta_deg).toBeCloseTo(375, 0);
  });
});

describe("distacco del cedente (warning vs error) e ritorno impossibile", () => {
  it("distingue warning (tra soglia con margine e g_eff) da error (oltre g_eff)", () => {
    // Tra 114,1 rpm e 161,3 rpm → warning (margine superato ma nessun distacco fisico)
    const warnDoc = example();
    if (warnDoc.drives[0]) warnDoc.drives[0].rpm = 130;
    const rWarn = analyzeProject(warnDoc);
    expect(rWarn.valid).toBe(true);
    expect(rWarn.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "warning:gravity_follower_liftoff",
    );

    // Oltre 161,3 rpm → error (distacco fisico)
    const errDoc = example();
    if (errDoc.drives[0]) errDoc.drives[0].rpm = 180;
    const rErr = analyzeProject(errDoc);
    expect(rErr.valid).toBe(false);
    expect(rErr.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "error:gravity_follower_liftoff",
    );
  });

  it("cedente orientato orizzontalmente o verso il basso: errore gravity_return_impossible", () => {
    const horiz = example();
    if (
      horiz.mechanisms[0]?.kind === "radial_cam" &&
      horiz.mechanisms[0].follower.motion === "translating"
    ) {
      // u_axis = [0,1,0] è orizzontale (g = [0,0,-1] → g_eff = 0)
      horiz.mechanisms[0].follower.direction = [1, 0];
    }
    const rHoriz = analyzeProject(horiz);
    expect(rHoriz.valid).toBe(false);
    expect(rHoriz.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "error:gravity_return_impossible",
    );

    const inverted = example();
    inverted.world.gravity.direction = [0, 0, 1]; // gravità verso l'alto
    const rInv = analyzeProject(inverted);
    expect(rInv.valid).toBe(false);
    expect(rInv.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "error:gravity_return_impossible",
    );
  });

  it("fase snap con ritorno a gravità: nessun falso positivo di distacco, ma verifica orientamento", () => {
    const doc = example();
    if (doc.mechanisms[0]?.kind === "radial_cam") {
      doc.mechanisms[0].phases = [
        { from_deg: 0, to_deg: 180, law: "cycloidal", to_lift: 6 },
        { from_deg: 180, to_deg: 190, law: "snap", to_lift: 0 },
        { from_deg: 190, to_deg: 360, law: "dwell", to_lift: 0 },
      ];
    }
    const r = analyzeProject(doc);
    expect(r.valid).toBe(true);
    expect(r.issues.filter((i) => i.code === "gravity_follower_liftoff")).toEqual([]);
  });

  it("cedente oscillante: modello conservativo a massa puntiforme e verifica orientamento", () => {
    const doc = example();
    if (doc.mechanisms[0]?.kind === "radial_cam") {
      // pivot su +u ([25, 0]), open → braccio verso +v (+Z), apertura aumenta Z, gravità (-Z) richiama il braccio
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
    doc.parts = [];
    doc.motions[0] = {
      id: "head_osc",
      target: { mechanism_id: "cam_head", member: "follower" },
      kind: "oscillate",
      params: { amplitude_deg: 6, period_deg: 720 },
    };
    const rOk = analyzeProject(doc);
    expect(rOk.valid).toBe(true);
    const g = rOk.derived?.gravity.find((x) => x.mechanism_id === "cam_head");
    expect(g?.motion).toBe("oscillating");
    expect(g?.effective_gravity_mm_s2).toBeGreaterThan(5000);
    expect(g?.max_rpm_crank).toBeGreaterThan(100);

    // Con gravità invertita → errore gravity_return_impossible
    doc.world.gravity.direction = [0, 0, 1];
    const rInv = analyzeProject(doc);
    expect(rInv.valid).toBe(false);
    expect(rInv.issues.map((i) => `${i.severity}:${i.code}`)).toContain(
      "error:gravity_return_impossible",
    );
  });

  it("cedente oscillante con g tangenziale che cambia segno nel ciclo: errore con θ e rpm massimo 0", () => {
    const doc = example();
    if (doc.mechanisms[0]?.kind === "radial_cam") {
      // La direzione di apertura del braccio spazia ~54°…60° nel piano (u = +Y, v = +Z):
      // con g a 147° nel piano, g_tang > 0 a inizio corsa e < 0 a fine corsa (anche in salita).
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
    doc.parts = [];
    doc.motions[0] = {
      id: "head_osc",
      target: { mechanism_id: "cam_head", member: "follower" },
      kind: "oscillate",
      params: { amplitude_deg: 6, period_deg: 720 },
    };
    const a = (147 * Math.PI) / 180;
    doc.world.gravity.direction = [0, Math.cos(a), Math.sin(a)];
    const r = analyzeProject(doc);
    expect(r.valid).toBe(false);
    const err = r.issues.find((i) => i.code === "gravity_return_impossible");
    expect(err?.severity).toBe("error");
    expect(err?.theta_deg).toBeTypeOf("number");
    const g = r.derived?.gravity.find((x) => x.mechanism_id === "cam_head");
    expect(g?.max_rpm_crank).toBe(0);
    expect(g?.effective_gravity_mm_s2).toBeLessThanOrEqual(0);
  });

  it("cedente oscillante non chiudibile: nessun errore di gravità in aggiunta a quello geometrico", () => {
    const doc = example();
    if (doc.mechanisms[0]?.kind === "radial_cam") {
      doc.mechanisms[0].follower = {
        motion: "oscillating",
        contact: "roller",
        roller_radius: 2,
        pivot: [60, 0],
        arm_length: 10,
        assembly_branch: "open",
        return: "gravity",
      };
    }
    doc.parts = [];
    doc.motions[0] = {
      id: "head_osc",
      target: { mechanism_id: "cam_head", member: "follower" },
      kind: "oscillate",
      params: { amplitude_deg: 6, period_deg: 720 },
    };
    const r = analyzeProject(doc);
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain("cam_follower_not_closing");
    expect(codes).not.toContain("gravity_return_impossible");
    expect(r.derived?.gravity.find((x) => x.mechanism_id === "cam_head")).toBeUndefined();
  });
});

describe("parti non vincolate (unconstrained_part)", () => {
  it("avviso su joint_type running_fit/sliding_fit o meccanismo disattivato", () => {
    const doc = example();
    if (doc.parts[0]) doc.parts[0].joint_type = "sliding_fit";
    doc.parts.push({
      id: "part_tail",
      placement: "external",
      attach: { mechanism_id: "tail_wave", member: "segment_0" }, // tail_wave è enabled: false
      joint_type: "fixed",
      proxy: { shape: "box", size: [10, 10, 10], anchor: "center", offset: [0, 0, 0] },
      imported_mesh: null,
      fabrication: { process: "fdm", exports: ["stl"] },
      blender: { split: false, locked_manual_edits: false, role: "mechanical" },
    });
    const r = analyzeProject(doc);
    expect(r.valid).toBe(true); // sono warning, non error
    const unc = r.issues.filter((i) => i.code === "unconstrained_part");
    expect(unc).toHaveLength(2);
    expect(unc.every((i) => i.severity === "warning")).toBe(true);
  });
});
