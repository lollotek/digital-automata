/**
 * Campo del form generato dallo schema Zod: sceglie il controllo dal tipo (numero,
 * testo, riferimento, enum, vettore, elenco, oggetto, unione) e scende ricorsivamente.
 * Ogni modifica passa da `onEdit(percorso, valore)`: un passo di undo.
 */
import type { Diagnostic } from "@da/core";
import { cn } from "cn";
import { Copy, Plus, Trash2, X } from "lucide-react";
import { type ReactNode, useId } from "react";
import { NumberField } from "@/components/NumberField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ProjectDoc } from "../project/io";
import { formatPath, type Path } from "../project/paths";
import {
  defaultFor,
  discriminatorOf,
  elementOf,
  enumValues,
  itemsOf,
  literalValue,
  matchUnion,
  numberInfo,
  numberInRange,
  type Schema,
  shapeOf,
  switchVariant,
  typeOf,
  unionOptions,
  unwrap,
} from "../project/schemaForm";
import { idsIn, uniqueId } from "../project/store";
import { componentLabels, KIND_LABELS, labelFor, referenceOptions } from "./labels";

export interface FieldContext {
  doc: ProjectDoc;
  onEdit: (path: Path, value: unknown) => void;
  /** Diagnostica per percorso (`"mechanisms[1].crank"`). */
  issues: ReadonlyMap<string, Diagnostic[]>;
}

interface FieldProps {
  ctx: FieldContext;
  schema: Schema;
  value: unknown;
  path: Path;
  fieldKey: string;
  /** Oggetto che contiene il campo (per i membri, che dipendono dal meccanismo scelto). */
  parent?: unknown;
}

const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive";

function FieldIssues({ list, className }: { list: Diagnostic[] | undefined; className?: string }) {
  if (!list?.length) return null;
  return (
    <ul className={cn("grid gap-0.5", className)}>
      {list.map((d) => (
        <li
          key={`${d.code}-${d.message}`}
          className={d.severity === "error" ? "text-xs text-alarm" : "text-xs text-amber-700"}
        >
          {d.message}
        </li>
      ))}
    </ul>
  );
}

function Row({
  label,
  htmlFor,
  fieldKey,
  issues,
  onRemove,
  children,
}: {
  label: string;
  htmlFor?: string;
  fieldKey: string;
  issues?: Diagnostic[];
  onRemove?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-x-2 gap-y-1">
      <div className="flex min-w-0 items-center gap-1">
        <label htmlFor={htmlFor} title={fieldKey} className="truncate text-sm text-ink-soft">
          {label}
        </label>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-0.5 text-ink-soft hover:text-alarm"
            title={`Togli ${label.toLowerCase()}`}
            aria-label={`Togli ${label.toLowerCase()}`}
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      <div className="min-w-0">{children}</div>
      <FieldIssues list={issues} className="col-span-2" />
    </div>
  );
}

