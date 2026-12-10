/**
 * Spike comparativo M5b (D014): Forma / Sculta WASM (`sculta-3d`) vs `manifold-3d`
 * sullo stesso `FabricationIR` (coppia di ingranaggi, camma, camma positiva a canale,
 * provino con testo in rilievo, guscio con `bevel` + `shell`).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync, inflateRawSync } from "node:zlib";
import { analyzeProject } from "@da/core";
import type { Automa } from "@da/schema";
import { describe, expect, it } from "vitest";
import {
  exportPartWithForma,
  exportPipeWithForma,
  measureProfileDeviationMm,
  shelledEnclosurePipe,
} from "../src/forma";
import { buildFabricationIR } from "../src/ir";
import { exportPartToStl, initManifold } from "../src/stl";
import type { FabricationPartIR } from "../src/types";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const NODE_MODULES_DIR = resolve(import.meta.dirname, "../node_modules");

interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

/** Parsing minimale dello ZIP (Central Directory / Local File Header) per validare file .3mf. */
function unzipEntries(bytes: Uint8Array): ZipEntry[] {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: ZipEntry[] = [];
  // Trova End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Archivio ZIP/3MF non valido: EOCD mancante");
  const cdCount = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  for (let n = 0; n < cdCount; n++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error("Central directory ZIP corrotta");
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? comp : method === 8 ? inflateRawSync(comp) : Buffer.alloc(0);
    entries.push({ name, data });
  }
  return entries;
}

function inspect3mf(bytes: Uint8Array) {
  const entries = unzipEntries(bytes);
  const byName = new Map(entries.map((e) => [e.name, e.data.toString("utf8")]));
  const contentTypes = byName.get("[Content_Types].xml") ?? "";
  const rels = byName.get("_rels/.rels") ?? "";
  const modelEntry = [...byName.entries()].find(([k]) => k.toLowerCase().endsWith(".model"));
  const modelXml = modelEntry?.[1] ?? "";
  const unitMatch = modelXml.match(/\bunit="([^"]+)"/);
  const vertexMatches = modelXml.match(/<vertex\b/g) ?? [];
  const triMatches = modelXml.match(/<triangle\b/g) ?? [];

  return {
    entryNames: entries.map((e) => e.name),
    hasContentTypes: contentTypes.includes("3dmodel"),
    hasRels: rels.includes("3dmodel"),
    hasModel: modelXml.includes("<mesh>") && modelXml.includes("<vertices>"),
    unit: unitMatch?.[1] ?? "unknown",
    vertexCount: vertexMatches.length,
    triangleCount: triMatches.length,
  };
}

interface BenchmarkRow {
  readonly label: string;
  readonly manifoldWatertight: boolean;
  readonly formaWatertight: boolean;
  readonly manifoldMs: number;
  readonly formaEvalMs: number;
  readonly forma3mfMs: number;
  readonly manifoldVolMm3: number;
  readonly formaVolMm3: number;
  readonly volDiffPct: number;
  readonly manifoldDevMm: number;
  readonly formaDevMm: number;
  readonly manifoldTris: number;
  readonly formaTris: number;
  readonly threemfBytes: number;
  readonly threemfUnit: string;
}

