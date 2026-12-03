#!/usr/bin/env node
/**
 * `pnpm validate <file...> [--json]`: valida uno o più `automa.json`
 * (schema, regole strutturali, regole cinematiche del core) e mostra i valori derivati.
 * Exit code 0 se tutti validi (gli avvisi non contano), 1 se almeno uno ha errori, 2 per errori d'uso.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, CHECKED_RULES, PENDING_RULES } from "./analyze";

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
  const report = analyzeProject(input);
  if (!report.valid) failed = true;
  if (asJson) {
    const { data: _data, graph: _graph, transmissions: _transmissions, ...rest } = report;
    reports.push({ file, ...rest });
    continue;
  }
  console.log(`${report.valid ? "✔" : "✖"} ${file} (schema ${report.schemaVersion ?? "?"})`);
  if (report.migratedFrom) console.log(`  migrato da ${report.migratedFrom}`);
  for (const issue of report.issues) {
    const mark = issue.severity === "error" ? "errore" : "avviso";
    const at = issue.theta_deg === undefined ? "" : ` (θ = ${round(issue.theta_deg)}°)`;
    console.log(`  ${mark} [${issue.code}] ${issue.path || "(radice)"}${at}: ${issue.message}`);
  }
  const d = report.derived;
  if (d) {
    const period = d.machine_period_deg === null ? "non calcolabile" : `${d.machine_period_deg}°`;
    console.log(`  periodo macchina: ${period} (albero principale ${d.master_shaft_id})`);
    for (const s of d.shafts) {
      const via = s.via ? ` via ${s.via}` : " (drive)";
      console.log(`    ${s.id}: rapporto ${s.ratio}, ${s.direction}, ${round(s.rpm)} rpm${via}`);
    }
    for (const t of d.transmissions) {
      const detail =
        t.kind === "spur_pair"
          ? `interasse ${round(t.center_distance)} mm, αw ${round(t.working_pressure_angle_deg)}°, gioco ${t.backlash_circular} mm`
          : `generatrice ${round(t.cone_distance)} mm, coni ${t.pitch_angle_deg.map(round).join("°/")}°`;
      console.log(
        `    ${t.id}: ${t.kind} ${t.ratio}, ${detail}, ricoprimento ${round(t.contact_ratio)}`,
      );
    }
  }
}

if (asJson) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  console.log(
    `\nVerificato: ${CHECKED_RULES.length} gruppi di regole (schema, strutturali, grafo, trasmissioni).`,
  );
  console.log("Non ancora verificato:");
  for (const r of PENDING_RULES) console.log(`  - ${r}`);
}
process.exit(failed ? 1 : 0);

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