function TextField({
  id,
  value,
  onCommit,
  invalid,
}: {
  id: string;
  value: string;
  onCommit: (v: string) => void;
  invalid: boolean;
}) {
  return (
    <Input
      id={id}
      key={value}
      defaultValue={value}
      aria-invalid={invalid || undefined}
      onBlur={(e) => {
        if (e.target.value !== value) onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Copia di un elemento di elenco con un `id` non ancora usato nell'elenco (se ne ha uno). */
function withFreshId(item: unknown, list: readonly unknown[]): unknown {
  const copy = structuredClone(item);
  if (copy && typeof copy === "object" && typeof (copy as { id?: unknown }).id === "string") {
    const c = copy as { id: string };
    c.id = uniqueId(c.id, idsIn(list));
  }
  return copy;
}

export function SchemaField({ ctx, schema: raw, value, path, fieldKey, parent }: FieldProps) {
  const id = useId();
  const { schema, optional, nullable } = unwrap(raw);
  const key = formatPath(path);
  const issues = ctx.issues.get(key);
  const invalid = issues?.some((d) => d.severity === "error") ?? false;
  const label = labelFor(fieldKey);
  const edit = (v: unknown) => ctx.onEdit(path, v);

  if ((optional && value === undefined) || (nullable && value === null)) {
    return (
      <Row label={label} fieldKey={fieldKey} issues={issues}>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          aria-label={`Aggiungi ${label.toLowerCase()}`}
          onClick={() => edit(defaultFor(schema, fieldKey))}
        >
          <Plus className="size-3" />
          Aggiungi
        </Button>
      </Row>
    );
  }
  const onRemove = optional ? () => edit(undefined) : nullable ? () => edit(null) : undefined;

  switch (typeOf(schema)) {
    case "number": {
      const info = numberInfo(schema);
      return (
        <Row label={label} htmlFor={id} fieldKey={fieldKey} issues={issues} onRemove={onRemove}>
          <NumberField
            id={id}
            value={typeof value === "number" ? value : undefined}
            isValid={(n) => numberInRange(info, n)}
            invalid={invalid}
            onCommit={edit}
            data-path={key}
          />
        </Row>
      );
    }
    case "string": {
      const text = typeof value === "string" ? value : "";
      const options = referenceOptions(ctx.doc, fieldKey, parent);
      return (
        <Row label={label} htmlFor={id} fieldKey={fieldKey} issues={issues} onRemove={onRemove}>
          {options ? (
            <select
              id={id}
              className={selectClass}
              value={text}
              aria-invalid={invalid || undefined}
              onChange={(e) => edit(e.target.value)}
              data-path={key}
            >
              {!options.includes(text) && <option value={text}>{text || "—"} (mancante)</option>}
              {options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <TextField id={id} value={text} onCommit={edit} invalid={invalid} />
          )}
        </Row>
      );
    }
    case "boolean":
      return (
        <Row label={label} htmlFor={id} fieldKey={fieldKey} issues={issues} onRemove={onRemove}>
          <input
            id={id}
            type="checkbox"
            className="size-4 accent-highlight"
            checked={value === true}
            onChange={(e) => edit(e.target.checked)}
            data-path={key}
          />
        </Row>
      );
    case "enum":
      return (
        <Row label={label} htmlFor={id} fieldKey={fieldKey} issues={issues} onRemove={onRemove}>
          <select
            id={id}
            className={selectClass}
            value={String(value ?? "")}
            aria-invalid={invalid || undefined}
            onChange={(e) => edit(e.target.value)}
            data-path={key}
          >
            {enumValues(schema).map((o) => (
              <option key={o} value={o}>
                {KIND_LABELS[o] ? `${o} · ${KIND_LABELS[o]}` : o}
              </option>
            ))}
          </select>
        </Row>
      );
    case "literal":
      return (
        <Row label={label} fieldKey={fieldKey} issues={issues}>
          <span className="text-sm text-ink">{String(literalValue(schema))}</span>
        </Row>
      );
    case "tuple": {
      const items = itemsOf(schema);
      const arr = Array.isArray(value) ? value : [];
      const names = componentLabels(fieldKey, items.length);
      return (
        <div className="grid gap-1">
          <div className="flex items-center gap-1">
            <span title={fieldKey} className="text-sm text-ink-soft">
              {label}
            </span>
            {onRemove && (
              <button
                type="button"
                onClick={onRemove}
                className="rounded p-0.5 text-ink-soft hover:text-alarm"
                aria-label={`Togli ${label.toLowerCase()}`}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
          >
            {items.map((item, i) => {
              const info = numberInfo(unwrap(item).schema);
              const itemKey = formatPath([...path, i]);
              return (
                <div key={itemKey} className="flex items-center gap-1 text-xs text-ink-soft">
                  <span className="w-6 shrink-0 text-right">{names[i]}</span>
                  <NumberField
                    aria-label={`${label} ${names[i]}`}
                    value={typeof arr[i] === "number" ? (arr[i] as number) : undefined}
                    isValid={(n) => numberInRange(info, n)}
                    invalid={invalid || (ctx.issues.get(itemKey)?.length ?? 0) > 0}
                    onCommit={(n) => {
                      const next = items.map((it, j) => (j === i ? n : (arr[j] ?? defaultFor(it))));
                      edit(next);
                    }}
                    data-path={itemKey}
                  />
                </div>
              );
            })}
          </div>
          <FieldIssues list={issues} />
        </div>
      );
    }
    case "array": {
      const element = elementOf(schema);
      const arr = Array.isArray(value) ? value : [];
      if (typeOf(unwrap(element).schema) === "enum") {
        const all = enumValues(unwrap(element).schema);
        return (
          <Row label={label} fieldKey={fieldKey} issues={issues} onRemove={onRemove}>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {all.map((o) => (
                <label key={o} className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    className="accent-highlight"
                    checked={arr.includes(o)}
                    onChange={(e) =>
                      edit(
                        e.target.checked
                          ? all.filter((x) => x === o || arr.includes(x))
                          : arr.filter((x) => x !== o),
                      )
                    }
                  />
                  {o}
                </label>
              ))}
            </div>
          </Row>
        );
      }
      return (
        <fieldset className="grid gap-2 rounded-md border border-rule p-2">
          <legend
            title={fieldKey}
            className="flex items-center gap-1 px-1 text-sm font-medium text-ink"
          >
            {label}
            {onRemove && (
              <button
                type="button"
                onClick={onRemove}
                className="rounded p-0.5 text-ink-soft hover:text-alarm"
                aria-label={`Togli ${label.toLowerCase()}`}
              >
                <X className="size-3" />
              </button>
            )}
          </legend>
          <FieldIssues list={issues} />
          {arr.map((item, i) => {
            const itemPath = [...path, i];
            return (
              <div
                key={formatPath(itemPath)}
                className="grid gap-2 border-t border-rule pt-2 first:border-t-0 first:pt-0"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs text-ink-soft">#{i + 1}</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className="rounded p-1 text-ink-soft hover:text-ink"
                      title="Duplica"
                      aria-label={`Duplica ${label.toLowerCase()} ${i + 1}`}
                      onClick={() =>
                        edit([...arr.slice(0, i + 1), withFreshId(item, arr), ...arr.slice(i + 1)])
                      }
                    >
                      <Copy className="size-3" />
                    </button>
                    <button
                      type="button"
                      className="rounded p-1 text-ink-soft hover:text-alarm"
                      title="Elimina"
                      aria-label={`Elimina ${label.toLowerCase()} ${i + 1}`}
                      onClick={() => edit(arr.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
                <SchemaField
                  ctx={ctx}
                  schema={element}
                  value={item}
                  path={itemPath}
                  fieldKey={`${fieldKey}_item`}
                  parent={value}
                />
              </div>
            );
          })}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 justify-self-start px-2 text-xs"
            onClick={() =>
              edit([
                ...arr,
                arr.length ? withFreshId(arr[arr.length - 1], arr) : defaultFor(element),
              ])
            }
          >
            <Plus className="size-3" />
            Aggiungi
          </Button>
        </fieldset>
      );
    }
    case "object":
      return (
        <ObjectFields
          ctx={ctx}
          schema={schema}
          value={value}
          path={path}
          fieldKey={fieldKey}
          onRemove={onRemove}
          nested={path.length > 2}
        />
      );
    case "union": {
      const options = unionOptions(schema);
      const index = matchUnion(schema, value);
      const chosen = options[index] as (typeof options)[number];
      const disc = discriminatorOf(schema);
      return (
        <div className="grid gap-2">
          <Row
            label={disc ? labelFor(disc) : `${label} (forma)`}
            htmlFor={id}
            fieldKey={disc ?? fieldKey}
            onRemove={onRemove}
          >
            <select
              id={id}
              className={selectClass}
              value={String(index)}
              onChange={(e) => {
                const option = options[Number(e.target.value)];
                if (option) edit(switchVariant(value, option.schema));
              }}
              data-path={disc ? formatPath([...path, disc]) : key}
            >
              {options.map((o, i) => (
                <option key={o.label} value={i}>
                  {KIND_LABELS[o.label] ? `${o.label} · ${KIND_LABELS[o.label]}` : o.label}
                </option>
              ))}
            </select>
          </Row>
          <SchemaField
            ctx={ctx}
            schema={chosen.schema}
            value={value}
            path={path}
            fieldKey={fieldKey}
            parent={parent}
          />
        </div>
      );
    }
    default:
      return null;
  }
}

function ObjectFields({
  ctx,
  schema,
  value,
  path,
  fieldKey,
  onRemove,
  nested,
}: {
  ctx: FieldContext;
  schema: Schema;
  value: unknown;
  path: Path;
  fieldKey: string;
  onRemove: (() => void) | undefined;
  nested: boolean;
}) {
  const obj = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const issues = ctx.issues.get(formatPath(path));
  const fields = Object.entries(shapeOf(schema))
    // Il discriminante si sceglie dal selettore della variante.
    .filter(([, s]) => typeOf(unwrap(s).schema) !== "literal")
    .map(([k, s]) => (
      <SchemaField
        key={k}
        ctx={ctx}
        schema={s}
        value={obj[k]}
        path={[...path, k]}
        fieldKey={k}
        parent={obj}
      />
    ));
  if (!nested || fieldKey.endsWith("_item")) {
    // La diagnostica dell'elemento intero la mostra l'editor in alto.
    return (
      <div className="grid gap-2">
        {!nested && onRemove && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 justify-self-end px-2 text-xs text-ink-soft hover:text-alarm"
            onClick={onRemove}
            aria-label={`Togli ${labelFor(fieldKey).toLowerCase()}`}
          >
            <X className="size-3" />
            Togli sezione
          </Button>
        )}
        {nested && <FieldIssues list={issues} />}
        {fields}
      </div>
    );
  }
  return (
    <fieldset className="grid gap-2 rounded-md border border-rule p-2">
      <legend
        title={fieldKey}
        className="flex items-center gap-1 px-1 text-sm font-medium text-ink"
      >
        {labelFor(fieldKey)}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-0.5 text-ink-soft hover:text-alarm"
            aria-label={`Togli ${labelFor(fieldKey).toLowerCase()}`}
          >
            <X className="size-3" />
          </button>
        )}
      </legend>
      <FieldIssues list={issues} />
      {fields}
    </fieldset>
  );
}
