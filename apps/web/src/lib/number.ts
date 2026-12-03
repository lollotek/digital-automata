/** Testo dei campi numerici ↔ numero (virgola o punto decimale). */

/** Testo dell'utente → numero (`null` se non è un numero finito). */
export function parseNumberText(text: string): number | null {
  const normalized = text.trim().replace(/\s/g, "").replace(",", ".");
  if (normalized === "" || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

export const formatNumber = (n: number | undefined): string =>
  n === undefined || Number.isNaN(n) ? "" : String(Math.round(n * 1e9) / 1e9);
