/**
 * CLI headless per generare il payload (`ir` + `manifest` + `automa`) o scaricare
 * il pacchetto `.zip` Blender dal backend locale (`POST /api/export/blender-bundle`).
 *
 * Uso:
 *   pnpm export-blender fixtures/pedestal_head_and_leg.automa.json --payload out.json
 *   pnpm export-blender fixtures/pedestal_head_and_leg.automa.json -o out_blender.zip [--backend http://127.0.0.1:8765]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject } from "@da/core";
import { buildBlenderManifest, buildFabricationIR } from "../src/index";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let inputPath: string | null = null;
  let outZip: string | null = null;
  let outPayload: string | null = null;
  let backendUrl = process.env.API_PORT
    ? `http://127.0.0.1:${process.env.API_PORT}`
    : "http://127.0.0.1:8765";

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-o" || a === "--out") {
      outZip = args[++i] ?? null;
    } else if (a === "--payload") {
      outPayload = args[++i] ?? null;
    } else if (a === "--backend") {
      backendUrl = args[++i] ?? backendUrl;
    } else if (a && !a.startsWith("-")) {
      inputPath = a;
    }
  }

  if (!inputPath) {
    console.error(
      "Uso: pnpm export-blender <file.automa.json> [-o out_blender.zip] [--payload out.json] [--backend url]",
    );
    process.exit(2);
  }

  const raw = JSON.parse(readFileSync(resolve(inputPath), "utf8")) as unknown;
  const report = analyzeProject(raw);
  if (!report.data || !report.graph) {
    console.error("Progetto non valido:", report.issues);
    process.exit(1);
  }

  const ir = buildFabricationIR(report);
  const manifest = buildBlenderManifest(report, ir);
  const payload = { ir, manifest, automa: report.data };

  if (outPayload) {
    writeFileSync(resolve(outPayload), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.log(
      `Payload scritto in ${outPayload} (${manifest.objects.length} oggetti, ${manifest.controls.length} controlli)`,
    );
  }

  if (outZip) {
    const url = `${backendUrl.replace(/\/+$/, "")}/api/export/blender-bundle`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`Errore backend (${res.status}):`, await res.text());
      process.exit(1);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    writeFileSync(resolve(outZip), bytes);
    console.log(`Pacchetto Blender scritto in ${outZip} (${bytes.byteLength} byte)`);
  }

  if (!outPayload && !outZip) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  }
}

void main();
