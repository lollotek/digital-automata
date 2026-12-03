/** Validazione completa di un documento: schema (Zod) + regole strutturali. */
import type { z } from "zod";
import { Automa } from "./automa";
import { migrate } from "./migrations";
import { checkRules, type Issue, STRUCTURAL_RULES } from "./rules";

export interface ValidationReport {
  valid: boolean;
  /** Versione dello schema dopo l'eventuale migrazione. */
  schemaVersion: string | null;
  migratedFrom: string | null;
  issues: Issue[];
  /** Regole effettivamente verificate, per rendere esplicito cosa NON è stato controllato. */
  checked: readonly string[];
  notYetChecked: readonly string[];
  data: Automa | null;
}

/** Regole previste da schema_json.md §5 ma non ancora implementate (arrivano con il core). */
export const PENDING_RULES = [
  "grafo cinematico: un solo drive per albero, nessun ciclo, membri vincolati (M1)",
  "interassi degli ingranaggi, sottotaglio, ricoprimento (M1)",
  "chiusura del 4-bar, angolo di trasmissione (M1)",
  "angolo di pressione e raggio di curvatura delle camme (M2)",
  "verifiche di gravità (M2)",
  "volumi, zone vietate, aperture e collisioni (M4)",
] as const;

export const CHECKED_RULES = [
  "schema (tipi, enum, campi obbligatori)",
  ...STRUCTURAL_RULES,
] as const;

export function formatPath(path: readonly PropertyKey[]): string {
  return path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : `${i === 0 ? "" : "."}${String(p)}`))
    .join("");
}

function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({
    code: "schema" as const,
    path: formatPath(i.path),
    message: i.message,
  }));
}

export function validateAutoma(input: unknown): ValidationReport {
  const base = { checked: CHECKED_RULES, notYetChecked: PENDING_RULES };
  const migrated = migrate(input);
  if (!migrated.ok) {
    return {
      ...base,
      valid: false,
      schemaVersion: null,
      migratedFrom: null,
      issues: [{ code: "schema", path: "schema_version", message: migrated.error }],
      data: null,
    };
  }
  const parsed = Automa.safeParse(migrated.doc);
  if (!parsed.success) {
    return {
      ...base,
      valid: false,
      schemaVersion: migrated.version,
      migratedFrom: migrated.from,
      issues: zodIssues(parsed.error),
      data: null,
    };
  }
  const issues = checkRules(parsed.data);
  return {
    ...base,
    valid: issues.length === 0,
    schemaVersion: migrated.version,
    migratedFrom: migrated.from,
    issues,
    data: parsed.data,
  };
}
