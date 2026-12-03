/**
 * Migrazioni di `automa.json` tra versioni dello schema (docs/schema_json.md §6).
 *
 * Ogni migrazione trasforma un documento da `from` a `to`; `migrate` le applica
 * in catena fino alla versione corrente. Non esistono file v0.4 reali, quindi
 * il registro parte vuoto: la prima migrazione vera sarà 0.5 → 0.6.
 */
import { SCHEMA_VERSION } from "../automa";

export interface Migration {
  from: string;
  to: string;
  up: (doc: Record<string, unknown>) => Record<string, unknown>;
}

export const MIGRATIONS: readonly Migration[] = [];

export type MigrateResult =
  | { ok: true; doc: unknown; version: string; from: string | null }
  | { ok: false; error: string };

export function migrate(
  input: unknown,
  migrations: readonly Migration[] = MIGRATIONS,
  target: string = SCHEMA_VERSION,
): MigrateResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "il documento deve essere un oggetto JSON" };
  }
  let doc = input as Record<string, unknown>;
  const start = doc.schema_version;
  if (typeof start !== "string") {
    return { ok: false, error: "schema_version mancante o non testuale" };
  }
  let version = start;
  const seen = new Set<string>();
  while (version !== target) {
    if (seen.has(version)) return { ok: false, error: `ciclo nelle migrazioni a ${version}` };
    seen.add(version);
    const step = migrations.find((m) => m.from === version);
    if (!step) {
      return {
        ok: false,
        error: `versione ${version} non supportata: nessuna migrazione verso ${target}`,
      };
    }
    doc = { ...step.up(structuredClone(doc)), schema_version: step.to };
    version = step.to;
  }
  return { ok: true, doc, version, from: start === target ? null : start };
}
