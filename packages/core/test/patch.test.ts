import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  applyAutomaPatch,
  isAllowedPatchPath,
  parseAutomaPatch,
  previewAutomaPatch,
} from "../src";

const fixtureDoc = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../fixtures/pedestal_head_and_leg.automa.json", import.meta.url)),
    "utf8",
  ),
);
const fixturePatch = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../fixtures/pedestal_head_and_leg_patch.json", import.meta.url)),
    "utf8",
  ),
);

describe("patch engine (RFC 6902, D009/D018)", () => {
  it("accetta i percorsi strutturali in allowlist e rifiuta percorsi vietati", () => {
    expect(isAllowedPatchPath("/mount/exit_ports/0/position", "replace")).toBe(true);
    expect(isAllowedPatchPath("/mount/safe_zone/max", "replace")).toBe(true);
    expect(isAllowedPatchPath("/shafts/1/axis", "replace")).toBe(true);
    expect(isAllowedPatchPath("/mechanisms/1/ground_pivot", "replace")).toBe(true);
    expect(isAllowedPatchPath("/parts/0/proxy/offset", "replace")).toBe(true);
    expect(isAllowedPatchPath("/parts/-", "add")).toBe(true);

    // Percorsi vietati da D009
    expect(isAllowedPatchPath("/schema_version", "replace")).toBe(false);
    expect(isAllowedPatchPath("/drives/0", "remove")).toBe(false);
    expect(isAllowedPatchPath("/tolerances/global/running_clearance_radial", "replace")).toBe(
      false,
    );
    expect(isAllowedPatchPath("/parts/0", "remove")).toBe(false);
  });

  it("parsa sia l'envelope patch_version: 1 sia un array RFC 6902 grezzo", () => {
    const parsedEnv = parseAutomaPatch(fixturePatch);
    expect(parsedEnv.ok).toBe(true);
    if (parsedEnv.ok) {
      expect(parsedEnv.patch.operations).toHaveLength(4);
      expect(parsedEnv.patch.project_name).toBe("pedestal_head_and_leg");
    }

    const parsedRaw = parseAutomaPatch([
      { op: "replace", path: "/mount/exit_ports/0/radius", value: 6 },
    ]);
    expect(parsedRaw.ok).toBe(true);
    if (parsedRaw.ok) {
      expect(parsedRaw.patch.operations[0]?.category).toBe("exit_port");
    }

    expect(parseAutomaPatch({ patch_version: 99, operations: [] }).ok).toBe(false);
  });

  it("applica il fixture pedestal_head_and_leg_patch in modo immutabile e valido", () => {
    const base = analyzeProject(fixtureDoc);
    expect(base.data).not.toBeNull();
    const parsed = parseAutomaPatch(fixturePatch);
    expect(parsed.ok).toBe(true);
    if (!base.data || !parsed.ok) return;

    const preview = previewAutomaPatch(base.data, parsed.patch, undefined, base);
    expect(preview.validSchema).toBe(true);
    expect(preview.appliedCount).toBe(4);
    expect(preview.rejectedCount).toBe(0);
    expect(preview.patchedDoc?.mount.exit_ports[0]).toMatchObject({ radius: 5 });
    expect(preview.patchedDoc?.parts).toHaveLength(base.data.parts.length + 1);
    expect(preview.patchedDoc?.parts.at(-1)?.id).toBe("part_crest");
    // Input originale intatto
    expect(base.data.parts).toHaveLength(3);
  });

  it("supporta la selezione parziale delle operazioni", () => {
    const base = analyzeProject(fixtureDoc);
    const parsed = parseAutomaPatch(fixturePatch);
    if (!base.data || !parsed.ok) throw new Error("setup failed");

    const selected = new Set(["op_exit_port_head_radius", "op_head_offset"]);
    const res = applyAutomaPatch(base.data, parsed.patch, selected);
    expect(res.appliedCount).toBe(2);
    expect(res.ops.filter((o) => o.applied).map((o) => o.op.id)).toEqual([
      "op_exit_port_head_radius",
      "op_head_offset",
    ]);
  });

  it("rifiuta operazioni fuori allowlist e rileva nuove collisioni se un exit_port si sposta fuori albero", () => {
    const base = analyzeProject(fixtureDoc);
    if (!base.data) throw new Error("setup failed");

    const parsed = parseAutomaPatch([
      { op: "replace", path: "/schema_version", value: "9.9.9" },
      // Sposta port_shaft_right lontano da shaft_main → l'albero urta la parete del piedistallo!
      { op: "replace", path: "/mount/exit_ports/1/position", value: [90, 35, 50] },
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const preview = previewAutomaPatch(base.data, parsed.patch, undefined, base);
    expect(preview.rejectedCount).toBe(1);
    expect(preview.appliedCount).toBe(1);
    expect(preview.validSchema).toBe(true);
    expect(preview.addedCollisions.length).toBeGreaterThan(0);
  });

  it("segnala conflitto e deseleziona di default quando currentValue differisce da old_value", () => {
    const modifiedDoc = structuredClone(fixtureDoc);
    // Simula una modifica/riordino avvenuto nella PWA dopo l'export verso Blender
    modifiedDoc.mount.exit_ports[0].radius = 7;

    const base = analyzeProject(modifiedDoc);
    const parsed = parseAutomaPatch(fixturePatch);
    if (!base.data || !parsed.ok) throw new Error("setup failed");

    const preview = previewAutomaPatch(base.data, parsed.patch, undefined, base);
    expect(preview.conflictCount).toBe(1);
    expect(preview.appliedCount).toBe(3); // l'op in conflitto resta deselezionata di default!

    const conflictOp = preview.ops.find((o) => o.op.id === "op_exit_port_head_radius");
    expect(conflictOp?.hasConflict).toBe(true);
    expect(conflictOp?.selected).toBe(false);
    expect(conflictOp?.applied).toBe(false);
    expect(conflictOp?.conflictMessage).toContain("Conflitto");
    // Il raggio modificato nella PWA NON è stato sovrascritto
    expect(preview.patchedDoc?.mount.exit_ports[0]).toMatchObject({ radius: 7 });

    // Forzando esplicitamente l'ID in selectedOpIds, l'utente può comunque applicarla
    const forced = previewAutomaPatch(
      base.data,
      parsed.patch,
      new Set(["op_exit_port_head_radius"]),
      base,
    );
    expect(forced.appliedCount).toBe(1);
    expect(forced.patchedDoc?.mount.exit_ports[0]).toMatchObject({ radius: 5 });
  });

  it("normalizza gli assi nel confronto old_value per evitare falsi conflitti su vettori non unitari", () => {
    const nonUnitDoc = structuredClone(fixtureDoc);
    nonUnitDoc.mount.exit_ports[0].axis = [0, 0, 2]; // equivalente a [0, 0, 1]
    const base = analyzeProject(nonUnitDoc);
    if (!base.data) throw new Error("setup failed");

    const parsed = parseAutomaPatch({
      patch_version: 1,
      project_name: "pedestal_head_and_leg",
      operations: [
        {
          id: "op_axis",
          op: "replace",
          path: "/mount/exit_ports/0/axis",
          value: [0.1, 0, 0.995],
          old_value: [0, 0, 1],
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const preview = previewAutomaPatch(base.data, parsed.patch, undefined, base);
    expect(preview.conflictCount).toBe(0);
    expect(preview.appliedCount).toBe(1);
  });
});