describe("Spike M5b (D014): Forma / Sculta WASM vs manifold-3d sullo stesso IR", () => {
  it("confronta coppia ingranaggi, camma, camma positiva, provino embossed e guscio shell/bevel", async () => {
    // Riscaldamento WASM per misurare tempi steady-state reali
    await initManifold();
    const pedestalDoc = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "pedestal_head_and_leg.automa.json"), "utf8"),
    ) as Automa;
    const pedestalReport = analyzeProject(pedestalDoc);
    expect(pedestalReport.valid).toBe(true);
    const pedestalIR = buildFabricationIR(pedestalReport);

    // Variante con camma positiva a canale (return: "positive", cedente a rullo)
    const posDoc = structuredClone(pedestalDoc);
    const camMech = posDoc.mechanisms.find((m) => m.kind === "radial_cam");
    if (camMech && camMech.kind === "radial_cam") {
      camMech.follower.return = "positive";
    }
    const posIR = buildFabricationIR(analyzeProject(posDoc));

    const gears = pedestalIR.parts.filter((p) => p.category === "gear");
    const camStd = pedestalIR.parts.find((p) => p.category === "cam");
    const camPos = posIR.parts.find((p) => p.category === "cam_positive");
    const couponEmboss = pedestalIR.parts.find(
      (p) =>
        p.category === "calibration_test" && p.operations.some((o) => o.kind === "marker_emboss"),
    );

    const [gear1, gear2] = gears;
    if (!gear1 || !gear2 || !camStd || !camPos || !couponEmboss) {
      throw new Error("Parti di benchmark mancanti nell'IR");
    }

    const cases: { label: string; part: FabricationPartIR; checkStrictVolume: boolean }[] = [
      { label: `gear_1 (${gear1.id})`, part: gear1, checkStrictVolume: true },
      { label: `gear_2 (${gear2.id})`, part: gear2, checkStrictVolume: true },
      { label: `cam_std (${camStd.id})`, part: camStd, checkStrictVolume: true },
      { label: `cam_positive (${camPos.id})`, part: camPos, checkStrictVolume: true },
      {
        label: `coupon_emboss (${couponEmboss.id})`,
        part: couponEmboss,
        checkStrictVolume: false,
      },
    ];

    const rows: BenchmarkRow[] = [];

    for (const c of cases) {
      const tm0 = performance.now();
      const mRes = await exportPartToStl(c.part);
      const manifoldMs = performance.now() - tm0;

      const fRes = await exportPartWithForma(c.part, { formats: ["stl", "3mf"] });
      expect(fRes.ok, `Forma fallito su ${c.label}: ${fRes.error ?? ""}`).toBe(true);
      expect(fRes.watertight, `Forma non watertight su ${c.label}`).toBe(true);
      expect(fRes.nonManifoldEdges).toBe(0);
      expect(fRes.boundaryEdges).toBe(0);
      if (!fRes.stl || !fRes.threemf) {
        throw new Error(`Export STL/3MF mancante per ${c.label}`);
      }

      const mDev = measureProfileDeviationMm(mRes.stl, c.part);
      const fDev = measureProfileDeviationMm(fRes.stl, c.part);
      const volDiffPct =
        mRes.volumeMm3 > 0 ? (Math.abs(fRes.volumeMm3 - mRes.volumeMm3) / mRes.volumeMm3) * 100 : 0;

      const mfInfo = inspect3mf(fRes.threemf);
      expect(mfInfo.hasContentTypes).toBe(true);
      expect(mfInfo.hasRels).toBe(true);
      expect(mfInfo.hasModel).toBe(true);
      expect(mfInfo.unit).toBe("millimeter");
      expect(mfInfo.triangleCount).toBeGreaterThan(0);

      // Profilo fedele all'IR in entrambe le direzioni (< 0.01 mm sul contorno di base)
      expect(mDev.irToMeshMaxMm).toBeLessThan(0.01);
      expect(mDev.meshBoundaryToIrMaxMm).toBeLessThan(0.01);
      expect(fDev.irToMeshMaxMm).toBeLessThan(0.01);
      expect(fDev.meshBoundaryToIrMaxMm).toBeLessThan(0.01);

      // Volume coerente (< 0.5% per le parti puramente da profilo IR; per il provino il font text3d differisce dal 7-segmenti)
      if (c.checkStrictVolume) {
        expect(volDiffPct).toBeLessThan(0.5);
      }

      rows.push({
        label: c.label,
        manifoldWatertight: mRes.watertight,
        formaWatertight: fRes.watertight,
        manifoldMs: Number(manifoldMs.toFixed(1)),
        formaEvalMs: Number(fRes.evalMs.toFixed(1)),
        forma3mfMs: Number((fRes.export3mfMs ?? 0).toFixed(1)),
        manifoldVolMm3: Number(mRes.volumeMm3.toFixed(1)),
        formaVolMm3: Number(fRes.volumeMm3.toFixed(1)),
        volDiffPct: Number(volDiffPct.toFixed(3)),
        manifoldDevMm: Number(Math.max(mDev.irToMeshMaxMm, mDev.meshBoundaryToIrMaxMm).toFixed(4)),
        formaDevMm: Number(Math.max(fDev.irToMeshMaxMm, fDev.meshBoundaryToIrMaxMm).toFixed(4)),
        manifoldTris: mRes.triangles,
        formaTris: fRes.triangles,
        threemfBytes: fRes.threemf.byteLength,
        threemfUnit: mfInfo.unit,
      });
    }

    // 4° caso D014: guscio con bevel + shell (non nativo in manifold-3d) + anteprima PNG/SVG
    const shellScript = shelledEnclosurePipe([120, 80, 50], 2.5, 4);
    const shellRes = await exportPipeWithForma(shellScript, "part", {
      formats: ["stl", "3mf", "png", "svg"],
      pngSize: 384,
    });
    expect(shellRes.ok).toBe(true);
    expect(shellRes.watertight).toBe(true);
    expect(shellRes.nonManifoldEdges).toBe(0);
    expect(shellRes.sizeMm[0]).toBeCloseTo(120, 2);
    expect(shellRes.sizeMm[1]).toBeCloseTo(80, 2);
    expect(shellRes.sizeMm[2]).toBeCloseTo(50, 2);
    if (!shellRes.threemf || !shellRes.png || !shellRes.svg) {
      throw new Error("Export 3MF/PNG/SVG mancante per il guscio bevel+shell");
    }
    expect(shellRes.png[0] === 0x89 && shellRes.png[1] === 0x50).toBe(true);
    expect(shellRes.svg.includes("<svg")).toBe(true);

    const shell3mf = inspect3mf(shellRes.threemf);
    expect(shell3mf.hasModel).toBe(true);
    expect(shell3mf.unit).toBe("millimeter");

    // Confronto peso WASM (raw e gzip)
    const manifoldWasm = readFileSync(resolve(NODE_MODULES_DIR, "manifold-3d/manifold.wasm"));
    const scultaWasm = readFileSync(resolve(NODE_MODULES_DIR, "sculta-3d/wasm/sculta.wasm"));
    const bundleMetrics = {
      manifoldRawKB: Number((manifoldWasm.byteLength / 1024).toFixed(1)),
      manifoldGzipKB: Number((gzipSync(manifoldWasm).byteLength / 1024).toFixed(1)),
      scultaRawKB: Number((scultaWasm.byteLength / 1024).toFixed(1)),
      scultaGzipKB: Number((gzipSync(scultaWasm).byteLength / 1024).toFixed(1)),
    };

    // Output tabellare solo su richiesta (`FORMA_BENCH_LOG=1`) per non sporcare `pnpm check`
    if (process.env.FORMA_BENCH_LOG === "1") {
      console.info("\n=== SPIKE M5b (D014): manifold-3d vs Forma/Sculta (sculta-3d 0.4.6) ===");
      console.table(rows);
      console.info("Guscio bevel+shell:", {
        watertight: shellRes.watertight,
        evalMs: Number(shellRes.evalMs.toFixed(1)),
        tris: shellRes.triangles,
        volMm3: Number(shellRes.volumeMm3.toFixed(1)),
        threemfBytes: shellRes.threemf.byteLength,
        threemfUnit: shell3mf.unit,
        pngBytes: shellRes.png.byteLength,
        svgChars: shellRes.svg.length,
      });
      console.info("Peso WASM:", bundleMetrics);
    }

    expect(bundleMetrics.manifoldRawKB).toBeGreaterThan(0);
    expect(bundleMetrics.scultaRawKB).toBeGreaterThan(0);
  }, 60_000);

  it("esegue in parità geometrica anche albero (d_flat + groove) e provino a tacche (marker_notch)", async () => {
    const pedestalDoc = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "pedestal_head_and_leg.automa.json"), "utf8"),
    ) as Automa;

    // 1) Albero stampato con piatto d_flat parziale e gola circlip
    const shaftDoc = structuredClone(pedestalDoc);
    const s0 = shaftDoc.shafts[0];
    if (s0) {
      s0.material = "printed";
      const zMid = (s0.span[0] + s0.span[1]) / 2;
      shaftDoc.fasteners.printable_retainers.push(
        {
          id: "ret_d_test",
          kind: "d_shaft",
          target_shaft_id: s0.id,
          flat_depth: 1.0,
          span: [s0.span[0] + 10, zMid],
        },
        {
          id: "ret_clip_test",
          kind: "circlip",
          target_shaft_id: s0.id,
          axial_position: zMid + 15,
          groove_width: 1.2,
          groove_depth: 0.6,
        },
      );
    }
    const shaftIR = buildFabricationIR(analyzeProject(shaftDoc));
    const shaftPart = shaftIR.parts.find((p) => p.category === "shaft");
    if (!shaftPart) throw new Error("Parte albero mancante nell'IR");
    expect(shaftPart.operations.some((o) => o.kind === "d_flat")).toBe(true);
    expect(shaftPart.operations.some((o) => o.kind === "groove")).toBe(true);

    const mShaft = await exportPartToStl(shaftPart);
    const fShaft = await exportPartWithForma(shaftPart, { formats: ["stl", "3mf"] });
    expect(fShaft.ok, fShaft.error).toBe(true);
    expect(fShaft.watertight).toBe(true);
    expect(fShaft.nonManifoldEdges).toBe(0);
    const shaftVolDiffPct =
      (Math.abs(fShaft.volumeMm3 - mShaft.volumeMm3) / mShaft.volumeMm3) * 100;
    expect(shaftVolDiffPct).toBeLessThan(0.5);

    // 2) Provino a tacche (marker_notch)
    const notchDoc = structuredClone(pedestalDoc);
    const firstTest = notchDoc.calibration_tests[0];
    if (firstTest) {
      firstTest.marker_style = "notches";
    }
    const notchIR = buildFabricationIR(analyzeProject(notchDoc));
    const notchPart = notchIR.parts.find(
      (p) =>
        p.category === "calibration_test" && p.operations.some((o) => o.kind === "marker_notch"),
    );
    if (!notchPart) throw new Error("Provino marker_notch mancante nell'IR");

    const mNotch = await exportPartToStl(notchPart);
    const fNotch = await exportPartWithForma(notchPart, { formats: ["stl", "3mf"] });
    expect(fNotch.ok, fNotch.error).toBe(true);
    expect(fNotch.watertight).toBe(true);
    expect(fNotch.nonManifoldEdges).toBe(0);
    const notchVolDiffPct =
      (Math.abs(fNotch.volumeMm3 - mNotch.volumeMm3) / mNotch.volumeMm3) * 100;
    expect(notchVolDiffPct).toBeLessThan(0.5);
  }, 60_000);
});
