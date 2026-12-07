import { Automa } from "@da/schema";

/**
 * Lettura degli schemi Zod di `@da/schema` per generare i form dell'editor: tipo di
 * ogni campo, intervalli numerici, varianti delle unioni e valori iniziali.
 *
 * Usa la struttura interna `_zod.def` di Zod 4 (stabile nella 4.x) per non
 * duplicare lo schema in una descrizione parallela dei form.
 */

// biome-ignore lint/suspicious/noExplicitAny: la definizione interna di Zod non è tipizzata in modo utile qui
type Def = Record<string, any>;
export interface Schema {
  _zod: { def: Def };
}

export const defOf = (s: Schema): Def => s._zod.def;

/** Il valore rispetta lo schema? (metodo pubblico di Zod) */
export const fits = (s: Schema, value: unknown): boolean =>
  (s as unknown as { safeParse: (v: unknown) => { success: boolean } }).safeParse(value).success;
export const typeOf = (s: Schema): string => defOf(s).type as string;

/** Toglie `optional` / `nullable` / `default` e dice cosa ha tolto. */
export function unwrap(s: Schema): { schema: Schema; optional: boolean; nullable: boolean } {
  let schema = s;
  let optional = false;
  let nullable = false;
  for (;;) {
    const t = typeOf(schema);
    if (t === "optional") optional = true;
    else if (t === "nullable") nullable = true;
    else if (t !== "default" && t !== "readonly") break;
    schema = defOf(schema).innerType as Schema;
  }
  return { schema, optional, nullable };
}

export const shapeOf = (s: Schema): Record<string, Schema> =>
  (defOf(s).shape ?? {}) as Record<string, Schema>;
export const elementOf = (s: Schema): Schema => defOf(s).element as Schema;
export const itemsOf = (s: Schema): Schema[] => (defOf(s).items ?? []) as Schema[];
export const enumValues = (s: Schema): string[] =>
  Object.values(defOf(s).entries ?? {}) as string[];
export const literalValue = (s: Schema): unknown => (defOf(s).values as unknown[])[0];

interface Check {
  check: string;
  value?: number;
  inclusive?: boolean;
  format?: string;
  minimum?: number;
}
const checksOf = (s: Schema): Check[] =>
  ((defOf(s).checks ?? []) as Schema[]).map((c) => defOf(c) as Check);

export interface NumberInfo {
  min: number | null;
  minInclusive: boolean;
  max: number | null;
  maxInclusive: boolean;
  int: boolean;
}

export function numberInfo(s: Schema): NumberInfo {
  const info: NumberInfo = {
    min: null,
    minInclusive: true,
    max: null,
    maxInclusive: true,
    int: false,
  };
  for (const c of checksOf(s)) {
    if (c.check === "greater_than" && c.value !== undefined) {
      info.min = c.value;
      info.minInclusive = c.inclusive ?? true;
    } else if (c.check === "less_than" && c.value !== undefined) {
      info.max = c.value;
      info.maxInclusive = c.inclusive ?? true;
    } else if (c.check === "number_format" && c.format !== undefined && /int/.test(c.format)) {
      info.int = true;
    }
  }
  if ((s as { isInt?: boolean }).isInt) info.int = true;
  return info;
}

/** Il valore rispetta l'intervallo dello schema? */
export function numberInRange(info: NumberInfo, n: number): boolean {
  if (!Number.isFinite(n) || (info.int && !Number.isInteger(n))) return false;
  if (info.min !== null && (info.minInclusive ? n < info.min : n <= info.min)) return false;
  if (info.max !== null && (info.maxInclusive ? n > info.max : n >= info.max)) return false;
  return true;
}

const stringFormat = (s: Schema): string | undefined =>
  (defOf(s).format as string | undefined) ??
  checksOf(s).find((c) => c.check === "string_format")?.format;

export const isIdString = (s: Schema): boolean => stringFormat(s) === "regex";

export interface UnionOption {
  label: string;
  schema: Schema;
}

/** Varianti di un'unione: etichetta dal discriminante (`kind`, `shape`) o dal tipo. */
export function unionOptions(s: Schema): UnionOption[] {
  const d = defOf(s);
  const options = (d.options ?? []) as Schema[];
  const disc = d.discriminator as string | undefined;
  return options.map((o, i) => {
    if (disc) return { label: String(literalValue(shapeOf(o)[disc] as Schema)), schema: o };
    const t = typeOf(o);
    if (t === "number") return { label: "valore", schema: o };
    if (t === "tuple") return { label: "punto", schema: o };
    if (t === "object") return { label: Object.keys(shapeOf(o)).join(" + "), schema: o };
    return { label: `variante ${i + 1}`, schema: o };
  });
}

export const discriminatorOf = (s: Schema): string | undefined =>
  defOf(s).discriminator as string | undefined;

