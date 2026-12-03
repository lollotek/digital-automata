import type { Page } from "@playwright/test";

interface StoredSettings {
  viewport: { hidden_edges: string };
  simulation: { base_step_deg: number };
}

/**
 * Impostazioni salvate in IndexedDB (idb-keyval, chiave di `settings/store.ts`).
 * La scrittura è asincrona: prima di ricaricare la pagina i test aspettano di
 * vederci il valore, altrimenti il reload può interrompere la transazione.
 */
export function storedSettings(page: Page): Promise<StoredSettings | null> {
  return page.evaluate(
    () =>
      new Promise<StoredSettings | null>((resolve) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("keyval")) return resolve(null);
          const get = db
            .transaction("keyval")
            .objectStore("keyval")
            .get("digital-automata.settings");
          get.onsuccess = () => {
            const raw = get.result as string | undefined;
            resolve(raw ? JSON.parse(raw).state.settings : null);
          };
          get.onerror = () => resolve(null);
        };
      }),
  );
}
