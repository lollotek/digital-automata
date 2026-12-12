import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Migration, migrate, SCHEMA_VERSION, validateAutoma } from "../src";

const fixture080 = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../fixtures/pedestal_head_and_leg.automa.json", import.meta.url)),
    "utf8",
  ),
);

const chain: Migration[] = [
  { from: "0.1.0", to: "0.2.0", up: (d) => ({ ...d, renamed: d.old_name, old_name: undefined }) },
  { from: "0.2.0", to: "0.3.0", up: (d) => ({ ...d, added: true }) },
];

describe("migrate", () => {
  it("lascia invariato un documento già alla versione corrente", () => {
    const res = migrate({ schema_version: SCHEMA_VERSION, a: 1 });
    expect(res).toEqual({
      ok: true,
      doc: { schema_version: SCHEMA_VERSION, a: 1 },
      version: SCHEMA_VERSION,
      from: null,
    });
  });

  it("applica le migrazioni in catena", () => {
    const res = migrate({ schema_version: "0.1.0", old_name: "x" }, chain, "0.3.0");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.version).toBe("0.3.0");
    expect(res.from).toBe("0.1.0");
    expect(res.doc).toMatchObject({ schema_version: "0.3.0", renamed: "x", added: true });
  });

  it("non modifica il documento originale", () => {
    const input = { schema_version: "0.1.0", old_name: "x" };
    migrate(input, chain, "0.3.0");
    expect(input).toEqual({ schema_version: "0.1.0", old_name: "x" });
  });

  it("rifiuta versioni senza migrazione", () => {
    const res = migrate({ schema_version: "0.4.0" });
    expect(res.ok).toBe(false);
  });

  it("rileva i cicli", () => {
    const loop: Migration[] = [
      { from: "1", to: "2", up: (d) => d },
      { from: "2", to: "1", up: (d) => d },
    ];
    expect(migrate({ schema_version: "1" }, loop, "3")).toMatchObject({ ok: false });
  });

  it.each([null, [], "x", 3, {}])("rifiuta input non validi: %j", (input) => {
    expect(migrate(input).ok).toBe(false);
  });
});

describe("migrazione 0.5.0 → 0.6.0 → 0.7.0 → 0.8.0", () => {
  it("migra un progetto v0.5.0 (fixture di riferimento) fino a 0.8.0 e lo valida", () => {
    const v05 = structuredClone(fixture080);
    v05.schema_version = "0.5.0";
    for (const p of v05.parts) delete p.blender.role;
    // Campi estranei tollerati in v0.5.0 su cedente traslante: la migrazione li rimuove.
    v05.mechanisms[0].follower.pivot = [10, 0];
    v05.mechanisms[0].follower.arm_length = 25;

    const report = validateAutoma(v05);
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.migratedFrom).toBe("0.5.0");
    expect(report.schemaVersion).toBe("0.8.0");
    expect(v05.schema_version).toBe("0.5.0"); // input originale intatto
  });

  it("migra un progetto v0.7.0 a v0.8.0 senza alterare i dati", () => {
    const v07 = structuredClone(fixture080);
    v07.schema_version = "0.7.0";
    const report = validateAutoma(v07);
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.migratedFrom).toBe("0.7.0");
    expect(report.schemaVersion).toBe("0.8.0");
    expect({ ...report.data, schema_version: "0.7.0" }).toEqual(v07);
  });

  it("imposta assembly_branch su cedenti oscillanti v0.5.0 e pulisce campi estranei", () => {
    const v05 = structuredClone(fixture080);
    v05.schema_version = "0.5.0";
    for (const p of v05.parts) delete p.blender.role;
    v05.mechanisms[0].follower = {
      motion: "oscillating",
      contact: "knife",
      roller_radius: 3.0,
      direction: [0, 1],
      offset: 1.5,
      pivot: [25, 0],
      arm_length: 28,
      return: "gravity",
    };

    const report = validateAutoma(v05);
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    const cam = report.data?.mechanisms[0];
    expect(cam?.kind).toBe("radial_cam");
    if (cam?.kind === "radial_cam") {
      expect(cam.follower).toEqual({
        motion: "oscillating",
        contact: "knife",
        pivot: [25, 0],
        arm_length: 28,
        assembly_branch: "open",
        return: "gravity",
      });
    }
  });
});

describe("migrazione 0.6.0 → 0.7.0 (→ 0.8.0)", () => {
  it("popola parts[].blender.role in base all'euristica M8 senza modificare l'input", () => {
    const v06 = structuredClone(fixture080);
    v06.schema_version = "0.6.0";
    for (const p of v06.parts) delete p.blender.role;
    // Aggiungiamo un caso meccanico puro per verificare entrambi i rami
    const mechPart = structuredClone(v06.parts[0]);
    mechPart.id = "part_mech_probe";
    mechPart.placement = "internal";
    mechPart.blender = { split: false, locked_manual_edits: false };
    mechPart.fabrication = { process: "fdm", exports: ["stl"] };
    v06.parts.push(mechPart);

    const report = validateAutoma(v06);
    expect(report.valid).toBe(true);
    expect(report.migratedFrom).toBe("0.6.0");
    expect(report.schemaVersion).toBe("0.8.0");
    expect(v06.schema_version).toBe("0.6.0");
    const migratedHead = report.data?.parts.find((p) => p.id === "part_head");
    const migratedProbe = report.data?.parts.find((p) => p.id === "part_mech_probe");
    expect(migratedHead?.blender.role).toBe("shell");
    expect(migratedProbe?.blender.role).toBe("mechanical");
  });
});