/** Indice della variante a cui appartiene `value` (la più somigliante se nessuna combacia). */
export function matchUnion(s: Schema, value: unknown): number {
  const options = unionOptions(s);
  const disc = discriminatorOf(s);
  if (disc && value && typeof value === "object") {
    const tag = (value as Record<string, unknown>)[disc];
    const i = options.findIndex((o) => o.label === String(tag));
    if (i >= 0) return i;
  }
  let best = 0;
  let bestScore = -1;
  options.forEach((o, i) => {
    const t = typeOf(o.schema);
    let score = 0;
    if (t === "number") score = typeof value === "number" ? 100 : 0;
    else if (t === "tuple") score = Array.isArray(value) ? 100 : 0;
    else if (t === "object" && value && typeof value === "object" && !Array.isArray(value)) {
      const keys = Object.keys(shapeOf(o.schema));
      const present = Object.keys(value);
      score =
        present.filter((k) => keys.includes(k)).length -
        present.filter((k) => !keys.includes(k)).length;
      score += 10;
    }
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/** Valore iniziale valido per lo schema (solo i campi obbligatori degli oggetti). */
export function defaultFor(s: Schema, key?: string): unknown {
  const { schema, optional, nullable } = unwrap(s);
  if (optional) return undefined;
  if (nullable) return null;
  switch (typeOf(schema)) {
    case "number": {
      const info = numberInfo(schema);
      let n = 0;
      if (info.min !== null && Number.isFinite(info.min)) {
        n = info.minInclusive ? info.min : info.int ? info.min + 1 : info.min + 1;
      }
      if (info.max !== null && Number.isFinite(info.max) && n > info.max) n = info.max;
      return n;
    }
    case "string": {
      const format = stringFormat(schema);
      // Gli id (e i riferimenti) devono essere snake_case: l'editor li fa poi scegliere.
      if (format === "regex") return key === "id" ? "nuovo" : "da_scegliere";
      if (format === "date") return new Date().toISOString().slice(0, 10);
      return checksOf(schema).some((c) => c.check === "min_length") ? "nuovo" : "";
    }
    case "boolean":
      return false;
    case "enum":
      return enumValues(schema)[0];
    case "literal":
      return literalValue(schema);
    case "tuple": {
      const items = itemsOf(schema);
      // Versori non nulli per evitare vettori zero [0,0] / [0,0,0] che producono geometrie degeneri.
      if (items.length === 2 && key === "direction") return [0, 1];
      if (items.length === 3 && (key === "u_axis" || key === "rack_direction")) return [0, 1, 0];
      if (items.length === 3 && (key === "axis" || key === "normal")) return [0, 0, 1];
      return items.map((item) => defaultFor(item));
    }
    case "array": {
      const min = checksOf(schema).find((c) => c.check === "min_length")?.minimum ?? 0;
      return Array.from({ length: min }, () => defaultFor(elementOf(schema)));
    }
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(shapeOf(schema))) {
        const value = defaultFor(v, k);
        if (value !== undefined) out[k] = value;
      }
      if (out.kind === "radial_cam") {
        out.base_radius = 12;
        out.phases = [{ from_deg: 0, to_deg: 360, law: "dwell", to_lift: 0 }];
      }
      return out;
    }
    case "union":
      return defaultFor(unionOptions(schema)[0]?.schema as Schema);
    default:
      return null;
  }
}

const ROOT = Automa as unknown as Schema;

/** Schema di una sezione del documento (`["meta"]`) o di un elemento di un elenco (`["shafts", 0]`). */
export function schemaAt(path: readonly unknown[]): Schema | null {
  const section = shapeOf(ROOT)[path[0] as string];
  if (!section) return null;
  if (path.length === 1) return section;
  const inner = unwrap(section).schema;
  return typeOf(inner) === "array" ? elementOf(inner) : null;
}

/** Schema degli elementi di un elenco del documento, `null` se la sezione non è un elenco. */
export const sectionItemSchema = (section: string): Schema | null => schemaAt([section, 0]);

/** Unisce i campi comuni quando si cambia variante (es. tipo di meccanismo). */
export function switchVariant(old: unknown, schema: Schema): unknown {
  const next = defaultFor(schema);
  if (!next || typeof next !== "object" || Array.isArray(next)) return next;
  if (!old || typeof old !== "object" || Array.isArray(old)) return next;
  const shape = shapeOf(schema);
  const disc = discriminatorOf(schema);
  const out = { ...(next as Record<string, unknown>) };
  for (const [k, v] of Object.entries(old as Record<string, unknown>)) {
    const field = shape[k];
    // Solo i campi che valgono anche nella nuova variante (es. `size` 3D ≠ 2D).
    if (field && k !== disc && typeOf(field) !== "literal" && fits(field, v)) out[k] = v;
  }
  return out;
}
