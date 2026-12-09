/**
 * Formato serializzabile del report calcolato `automa.report.json`
 * (docs/schema_json.md §5 e §7): mai salvato dentro `automa.json`, esportabile
 * sia dalla PWA che dalla CLI (`pnpm validate --report`).
 */
import type { DerivedValues, ProjectReport } from "./analyze";
import type { Diagnostic } from "./diagnostics";

export const REPORT_VERSION = 1;

export interface AutomaReportSummary {
  errors: number;
  warnings: number;
  volume_violations: number;
  part_collisions: number;
  samples_evaluated: number;
}

export interface AutomaReportJson {
  report_version: typeof REPORT_VERSION;
  generated_at: string;
  project_name: string | null;
  schema_version: string | null;
  migrated_from: string | null;
  valid: boolean;
  summary: AutomaReportSummary;
  issues: Diagnostic[];
  checked: readonly string[];
  not_yet_checked: readonly string[];
  derived: DerivedValues | null;
}

export function buildReportJson(
  report: ProjectReport,
  options: { generatedAt?: string } = {},
): AutomaReportJson {
  const errors = report.issues.filter((i) => i.severity === "error").length;
  const warnings = report.issues.length - errors;
  const coll = report.derived?.collisions;
  return {
    report_version: REPORT_VERSION,
    generated_at: options.generatedAt ?? new Date().toISOString(),
    project_name: report.data?.meta.name ?? null,
    schema_version: report.schemaVersion,
    migrated_from: report.migratedFrom,
    valid: report.valid,
    summary: {
      errors,
      warnings,
      volume_violations: coll?.volume_violations ?? 0,
      part_collisions: coll?.part_collisions ?? 0,
      samples_evaluated: coll?.samples_evaluated ?? 0,
    },
    issues: report.issues,
    checked: report.checked,
    not_yet_checked: report.notYetChecked,
    derived: report.derived,
  };
}
