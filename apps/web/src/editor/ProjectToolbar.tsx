/**
 * Comandi del progetto: esempio, apri, salva, salva con nome, annulla, ripeti.
 * Scorciatoie: Ctrl+O, Ctrl+S, Ctrl+Shift+S, Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y.
 */
import { FilePlus2, FolderOpen, Redo2, Save, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { DEFAULT_EXAMPLE_ID, EXAMPLE_PROJECTS } from "../project/examples";
import { openProjectFile, saveProjectFile } from "../project/files";
import { parseProjectText } from "../project/io";
import { isDirty, useProject } from "../project/store";

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "radio",
  "range",
  "reset",
  "submit",
]);

const isTextTarget = (t: EventTarget | null) => {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t.tagName === "TEXTAREA") return true;
  return t instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(t.type);
};

export function ProjectToolbar() {
  const { doc, file, savedText, load, markSaved } = useProject();
  const canUndo = useStore(useProject.temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(useProject.temporal, (s) => s.futureStates.length > 0);
  const [message, setMessage] = useState<string | null>(null);
  const dirty = useMemo(() => isDirty(doc, savedText), [doc, savedText]);

  const confirmDiscard = useCallback(
    () =>
      !isDirty(useProject.getState().doc, useProject.getState().savedText) ||
      window.confirm("Le modifiche non salvate andranno perse. Continuare?"),
    [],
  );

  const openExampleById = useCallback(
    (id: string) => {
      const example = EXAMPLE_PROJECTS.find((e) => e.id === id);
      if (!example) return;
      if (!confirmDiscard()) return;
      const parsed = parseProjectText(example.raw);
      if (parsed.ok) {
        load(parsed.doc, null, parsed.migratedFrom);
        setMessage(null);
      }
    },
    [confirmDiscard, load],
  );

  const openExample = useCallback(() => openExampleById(DEFAULT_EXAMPLE_ID), [openExampleById]);

  const open = useCallback(async () => {
    if (!confirmDiscard()) return;
    try {
      const result = await openProjectFile();
      if (!result) return;
      if (!result.ok) {
        setMessage(`Impossibile aprire ${result.file.name}: ${result.error}`);
        return;
      }
      load(result.doc, result.file, result.migratedFrom);
      setMessage(result.migratedFrom ? `Migrato dalla versione ${result.migratedFrom}` : null);
    } catch (e) {
      setMessage(`Errore in apertura: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [confirmDiscard, load]);

  const save = useCallback(
    async (saveAs: boolean) => {
      const state = useProject.getState();
      if (!state.doc) return;
      try {
        const saved = await saveProjectFile(state.doc, state.file, saveAs);
        if (saved) {
          markSaved(saved);
          setMessage(null);
        }
      } catch (e) {
        setMessage(`Errore nel salvataggio: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [markSaved],
  );

  const undo = useCallback(() => useProject.temporal.getState().undo(), []);
  const redo = useCallback(() => useProject.temporal.getState().redo(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        void save(e.shiftKey);
      } else if (k === "o") {
        e.preventDefault();
        void open();
      } else if ((k === "z" || k === "y") && !isTextTarget(e.target)) {
        e.preventDefault();
        if (k === "y" || e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, save, undo, redo]);

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
      <div className="flex items-center">
        <Button
          variant="ghost"
          size="sm"
          onClick={openExample}
          title="Apri l'esempio di riferimento"
          data-testid="open-example"
        >
          <FilePlus2 />
          Esempio
        </Button>
        <Select value="" onValueChange={openExampleById}>
          <SelectTrigger
            size="sm"
            className="h-7 w-6 justify-center border-0 px-0.5 shadow-none hover:bg-muted"
            aria-label="Scegli un progetto di esempio o benchmark"
            title="Scegli un progetto di esempio o benchmark"
            data-testid="examples-menu"
          />
          <SelectContent position="popper" align="start">
            {EXAMPLE_PROJECTS.map((ex) => (
              <SelectItem key={ex.id} value={ex.id} data-testid={`example-${ex.id}`}>
                {ex.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => void open()}
        title="Apri (Ctrl+O)"
        data-testid="open-project"
      >
        <FolderOpen />
        Apri
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!doc}
        onClick={() => void save(false)}
        title="Salva (Ctrl+S)"
        data-testid="save-project"
      >
        <Save />
        Salva
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!doc}
        onClick={() => void save(true)}
        title="Salva con nome (Ctrl+Shift+S)"
      >
        Salva con nome
      </Button>
      <span className="mx-1 h-5 w-px bg-rule" />
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!canUndo}
        onClick={undo}
        title="Annulla (Ctrl+Z)"
        aria-label="Annulla"
        data-testid="undo"
      >
        <Undo2 />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!canRedo}
        onClick={redo}
        title="Ripeti (Ctrl+Shift+Z)"
        aria-label="Ripeti"
        data-testid="redo"
      >
        <Redo2 />
      </Button>
      {doc && (
        <span
          className="ml-2 min-w-0 max-w-44 truncate whitespace-nowrap text-xs text-ink-soft"
          title={file?.name ?? "senza nome"}
          data-testid="file-name"
          data-dirty={dirty}
        >
          {file?.name ?? "senza nome"}
          {dirty && " • modificato"}
        </span>
      )}
      {message && (
        <span role="alert" className="ml-2 truncate text-xs text-alarm">
          {message}
        </span>
      )}
    </div>
  );
}
