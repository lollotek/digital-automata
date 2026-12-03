/**
 * Lettura e scrittura di `automa.json`.
 *
 * Salvataggio a **identità semantica**: il file riscritto, riletto, dà lo stesso
 * documento (stessi valori, stessi campi); non si conservano spaziature né ordine
 * delle chiavi del file originale. Formato: JSON con rientro di 2 spazi e a capo finale.
 */
import { migrate } from "@da/schema";

export type ProjectDoc = Record<string, unknown>;

export type ParseResult =
  | { ok: true; doc: ProjectDoc; migratedFrom: string | null }
  | { ok: false; error: string };

export function parseProjectText(text: string): ParseResult {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `JSON non valido: ${e instanceof Error ? e.message : String(e)}` };
  }
  const migrated = migrate(input);
  if (!migrated.ok) return { ok: false, error: migrated.error };
  // Si conserva anche un documento non valido: l'editor mostra i problemi e li fa correggere.
  return { ok: true, doc: migrated.doc as ProjectDoc, migratedFrom: migrated.from };
}

export function serializeProject(doc: ProjectDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Nome di file proposto: `meta.name` in snake_case + `.automa.json`. */
export function suggestedFileName(doc: ProjectDoc): string {
  const name = (doc.meta as { name?: unknown } | undefined)?.name;
  const slug =
    typeof name === "string"
      ? name
          .normalize("NFD")
          .replace(/\p{Diacritic}/gu, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
      : "";
  return `${slug || "progetto"}.automa.json`;
}
