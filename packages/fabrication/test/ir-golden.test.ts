/**
 * Golden dell'IR di fabbricazione per i test di contratto del backend (`backend/tests/golden/`).
 *
 * I file sono generati qui dal core + `@da/fabrication` e letti da `pytest`
 * (`test_ir_contract.py`, `test_cad_step.py`): il backend costruisce i solidi conici dal
 * contorno dei denti calcolato dal core (D008) e i modelli Pydantic (`extra="forbid"`)
 * devono accettare l'IR di tutti i fixture. Dopo una modifica voluta all'IR rigenerarli con
 * `pnpm --filter @da/fabrication exec vitest run test/ir-golden.test.ts -u`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, bevelPairGeometry } from "@da/core";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import { type BevelGearParamsIR, bevelGearParamsIR, buildFabricationIR } from "../src/index";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const GOLDEN_DIR = resolve(import.meta.dirname, "../../../backend/tests/golden");

/** JSON compatto con una parte per riga: diff leggibili senza gonfiare i file. */
function irToJson(ir: ReturnType<typeof buildFabricationIR>): string {
  const { parts, ...head } = ir;
  const headJson = JSON.stringify(head);
  const body = parts.map((p) => `  ${JSON.stringify(p)}`).join(",\n");
  return `${headJson.slice(0, -1)},"parts":[\n${body}\n]}\n`;
}

describe("golden IR per il backend (contratto TS ↔ Pydantic)", () => {
  const fixtures = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".automa.json"));

  it.each(fixtures)("%s", async (name) => {
    const doc = JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as Automa;
    const ir = buildFabricationIR(analyzeProject(doc));
    expect(ir.warnings).toEqual([]);
    await expect(irToJson(ir)).toMatchFileSnapshot(
      resolve(GOLDEN_DIR, "ir", name.replace(".automa.json", ".ir.json")),
    );
  });

  it("parametri conici per i test geometrici del backend (δ da 14° a 76°, gioco variabile)", async () => {
    const cases: Record<string, BevelGearParamsIR> = {};
    const add = (z: number, zMate: number, backlash: number) => {
      const geom = bevelPairGeometry({
        module: 1.5,
        pressureAngleDeg: 20,
        faceWidth: 5,
        teeth: [z, zMate],
      });
      cases[`z${z}_${zMate}_b${backlash}`] = bevelGearParamsIR(geom, 0, {
        pressureAngleDeg: 20,
        backlash,
        boreDiameter: 5.8,
        dFlatDepth: null,
      });
    };
    for (const [z, zMate] of [
      [10, 40],
      [16, 24],
      [20, 20],
      [24, 16],
      [40, 10],
    ] as const) {
      add(z, zMate, 0.1);
    }
    add(16, 24, 0);
    add(16, 24, 0.15);
    add(16, 24, 0.25);
    const json = `{\n${Object.entries(cases)
      .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(",\n")}\n}\n`;
    await expect(json).toMatchFileSnapshot(resolve(GOLDEN_DIR, "bevel_params.json"));
  });
});
