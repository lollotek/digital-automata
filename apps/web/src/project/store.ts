/**
 * Progetto aperto nell'editor: documento (anche non valido, per poterlo correggere),
 * file di provenienza, selezione. Undo/redo con `zundo` sul solo documento
 * (architecture.md: Zustand + zundo); la selezione non entra nella cronologia.
 */
import { temporal } from "zundo";
import { create } from "zustand";
import type { ProjectDoc } from "./io";
import { serializeProject } from "./io";
import { getIn, insertAfter, type Path, removeAt, setIn } from "./paths";

/** Riferimento al file aperto o salvato (File System Access API), se disponibile. */
export interface FileRef {
  name: string;
  handle: FileSystemFileHandle | null;
}

interface ProjectState {
  doc: ProjectDoc | null;
  file: FileRef | null;
  /** Testo dell'ultimo salvataggio (o apertura): il progetto è modificato se diverso. */
  savedText: string | null;
  migratedFrom: string | null;
  selection: Path;
  load: (doc: ProjectDoc, file: FileRef | null, migratedFrom?: string | null) => void;
  /** Imposta il valore a `path`; `undefined` toglie un campo facoltativo. */
  edit: (path: Path, value: unknown) => void;
  removeItem: (path: Path) => void;
  duplicateItem: (path: Path) => void;
  select: (path: Path) => void;
  markSaved: (file: FileRef) => void;
}

export const HISTORY_LIMIT = 200;

/** Id libero sul modello di `base` (`leg_4bar` → `leg_4bar_2`, `leg_4bar_3`, …). */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const stem = base.replace(/_\d+$/, "");
  for (let n = 2; ; n++) {
    const id = `${stem}_${n}`;
    if (!taken.has(id)) return id;
  }
}

function idsIn(list: unknown): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(list)) {
    for (const item of list) {
      const id = (item as { id?: unknown } | null)?.id;
      if (typeof id === "string") out.add(id);
    }
  }
  return out;
}

export const useProject = create<ProjectState>()(
  temporal(
    (set, get) => ({
      doc: null,
      file: null,
      savedText: null,
      migratedFrom: null,
      selection: [],
      load: (doc, file, migratedFrom = null) => {
        set({ doc, file, savedText: serializeProject(doc), migratedFrom, selection: ["meta"] });
        useProject.temporal.getState().clear();
      },
      edit: (path, value) => {
        const { doc } = get();
        if (!doc) return;
        if (Object.is(getIn(doc, path), value)) return;
        set({ doc: setIn(doc, path, value) });
      },
      removeItem: (path) => {
        const { doc, selection } = get();
        if (!doc) return;
        const next = removeAt(doc, path);
        const index = path[path.length - 1];
        const list = getIn(next, path.slice(0, -1));
        const left = Array.isArray(list) ? list.length : 0;
        let nextSelection = selection;
        if (typeof index === "number" && selection.length >= path.length) {
          nextSelection =
            left > 0 ? [...path.slice(0, -1), Math.min(index, left - 1)] : path.slice(0, -1);
        }
        set({ doc: next, selection: nextSelection });
      },
      duplicateItem: (path) => {
        const { doc } = get();
        if (!doc) return;
        const item = getIn(doc, path);
        if (item === undefined) return;
        const copy = structuredClone(item) as Record<string, unknown>;
        if (typeof copy.id === "string") {
          copy.id = uniqueId(copy.id, idsIn(getIn(doc, path.slice(0, -1))));
        }
        const index = path[path.length - 1];
        set({
          doc: insertAfter(doc, path, copy),
          selection: typeof index === "number" ? [...path.slice(0, -1), index + 1] : path,
        });
      },
      select: (selection) => set({ selection }),
      markSaved: (file) => {
        const { doc } = get();
        if (doc) set({ savedText: serializeProject(doc), file });
      },
    }),
    {
      limit: HISTORY_LIMIT,
      partialize: (state) => ({ doc: state.doc }),
      equality: (a, b) => a.doc === b.doc,
    },
  ),
);

export const isDirty = (doc: ProjectDoc | null, savedText: string | null): boolean =>
  doc !== null && serializeProject(doc) !== savedText;
