#!/usr/bin/env node
/**
 * `pnpm synthesize <file.automa.json> [--motion <id>] [--json]`:
 * propone i meccanismi/trasmissioni candidati per i `motions` del progetto
 * (docs/spec.md §3.2, docs/roadmap.md M6).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateAutoma } from "@da/schema";
import { synthesizeFromProjectMotion } from "./synthesis/index";

const args = process.argv.slice(2);
let asJson = false;
let motionFilter: string | null = null;
const files: string[] = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i] as string;
  if (a === "--json") {
    asJson = true;
  } else if (a === "--motion") {
    const next = args[i + 1];
    if (!next || next.startsWith("--")) {
      console.error("Uso: pnpm synthesize <file.automa.json> [--motion <id>] [--json]");
      process.exit(2);
    }
    motionFilter = next;
    i++;
  } else if (a.startsWith("--motion=")) {
    motionFilter = a.slice("--motion=".length) || null;
  } else if (a.startsWith("--")) {
    console.error(`Opzione sconosciuta: ${a}`);
    console.error("Uso: pnpm synthesize <file.automa.json> [--motion <id>] [--json]");
    process.exit(2);
  } else {
    files.push(a);
  }
}

if (files.length === 0) {
  console.error("Uso: pnpm synthesize <file.automa.json> [--motion <id>] [--json]");
  process.exit(2);
}

const cwd = process.env.INIT_CWD ?? process.cwd();
const jsonOut: unknown[] = [];
let failed = false;

for (const file of files) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolve(cwd, file), "utf8"));
  } catch (e) {
    failed = true;
    console.error(
      `✖ ${file}: impossibile leggere il JSON (${e instanceof Error ? e.message : String(e)})`,
    );
    continue;
  }
  const validated = validateAutoma(raw);
  if (!validated.data) {
    failed = true;
    console.error(`✖ ${file}: progetto non valido secondo lo schema.`);
    continue;
  }
  const doc = validated.data;
  const targets = motionFilter ? doc.motions.filter((m) => m.id === motionFilter) : doc.motions;

  if (targets.length === 0) {
    if (!asJson)
      console.log(
        `${file}: nessun moto trovato${motionFilter ? ` con id "${motionFilter}"` : ""}.`,
      );
    continue;
  }

  const fileResults = targets.map((mo) => ({
    motion_id: mo.id,
    kind: mo.kind,
    result: synthesizeFromProjectMotion(doc, mo.id),
  }));

  if (asJson) {
    jsonOut.push({
      file,
      motions: fileResults.map((r) => ({
        motion_id: r.motion_id,
        kind: r.kind,
        notes: r.result.notes,
        candidates: r.result.candidates.map(({ preview: _preview, ...rest }) => rest),
      })),
    });
    continue;
  }

  console.log(`=== ${file} ===`);
  for (const { motion_id, kind, result } of fileResults) {
    console.log(`\nMoto "${motion_id}" (${kind}):`);
    for (const note of result.notes) console.log(`  nota: ${note}`);
    if (result.candidates.length === 0) {
      console.log("  (nessun candidato trovato)");
      continue;
    }
    for (const c of result.candidates) {
      const mark = c.valid ? "✔" : "✖";
      const unit = c.metrics.unit === "deg" ? "°" : " mm";
      console.log(
        `  ${mark} [${c.kind}] ${c.label} — scarto max ${c.metrics.maxDeviation}${unit} (RMS ${c.metrics.rmsDeviation}${unit})`,
      );
      console.log(`      ${c.summary}`);
      for (const d of c.diagnostics) {
        console.log(`      [${d.severity}] ${d.message}`);
      }
    }
  }
}

if (asJson) console.log(JSON.stringify(jsonOut, null, 2));
process.exit(failed ? 1 : 0);
