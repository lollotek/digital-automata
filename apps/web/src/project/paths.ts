/**
 * Percorsi dentro il documento (`["mechanisms", 1, "crank"]`) e aggiornamenti
 * immutabili: ogni modifica crea un nuovo documento, così undo/redo e il confronto
 * con l'ultimo salvataggio lavorano per riferimento.
 */
export type PathKey = string | number;
export type Path = readonly PathKey[];

/** `"mechanisms[1].crank"` → `["mechanisms", 1, "crank"]` (formato dei percorsi della diagnostica). */
export function parsePath(text: string): Path {
  const out: PathKey[] = [];
  for (const match of text.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    if (match[2] !== undefined) out.push(Number(match[2]));
    else if (match[1] !== undefined) out.push(match[1]);
  }
  return out;
}

export function formatPath(path: Path): string {
  return path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : `${i === 0 ? "" : "."}${p}`))
    .join("");
}

export const samePath = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i]);

export const isPrefix = (prefix: Path, path: Path): boolean =>
  prefix.length <= path.length && prefix.every((k, i) => k === path[i]);

export function getIn(value: unknown, path: Path): unknown {
  let cur = value;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PathKey, unknown>)[key];
  }
  return cur;
}

/** Nuovo valore con `path` impostato a `next`; `undefined` toglie la chiave da un oggetto. */
export function setIn<T>(value: T, path: Path, next: unknown): T {
  if (path.length === 0) return next as T;
  const [key, ...rest] = path as [PathKey, ...PathKey[]];
  const container = value as unknown;
  if (Array.isArray(container)) {
    const copy = [...container];
    copy[key as number] = setIn(copy[key as number], rest, next);
    return copy as T;
  }
  const obj = (container ?? {}) as Record<string, unknown>;
  const child = setIn(obj[key], rest, next);
  const copy = { ...obj };
  if (child === undefined) delete copy[key];
  else copy[key] = child;
  return copy as T;
}

/** Toglie l'elemento `path` (l'ultima chiave è l'indice in un array). */
export function removeAt<T>(value: T, path: Path): T {
  const index = path[path.length - 1];
  const parentPath = path.slice(0, -1);
  const parent = getIn(value, parentPath);
  if (!Array.isArray(parent) || typeof index !== "number") return setIn(value, path, undefined);
  return setIn(
    value,
    parentPath,
    parent.filter((_, i) => i !== index),
  );
}

/** Inserisce `item` subito dopo l'elemento `path` di un array. */
export function insertAfter<T>(value: T, path: Path, item: unknown): T {
  const index = path[path.length - 1];
  const parentPath = path.slice(0, -1);
  const parent = getIn(value, parentPath);
  if (!Array.isArray(parent) || typeof index !== "number") return value;
  const copy = [...parent];
  copy.splice(index + 1, 0, item);
  return setIn(value, parentPath, copy);
}
