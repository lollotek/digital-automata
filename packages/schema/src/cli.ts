#!/usr/bin/env node
/**
 * `pnpm validate <file...> [--json]`: valida uno o più `automa.json`.
 * Exit code 0 se tutti validi, 1 se almeno uno ha problemi, 2 per errori d'uso.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHECKED_RULES, PENDING_RULES, validateAutoma } from "./validate";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const files = args.filter((a) => !a.startsWith("--"));
// pnpm esegue lo script dalla radice: i percorsi relativi partono dalla cartella
// da cui è stato lanciato il comando (INIT_CWD), se disponibile.
const cwd = process.env.INIT_CWD ?? process.cwd();

if (files.length === 0) {
  console.error("Uso: pnpm validate <file.automa.json> [altri file] [--json]");
  process.exit(2);
}

let failed = false;
const reports: unknown[] = [];
for (const file of files) {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(cwd, file), "utf8"));
  } catch (e) {
    failed = true;
    const message = e instanceof Error ? e.message : String(e);
    if (asJson) reports.push({ file, valid: false, error: message });
    else console.error(`✖ ${file}\n  impossibile leggere il JSON: ${message}`);
    continue;
  }
  const report = validateAutoma(input);
  if (!report.valid) failed = true;
  if (asJson) {
    const { data: _data, ...rest } = report;
    reports.push({ file, ...rest });
    continue;
  }
  console.log(`${report.valid ? "✔" : "✖"} ${file} (schema ${report.schemaVersion ?? "?"})`);
  if (report.migratedFrom) console.log(`  migrato da ${report.migratedFrom}`);
  for (const issue of report.issues) {
    console.log(`  [${issue.code}] ${issue.path || "(radice)"}: ${issue.message}`);
  }
}

if (asJson) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  console.log(`\nVerificato: ${CHECKED_RULES.length} gruppi di regole (schema + strutturali).`);
  console.log("Non ancora verificato (arriva con packages/core):");
  for (const r of PENDING_RULES) console.log(`  - ${r}`);
}
process.exit(failed ? 1 : 0);
