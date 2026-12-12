#!/usr/bin/env node
/**
 * `pnpm validate <file...> [--json]`: valida uno o più `automa.json`
 * (schema, regole strutturali, regole cinematiche del core) e mostra i valori derivati.
 * Exit code 0 se tutti validi (gli avvisi non contano), 1 se almeno uno ha errori, 2 per errori d'uso.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject, CHECKED_RULES, PENDING_RULES } from "./analyze";
import { GRASHOF_LABELS } from "./mechanisms/analyze";
import { type AutomaReportJson, buildReportJson } from "./report";

const STATUS = {
  not_closing: "non si chiude",
  not_driven: "albero non mosso",
  disabled: "disattivato",
  pending: "verifica in M2",
} as const;

const args = process.argv.slice(2);
let asJson = false;
let reportPath: string | null = null;
const files: string[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i] as string;
  if (a === "--json") {
    asJson = true;
  } else if (a === "--report") {
    const next = args[i + 1];
    if (next && !next.startsWith("--")) {
      reportPath = next;
      i++;
    } else {
      reportPath = "automa.report.json";
    }
  } else if (a.startsWith("--report=")) {
    reportPath = a.slice("--report=".length) || "automa.report.json";
  } else if (a.startsWith("--")) {
    console.error(`Opzione sconosciuta: ${a}`);
    console.error("Uso: pnpm validate <file.automa.json> [altri file] [--json] [--report [file]]");
    process.exit(2);
  } else {
    files.push(a);
  }
}
// pnpm esegue lo script dalla radice: i percorsi relativi partono dalla cartella
// da cui è stato lanciato il comando (INIT_CWD), se disponibile.
const cwd = process.env.INIT_CWD ?? process.cwd();

if (files.length === 0) {
  console.error("Uso: pnpm validate <file.automa.json> [altri file] [--json] [--report [file]]");
  process.exit(2);
}

// `--report b.automa.json` consumerebbe un progetto come destinazione e lo sovrascriverebbe.
if (reportPath) {
  const target = resolve(cwd, reportPath);
  const clashesWithInput = files.some((f) => resolve(cwd, f) === target);
  if (clashesWithInput || reportPath.endsWith(".automa.json")) {
    console.error(
      `Destinazione del report non valida: ${reportPath} è un progetto automa.json e verrebbe sovrascritto.`,
    );
    console.error("Indica un file report, es. --report automa.report.json");
    process.exit(2);
  }
}

let failed = false;
const reports: unknown[] = [];
const exportedReports: AutomaReportJson[] = [];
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
  if (reportPath) exportedReports.push(buildReportJson(report));
  if (asJson) {
    const {
      data: _data,
      graph: _graph,
      transmissions: _transmissions,
      mechanisms: _mechanisms,
      motions: _motions,
      gravity: _gravity,
      collisions: _collisions,
      ...rest
    } = report;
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
      if (s.mode === "oscillating") {
        const arc = s.range_deg ? `${round(s.range_deg[0])}°…${round(s.range_deg[1])}°` : "n/d";
        const via = s.via ? ` via ${s.via}` : ` da ${s.source ?? "driven_by"}`;
        console.log(`    ${s.id}: oscillante (${arc})${via}`);
      } else {
        const via = s.via ? ` via ${s.via}` : " (drive)";
        console.log(`    ${s.id}: rapporto ${s.ratio}, ${s.direction}, ${round(s.rpm)} rpm${via}`);
      }
    }
    for (const t of d.transmissions) {
      if (t.kind === "rack_pinion") {
        const travel = t.total_travel === null ? "" : `, corsa ${round(t.total_travel)} mm`;
        console.log(
          `    ${t.id}: rack_pinion, passo ${round(t.pitch)} mm, linea primitiva ${round(t.pitch_line_distance)} mm, gioco ${t.backlash_circular} mm, ricoprimento ${round(t.contact_ratio)}${travel}`,
        );
        continue;
      }
      const detail =
        t.kind === "spur_pair"
          ? `interasse ${round(t.center_distance)} mm, αw ${round(t.working_pressure_angle_deg)}°, gioco ${t.backlash_circular} mm`
          : `generatrice ${round(t.cone_distance)} mm, coni ${t.pitch_angle_deg.map(round).join("°/")}°`;
      console.log(
        `    ${t.id}: ${t.kind} ${t.ratio}, ${detail}, ricoprimento ${round(t.contact_ratio)}`,
      );
    }
    for (const m of d.mechanisms) {
      const parts: string[] = [];
      if (m.four_bar) {
        parts.push(GRASHOF_LABELS[m.four_bar.class]);
        const mu = m.four_bar.transmission_angle_deg;
        if (mu) parts.push(`trasmissione ${round(mu[0])}°–${round(mu[1])}°`);
      }
      if (m.radial_cam) {
        parts.push(`pressione max ${round(m.radial_cam.max_pressure_angle_deg)}°`);
        if (m.radial_cam.min_curvature_radius !== null) {
          parts.push(`curvatura min ${round(m.radial_cam.min_curvature_radius)} mm`);
        }
      }
      for (const [name, r] of Object.entries(m.members)) {
        parts.push(`${name} ${round(r.min)}…${round(r.max)}${r.unit === "deg" ? "°" : " mm"}`);
      }
      const status = m.status === "ok" ? "" : ` [${STATUS[m.status]}]`;
      console.log(`    ${m.id}: ${m.kind}${status}${parts.length ? `, ${parts.join(", ")}` : ""}`);
    }
    for (const mo of d.motions) {
      if (mo.status !== "ok" || mo.max_deviation === null) {
        console.log(
          `    moto ${mo.id}: ${mo.status === "pending" ? "verifica in M2" : "non valutabile"}`,
        );
        continue;
      }
      const unit = mo.unit === "deg" ? "°" : " mm";
      const amp =
        mo.amplitude_desired === null
          ? ""
          : `, escursione ${round(mo.amplitude_desired)}${unit} → ${round(mo.amplitude_obtained ?? 0)}${unit}`;
      console.log(
        `    moto ${mo.id}: scostamento max ${round(mo.max_deviation)}${unit} a θ = ${round(mo.theta_deg ?? 0)}°${amp}`,
      );
    }
    for (const g of d.gravity) {
      const lim =
        g.max_rpm_crank === null
          ? "illimitato"
          : `max ${round(g.max_rpm_crank)} rpm (${round(g.max_rpm_crank_with_margin ?? 0)} rpm con margine)`;
      console.log(
        `    gravità ${g.mechanism_id}: richiesti ${round(g.required_accel_mm_s2)} mm/s² (g utile ${round(g.effective_gravity_mm_s2)} mm/s²), ${lim}`,
      );
    }
    const c = d.collisions;
    console.log(
      `    volumi/collisioni: ${c.samples_evaluated} campioni (passo ${round(c.min_step_deg)}°–${round(c.max_step_deg)}°, ${c.adaptive_refinements} raffinamenti), ${c.volume_violations} violazioni volume, ${c.part_collisions} collisioni`,
    );
  }
}

if (reportPath) {
  const payload = exportedReports.length === 1 ? exportedReports[0] : exportedReports;
  const target = resolve(cwd, reportPath);
  writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  if (!asJson) console.log(`\nReport scritto in ${reportPath}`);
}

if (asJson) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  console.log(
    `\nVerificato: ${CHECKED_RULES.length} gruppi di regole (schema, strutturali, grafo, trasmissioni, meccanismi, moti, gravità, volumi e collisioni).`,
  );
  if (PENDING_RULES.length > 0) {
    console.log("Non ancora verificato:");
    for (const r of PENDING_RULES) console.log(`  - ${r}`);
  }
}
process.exit(failed ? 1 : 0);

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
