#!/usr/bin/env node
/**
 * `pnpm apply-patch <automa.json> <patch.json> [--out out.automa.json] [--only id1,id2] [--json]`
 *
 * Valida e applica una proposta di modifica `automa.patch.json` (RFC 6902, D009/D018)
 * prodotta dall'addon Blender, mostrando il diff e l'impatto cinematico/collisioni.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeProject } from "./analyze";
import { parseAutomaPatch, previewAutomaPatch } from "./patch";

const args = process.argv.slice(2);
let asJson = false;
let outPath: string | null = null;
let onlyIds: Set<string> | undefined;
const positional: string[] = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i] as string;
  if (a === "--json") {
    asJson = true;
  } else if (a === "--out" || a === "-o") {
    outPath = args[++i] ?? null;
  } else if (a.startsWith("--out=")) {
    outPath = a.slice("--out=".length) || null;
  } else if (a === "--only") {
    const raw = args[++i] ?? "";
    onlyIds = new Set(
      raw
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean),
    );
  } else if (a.startsWith("--only=")) {
    onlyIds = new Set(
      a
        .slice("--only=".length)
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean),
    );
  } else if (a.startsWith("--")) {
    console.error(`Opzione sconosciuta: ${a}`);
    process.exit(2);
  } else {
    positional.push(a);
  }
}

if (positional.length < 2) {
  console.error(
    "Uso: pnpm apply-patch <file.automa.json> <file.patch.json> [--out out.automa.json] [--only id1,id2] [--json]",
  );
  process.exit(2);
}

const cwd = process.env.INIT_CWD ?? process.cwd();
const automaPath = resolve(cwd, positional[0] as string);
const patchPath = resolve(cwd, positional[1] as string);

let rawAutoma: unknown;
let rawPatch: unknown;
try {
  rawAutoma = JSON.parse(readFileSync(automaPath, "utf8"));
  rawPatch = JSON.parse(readFileSync(patchPath, "utf8"));
} catch (err) {
  console.error(`Errore lettura JSON: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

const baseReport = analyzeProject(rawAutoma);
if (!baseReport.data) {
  console.error("Il file automa.json di partenza non rispetta lo schema.");
  process.exit(1);
}
const baseDoc = baseReport.data;

const parsedPatch = parseAutomaPatch(rawPatch);
if (!parsedPatch.ok) {
  console.error(`Patch non valida: ${parsedPatch.error}`);
  process.exit(1);
}
const patch = parsedPatch.patch;

const preview = previewAutomaPatch(baseDoc, patch, onlyIds, baseReport);

if (outPath && preview.patchedDoc) {
  const dest = resolve(cwd, outPath);
  writeFileSync(dest, `${JSON.stringify(preview.patchedDoc, null, 2)}\n`, "utf8");
}

if (asJson) {
  console.log(
    JSON.stringify(
      {
        valid_schema: preview.validSchema,
        valid_project: preview.validProject,
        applied_count: preview.appliedCount,
        rejected_count: preview.rejectedCount,
        conflict_count: preview.conflictCount,
        warnings: patch.warnings,
        schema_version_mismatch:
          Boolean(patch.base_schema_version) &&
          patch.base_schema_version !== baseDoc.schema_version,
        added_issues: preview.addedIssues,
        resolved_issues: preview.resolvedIssues,
        added_collisions: preview.addedCollisions,
        resolved_collisions: preview.resolvedCollisions,
        period_before_deg: preview.periodBeforeDeg,
        period_after_deg: preview.periodAfterDeg,
        operations: preview.ops.map((o) => ({
          id: o.op.id,
          op: o.op.op,
          path: o.op.path,
          category: o.op.category,
          summary: o.op.summary,
          allowed: o.allowed,
          conflict: o.hasConflict,
          conflict_message: o.conflictMessage,
          applied: o.applied,
          error: o.rejectReason ?? o.applyError,
        })),
      },
      null,
      2,
    ),
  );
} else {
  console.log(
    `Patch "${patch.project_name || "senza nome"}": ${preview.appliedCount} applicate, ${preview.conflictCount} conflitti, ${preview.rejectedCount} rifiutate.`,
  );
  if (patch.base_schema_version && patch.base_schema_version !== baseDoc.schema_version) {
    console.log(
      `  [AVVISO] Versione schema patch (${patch.base_schema_version}) diversa dal progetto (${baseDoc.schema_version}).`,
    );
  }
  for (const w of patch.warnings) {
    console.log(`  [AVVISO BLENDER] ${w}`);
  }
  for (const item of preview.ops) {
    const tag = !item.allowed
      ? "[RIFIUTATA]"
      : item.applyError
        ? "[ERRORE]"
        : item.applied
          ? item.hasConflict
            ? "[OK (CONFLITTO FORZATO)]"
            : "[OK]"
          : item.hasConflict
            ? "[CONFLITTO]"
            : "[SALTATA]";
    console.log(`  ${tag} ${item.op.id} (${item.op.category}): ${item.op.summary}`);
    if (item.rejectReason) console.log(`      motivo: ${item.rejectReason}`);
    if (item.conflictMessage) console.log(`      conflitto: ${item.conflictMessage}`);
    if (item.applyError) console.log(`      errore: ${item.applyError}`);
  }
  console.log(
    `Schema: ${preview.validSchema ? "valido" : "NON valido"} | Progetto: ${preview.validProject ? "valido" : "con errori"}`,
  );
  console.log(
    `Collisioni M4: +${preview.addedCollisions.length} nuove, -${preview.resolvedCollisions.length} risolte.`,
  );
  if (outPath && preview.patchedDoc) {
    console.log(`Scritto: ${resolve(cwd, outPath)}`);
  }
}

process.exit(preview.validSchema ? 0 : 1);
