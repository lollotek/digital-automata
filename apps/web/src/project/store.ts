/**
 * Progetto aperto nell'editor: documento (anche non valido, per poterlo correggere),
 * file di provenienza, selezione. Undo/redo con `zundo` sul solo documento
 * (architecture.md: Zustand + zundo); la selezione non entra nella cronologia.
 */
import { MECHANISM_MEMBERS } from "@da/schema";
import { temporal } from "zundo";
import { create } from "zustand";
import { useTimeline } from "../timeline/store";
import { useImportedMeshes } from "../viewport/meshStore";
import type { ProjectDoc } from "./io";
import { serializeProject } from "./io";
import { getIn, insertAfter, isPrefix, type Path, removeAt, setIn } from "./paths";
import { defaultFor, sectionItemSchema } from "./schemaForm";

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
  /** Sostituisce atomicamente l'intero documento in un solo passo di undo. */
  replaceDoc: (next: ProjectDoc) => void;
  removeItem: (path: Path) => void;
  duplicateItem: (path: Path) => void;
  /** Nuovo elemento in fondo a un elenco del progetto (`shafts`, `mechanisms`, …), selezionato. */
  addItem: (section: string) => void;
  select: (path: Path) => void;
  markSaved: (file: FileRef) => void;
}

export const HISTORY_LIMIT = 200;

/** Id proposto per un nuovo elemento di ogni elenco. */
const NEW_ID: Record<string, string> = {
  drives: "drive",
  shafts: "shaft",
  transmissions: "gear",
  mechanisms: "mechanism",
  motions: "motion",
  parts: "part",
  calibration_tests: "test",
};

const SHAFT_REFS = ["shaft_id", "driver_shaft_id", "driven_shaft_id"] as const;

/**
 * Riferimenti iniziali verso elementi che esistono già: alberi (il condotto è il
 * secondo, se c'è) e meccanismo del moto con il suo primo membro.
 */
function fillReferences(item: unknown, doc: ProjectDoc): unknown {
  if (!item || typeof item !== "object") return item;
  const out = item as Record<string, unknown>;
  const shafts = [...idsIn(doc.shafts)];
  for (const key of SHAFT_REFS) {
    if (key in out && shafts.length) {
      out[key] = key === "driven_shaft_id" ? (shafts[1] ?? shafts[0]) : shafts[0];
    }
  }
  const target = out.target as Record<string, unknown> | undefined;
  const mechanisms = (doc.mechanisms ?? []) as { id?: string; kind?: string }[];
  const first = mechanisms[0];
  if (target && "mechanism_id" in target && first?.id) {
    target.mechanism_id = first.id;
    const member = MECHANISM_MEMBERS[first.kind ?? ""]?.[0];
    if (member) target.member = member;
  }
  return out;
}

/** Id libero sul modello di `base`: `base` se libero, altrimenti `leg_4bar_2`, `leg_4bar_3`, … */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  const stem = base.replace(/_\d+$/, "");
  for (let n = 2; ; n++) {
    const id = `${stem}_${n}`;
    if (!taken.has(id)) return id;
  }
}

export function idsIn(list: unknown): Set<string> {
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
        useTimeline.getState().reset();
        useImportedMeshes.getState().clearMeshes();
      },
      edit: (path, value) => {
        const { doc } = get();
        if (!doc) return;
        if (Object.is(getIn(doc, path), value)) return;
        set({ doc: setIn(doc, path, value) });
      },
      replaceDoc: (next) => {
        if (!get().doc) return;
        set({ doc: next });
      },
      removeItem: (path) => {
        const { doc, selection } = get();
        if (!doc) return;
        const next = removeAt(doc, path);
        const index = path[path.length - 1];
        const list = getIn(next, path.slice(0, -1));
        const left = Array.isArray(list) ? list.length : 0;
        const parent = path.slice(0, -1);
        let nextSelection = selection;
        // Solo se la selezione sta nello stesso elenco: sull'elemento tolto o dopo di esso.
        const selected = selection[parent.length];
        if (
          typeof index === "number" &&
          isPrefix(parent, selection) &&
          typeof selected === "number"
        ) {
          if (selected === index) {
            nextSelection = left > 0 ? [...parent, Math.min(index, left - 1)] : parent;
          } else if (selected > index) {
            nextSelection = [...parent, selected - 1, ...selection.slice(parent.length + 1)];
          }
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
      addItem: (section) => {
        const { doc } = get();
        const schema = sectionItemSchema(section);
        if (!doc || !schema) return;
        const list = Array.isArray(doc[section]) ? (doc[section] as unknown[]) : [];
        const item = fillReferences(defaultFor(schema, section), doc);
        if (item && typeof item === "object" && "id" in item) {
          (item as { id: string }).id = uniqueId(NEW_ID[section] ?? "nuovo", idsIn(list));
        }
        set({ doc: setIn(doc, [section], [...list, item]), selection: [section, list.length] });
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
