/**
 * Impostazioni utente (spec.md §3.7): stato Zustand salvato in IndexedDB.
 * Ogni lettura passa da `parseSettings`, quindi un dato corrotto torna ai predefiniti.
 */
import { DEFAULT_SETTINGS, parseSettings, type Settings } from "@da/schema";
import { del, get, set } from "idb-keyval";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

export const STORAGE_KEY = "digital-automata.settings";

/** Predefiniti con l'indirizzo del backend del worktree corrente (vite.config.ts). */
export function defaultSettings(): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  const apiUrl = import.meta.env.VITE_API_URL;
  if (typeof apiUrl === "string" && apiUrl) s.general.backend_url = apiUrl;
  return s;
}

const idbStorage: StateStorage = {
  getItem: async (name) => (await get<string>(name)) ?? null,
  setItem: (name, value) => set(name, value),
  removeItem: (name) => del(name),
};

interface SettingsState {
  settings: Settings;
  /** Ultimo errore di import o lettura, mostrato nel pannello. */
  error: string | null;
  update: (fn: (draft: Settings) => void) => void;
  replace: (input: unknown) => boolean;
  reset: () => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (setState, getState) => ({
      settings: defaultSettings(),
      error: null,
      update: (fn) => {
        const draft = structuredClone(getState().settings);
        fn(draft);
        const { settings, error } = parseSettings(draft);
        // Una modifica non valida non viene applicata.
        if (error) setState({ error });
        else setState({ settings, error: null });
      },
      replace: (input) => {
        const { settings, error } = parseSettings(input);
        if (error) {
          setState({ error: `File non valido: ${error}` });
          return false;
        }
        setState({ settings, error: null });
        return true;
      },
      reset: () => setState({ settings: defaultSettings(), error: null }),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => idbStorage),
      partialize: (state) => ({ settings: state.settings }),
      merge: (persisted, current) => {
        const stored = (persisted as { settings?: unknown } | undefined)?.settings;
        if (stored === undefined) return current;
        const { settings, error } = parseSettings(stored);
        return {
          ...current,
          settings: error ? current.settings : settings,
          error: error ? "Impostazioni salvate non valide: ripristinati i predefiniti" : null,
        };
      },
    },
  ),
);

/** Scarica le impostazioni correnti come `settings.json`. */
export function exportSettings(settings: Settings): void {
  const blob = new Blob([`${JSON.stringify(settings, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "settings.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
