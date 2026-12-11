/**
 * Client HTTP e stato condiviso del backend locale (docs/architecture.md §2.2 e §5, M7).
 *
 * Il backend è opzionale e stateless: la PWA resta 100% utilizzabile offline per
 * progettazione, simulazione ed export SVG/DXF/STL (`manifold-3d`), mentre quando il
 * backend è online abilita export STEP, pacchetti STEP (.zip) e STL dei conici.
 */
import type {
  Automa,
  BlenderPackageManifest,
  FabricationIR,
  FabricationPartIR,
} from "@da/fabrication";
import { create } from "zustand";

export type BackendConnectionState = "checking" | "online" | "offline";

export interface BackendHealth {
  readonly status: string;
  readonly version?: string;
  readonly schema_version?: string;
  readonly build123d_version?: string;
  readonly capabilities?: readonly string[];
}

export interface BackendStatusStore {
  readonly state: BackendConnectionState;
  readonly version: string | null;
  readonly build123dVersion: string | null;
  readonly capabilities: readonly string[];
  readonly lastUrl: string | null;
  readonly check: (baseUrl: string) => Promise<boolean>;
}

let activeCheckSeq = 0;

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export const useBackendStatus = create<BackendStatusStore>((set) => ({
  state: "checking",
  version: null,
  build123dVersion: null,
  capabilities: [],
  lastUrl: null,
  check: async (baseUrl: string) => {
    const seq = ++activeCheckSeq;
    const clean = normalizeBaseUrl(baseUrl);
    set({ state: "checking", lastUrl: clean });
    try {
      const res = await fetch(`${clean}/api/health`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as BackendHealth;
      if (seq !== activeCheckSeq) return true;
      set({
        state: "online",
        version: body.version ?? "?",
        build123dVersion: body.build123d_version ?? null,
        capabilities: body.capabilities ?? [],
        lastUrl: clean,
      });
      return true;
    } catch {
      if (seq !== activeCheckSeq) return false;
      set({
        state: "offline",
        version: null,
        build123dVersion: null,
        capabilities: [],
        lastUrl: clean,
      });
      return false;
    }
  },
}));

export interface BackendCadResult {
  readonly bytes: Uint8Array;
  readonly volumeMm3: number | null;
  readonly bboxMm: string | null;
}

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string" && body.detail.trim()) return body.detail;
  } catch {
    // corpo non JSON
  }
  return `Errore backend (HTTP ${res.status})`;
}

async function postPartBinary(
  baseUrl: string,
  path: string,
  part: FabricationPartIR,
): Promise<BackendCadResult> {
  const res = await fetch(`${normalizeBaseUrl(baseUrl)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(part),
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }
  const buf = await res.arrayBuffer();
  const volRaw = res.headers.get("X-DA-Volume-Mm3");
  const volumeMm3 = volRaw !== null && Number.isFinite(Number(volRaw)) ? Number(volRaw) : null;
  const bboxMm = res.headers.get("X-DA-BBox-Mm");
  return {
    bytes: new Uint8Array(buf),
    volumeMm3,
    bboxMm,
  };
}

/** Esporta una singola parte IR in formato STEP tramite il backend locale (`build123d`). */
export function exportPartToStep(
  baseUrl: string,
  part: FabricationPartIR,
): Promise<BackendCadResult> {
  return postPartBinary(baseUrl, "/api/export/step", part);
}

/** Esporta una singola parte IR in STL binario ad alta qualità tramite il backend (es. conici). */
export function exportPartToBackendStl(
  baseUrl: string,
  part: FabricationPartIR,
): Promise<BackendCadResult> {
  return postPartBinary(baseUrl, "/api/export/stl", part);
}

/** Esporta tutte le parti STEP del progetto in un archivio `.zip` con `manifest.json`. */
export async function exportBundleToStepZip(
  baseUrl: string,
  ir: FabricationIR,
  partIds?: readonly string[],
): Promise<Uint8Array> {
  const res = await fetch(`${normalizeBaseUrl(baseUrl)}/api/export/step-bundle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(partIds ? { ir, part_ids: partIds } : { ir }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }
  return new Uint8Array(await res.arrayBuffer());
}

/** Esporta il pacchetto Blender `.zip` (`automa.json`, `manifest.json`, `meshes/*.stl`) via backend. */
export async function exportBlenderBundleZip(
  baseUrl: string,
  ir: FabricationIR,
  manifest: BlenderPackageManifest,
  automa: Automa,
  includeStep = false,
): Promise<Uint8Array> {
  const res = await fetch(`${normalizeBaseUrl(baseUrl)}/api/export/blender-bundle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ir, manifest, automa, include_step: includeStep }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res));
  }
  return new Uint8Array(await res.arrayBuffer());
}
