/**
 * Apri e salva con la File System Access API (Chromium, architecture.md); altrove si
 * ripiega su `<input type="file">` e sul download.
 */
import { buildReportJson, type ProjectReport } from "@da/core";
import {
  type ParseResult,
  type ProjectDoc,
  parseProjectText,
  serializeProject,
  suggestedFileName,
} from "./io";
import type { FileRef } from "./store";

interface PickerType {
  description: string;
  accept: Record<string, string[]>;
}
interface PickerWindow {
  showOpenFilePicker?: (options: {
    types: PickerType[];
    multiple?: boolean;
  }) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (options: {
    types: PickerType[];
    suggestedName?: string;
  }) => Promise<FileSystemFileHandle>;
}

const TYPES: PickerType[] = [
  { description: "Progetto Digital Automata", accept: { "application/json": [".json"] } },
];

const picker = (): PickerWindow => window as unknown as PickerWindow;
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

export type OpenResult = (ParseResult & { file: FileRef }) | null;

/** Chiede un file e lo legge; `null` se l'utente annulla. */
export async function openProjectFile(): Promise<OpenResult> {
  const show = picker().showOpenFilePicker;
  if (show) {
    try {
      const [handle] = await show({ types: TYPES });
      if (!handle) return null;
      const file = await handle.getFile();
      return { ...parseProjectText(await file.text()), file: { name: file.name, handle } };
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
  const file = await pickWithInput();
  if (!file) return null;
  return { ...parseProjectText(await file.text()), file: { name: file.name, handle: null } };
}

function pickWithInput(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/**
 * Salva sul file aperto (`saveAs` false) o su uno nuovo. Senza la File System Access
 * API scarica il file. `null` se l'utente annulla.
 */
export async function saveProjectFile(
  doc: ProjectDoc,
  current: FileRef | null,
  saveAs: boolean,
): Promise<FileRef | null> {
  const text = serializeProject(doc);
  let handle = saveAs ? null : (current?.handle ?? null);
  const show = picker().showSaveFilePicker;
  if (!handle && show) {
    try {
      handle = await show({ types: TYPES, suggestedName: current?.name ?? suggestedFileName(doc) });
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
  if (handle) {
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
    return { name: handle.name, handle };
  }
  const name = current?.name ?? suggestedFileName(doc);
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // Revoca differita: alcuni browser avviano il download dopo il clic.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { name, handle: null };
}

/**
 * Esporta il report calcolato come `automa.report.json` (docs/schema_json.md §5 e §7).
 * Restituisce il nome del file salvato, oppure `null` se l'utente annulla.
 */
export async function exportReportFile(report: ProjectReport): Promise<string | null> {
  const payload = buildReportJson(report);
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const rawName = report.data?.meta.name ?? "automa";
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]+/g, "_") || "automa";
  const suggestedName = `${safeName}.report.json`;
  const show = picker().showSaveFilePicker;
  if (show) {
    try {
      const handle = await show({
        types: [
          { description: "Report Digital Automata", accept: { "application/json": [".json"] } },
        ],
        suggestedName,
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return handle.name;
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return suggestedName;
}

/**
 * Salva un file di esportazione (SVG, DXF, STL, IR JSON) con File System Access API
 * o download diretto nel browser (offline, docs/spec.md §3.8).
 */
export async function saveExportFile(
  content: string | Uint8Array,
  suggestedName: string,
  mimeType: string,
  description: string,
  extension: string,
): Promise<string | null> {
  const show = picker().showSaveFilePicker;
  const blobPart: BlobPart =
    typeof content === "string"
      ? content
      : new Uint8Array(content.buffer as ArrayBuffer, content.byteOffset, content.byteLength);
  if (show) {
    try {
      const handle = await show({
        types: [{ description, accept: { [mimeType]: [extension] } }],
        suggestedName,
      });
      const writable = await handle.createWritable();
      await writable.write(blobPart);
      await writable.close();
      return handle.name;
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
  const url = URL.createObjectURL(new Blob([blobPart], { type: mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return suggestedName;
}
