/**
 * Migrazioni di `automa.json` tra versioni dello schema (docs/schema_json.md §6).
 *
 * Ogni migrazione trasforma un documento da `from` a `to`; `migrate` le applica
 * in catena fino alla versione corrente. Nessuna migrazione 0.4 → 0.5 (D016).
 */
import { SCHEMA_VERSION } from "../automa";

export interface Migration {
  from: string;
  to: string;
  up: (doc: Record<string, unknown>) => Record<string, unknown>;
}

/**
 * 0.5.0 → 0.6.0:
 * - `CamFollower` diventa unione discriminata su `motion`: toglie i campi estranei
 *   alla variante e imposta `assembly_branch: "open"` sui cedenti oscillanti;
 * - toglie `roller_radius` se il contatto non è `roller`.
 */
function migrate050To060(doc: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(doc.mechanisms)) return doc;
  for (const mech of doc.mechanisms) {
    if (!mech || typeof mech !== "object") continue;
    const m = mech as Record<string, unknown>;
    if (m.kind !== "radial_cam" || !m.follower || typeof m.follower !== "object") continue;
    const f = m.follower as Record<string, unknown>;
    if (f.contact !== "roller") delete f.roller_radius;
    if (f.motion === "translating") {
      delete f.pivot;
      delete f.arm_length;
      delete f.assembly_branch;
    } else if (f.motion === "oscillating") {
      delete f.direction;
      delete f.offset;
      if (f.assembly_branch === undefined) f.assembly_branch = "open";
    }
  }
  return doc;
}

/**
 * 0.6.0 → 0.7.0:
 * - aggiunge il ruolo esplicito `parts[].blender.role` (`"mechanical" | "shell"`),
 *   derivato dall'euristica M8 (`placement === "mount" || blender.split || exports.includes("blender")`).
 */
function migrate060To070(doc: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(doc.parts)) return doc;
  for (const part of doc.parts) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if (!p.blender || typeof p.blender !== "object") {
      p.blender = { split: false, locked_manual_edits: false };
    }
    const blender = p.blender as Record<string, unknown>;
    if (blender.role === "mechanical" || blender.role === "shell") continue;
    const fab = p.fabrication as { exports?: unknown } | undefined;
    const exportsList = Array.isArray(fab?.exports) ? fab.exports : [];
    const isShell =
      p.placement === "mount" || blender.split === true || exportsList.includes("blender");
    blender.role = isShell ? "shell" : "mechanical";
  }
  return doc;
}

/**
 * 0.7.0 → 0.8.0 (M10, D019):
 * Aggiunta di campi opzionali (`shafts[].driven_by`, `shafts[].crank_throws`,
 * `mechanisms[].parent_attach`, `mechanisms[].parent_offset`): tutti i documenti
 * 0.7.0 sono già validi senza trasformazioni strutturali.
 */
function migrate070To080(doc: Record<string, unknown>): Record<string, unknown> {
  return doc;
}

export const MIGRATIONS: readonly Migration[] = [
  { from: "0.5.0", to: "0.6.0", up: migrate050To060 },
  { from: "0.6.0", to: "0.7.0", up: migrate060To070 },
  { from: "0.7.0", to: "0.8.0", up: migrate070To080 },
];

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
