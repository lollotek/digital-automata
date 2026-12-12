/**
 * Motore di proposte di modifica `automa.patch.json` (RFC 6902, D009, D018).
 *
 * Modulo TypeScript puro (zero dipendenze DOM/React):
 * - valida l'envelope `patch_version: 1` (o un array JSON Patch RFC 6902 grezzo);
 * - applica una allowlist restrittiva sui percorsi JSON Pointer modificabili da Blender;
 * - applica tutte o una sotto-selezione delle operazioni in modo immutabile;
 * - esegue `analyzeProject` prima e dopo per mostrare diff, diagnostica e collisioni M4.
 */
import type { Automa } from "@da/schema";
import { analyzeProject, type ProjectReport } from "./analyze";
import type { CollisionEventDerived } from "./collisions/analyze";
import type { Diagnostic } from "./diagnostics";

export const PATCH_VERSION = 1;

export type PatchOpKind = "replace" | "add" | "remove";

export type PatchCategory =
  | "exit_port"
  | "safe_zone"
  | "forbidden_zone"
  | "shaft_axis"
  | "ground_pivot"
  | "attach_frame"
  | "part"
  | "other";

export interface AutomaPatchOp {
  readonly id: string;
  readonly op: PatchOpKind;
  readonly path: string;
  readonly value?: unknown;
  readonly old_value?: unknown;
  readonly control_id?: string;
  readonly category: PatchCategory;
  readonly summary: string;
}

export interface AutomaPatchFile {
  readonly patch_version: typeof PATCH_VERSION;
  readonly project_name: string;
  readonly base_schema_version: string | null;
  readonly base_manifest_version: number | null;
  readonly generated_at: string | null;
  readonly source: string;
  readonly operations: readonly AutomaPatchOp[];
  readonly warnings: readonly string[];
}

export type ParsePatchResult = { ok: true; patch: AutomaPatchFile } | { ok: false; error: string };

export interface EvaluatedPatchOp {
  readonly op: AutomaPatchOp;
  readonly allowed: boolean;
  readonly rejectReason: string | null;
  readonly hasConflict: boolean;
  readonly conflictMessage: string | null;
  readonly selected: boolean;
  readonly applied: boolean;
  readonly applyError: string | null;
  readonly currentValue: unknown;
  readonly newValue: unknown;
}

export interface PatchPreview {
  readonly validSchema: boolean;
  readonly validProject: boolean;
  readonly ops: readonly EvaluatedPatchOp[];
  readonly appliedCount: number;
  readonly rejectedCount: number;
  readonly conflictCount: number;
  readonly patchedDoc: Automa | null;
  readonly rawPatchedDoc: Record<string, unknown>;
  readonly beforeReport: ProjectReport;
  readonly afterReport: ProjectReport;
  readonly addedIssues: readonly Diagnostic[];
  readonly resolvedIssues: readonly Diagnostic[];
  readonly addedCollisions: readonly CollisionEventDerived[];
  readonly resolvedCollisions: readonly CollisionEventDerived[];
  readonly periodBeforeDeg: number | null;
  readonly periodAfterDeg: number | null;
}

interface AllowRule {
  pattern: RegExp;
  ops: readonly PatchOpKind[];
  category: PatchCategory;
}

/** Allowlist D009/D018: soli percorsi strutturali modificabili da proposte Blender. */
const ALLOWLIST: readonly AllowRule[] = [
  { pattern: /^\/mount\/safe_zone\/(min|max)$/, ops: ["replace"], category: "safe_zone" },
  {
    pattern: /^\/mount\/forbidden_zones\/(\d+|-)$/,
    ops: ["add", "remove", "replace"],
    category: "forbidden_zone",
  },
  {
    pattern: /^\/mount\/forbidden_zones\/\d+\/box\/(min|max)$/,
    ops: ["replace"],
    category: "forbidden_zone",
  },
  {
    pattern: /^\/mount\/exit_ports\/(\d+|-)$/,
    ops: ["add", "remove", "replace"],
    category: "exit_port",
  },
  {
    pattern: /^\/mount\/exit_ports\/\d+\/(position|axis|radius|length|size)$/,
    ops: ["replace"],
    category: "exit_port",
  },
  { pattern: /^\/shafts\/\d+\/(position|axis)$/, ops: ["replace"], category: "shaft_axis" },
  {
    pattern: /^\/mechanisms\/\d+\/(ground_pivot|lever_pivot)$/,
    ops: ["replace"],
    category: "ground_pivot",
  },
  {
    pattern: /^\/mechanisms\/\d+\/follower\/pivot$/,
    ops: ["replace"],
    category: "ground_pivot",
  },
  { pattern: /^\/parts\/\d+\/proxy\/offset$/, ops: ["replace"], category: "attach_frame" },
  {
    pattern: /^\/parts\/\d+\/blender\/(locked_manual_edits|split|role)$/,
    ops: ["replace"],
    category: "part",
  },
  { pattern: /^\/parts\/-$/, ops: ["add"], category: "part" },
];

export function matchAllowlist(path: string, op: PatchOpKind): AllowRule | null {
  for (const rule of ALLOWLIST) {
    if (rule.pattern.test(path) && rule.ops.includes(op)) return rule;
  }
  return null;
}

export function isAllowedPatchPath(path: string, op: PatchOpKind): boolean {
  return matchAllowlist(path, op) !== null;
}

export function inferPatchCategory(path: string): PatchCategory {
  for (const rule of ALLOWLIST) {
    if (rule.pattern.test(path)) return rule.category;
  }
  return "other";
}

/** Decodifica un JSON Pointer RFC 6901 in segmenti. */
export function decodeJsonPointer(pointer: string): string[] | null {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) return null;
  return pointer
    .slice(1)
    .split("/")
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** Legge il valore corrente a un JSON Pointer RFC 6901 (`undefined` se assente). */
export function getByJsonPointer(root: unknown, pointer: string): unknown {
  const tokens = decodeJsonPointer(pointer);
  if (!tokens) return undefined;
  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (tok === "-") return undefined;
      const idx = Number(tok);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[tok];
    }
  }
  return cur;
}

function applySingleOpMut(root: Record<string, unknown>, op: AutomaPatchOp): string | null {
  const tokens = decodeJsonPointer(op.path);
  if (!tokens || tokens.length === 0) return `JSON Pointer non valido: "${op.path}"`;

  let parent: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i] as string;
    if (parent === null || parent === undefined || typeof parent !== "object") {
      return `Percorso inesistente prima di "${tok}" in "${op.path}"`;
    }
    if (Array.isArray(parent)) {
      const idx = Number(tok);
      if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
        return `Indice fuori intervallo "${tok}" in "${op.path}"`;
      }
      parent = parent[idx];
    } else {
      parent = (parent as Record<string, unknown>)[tok];
    }
  }

  if (parent === null || parent === undefined || typeof parent !== "object") {
    return `Contenitore inesistente per "${op.path}"`;
  }

  const last = tokens[tokens.length - 1] as string;
  if (Array.isArray(parent)) {
    if (op.op === "add") {
      if (last === "-") {
        parent.push(structuredClone(op.value));
        return null;
      }
      const idx = Number(last);
      if (!Number.isInteger(idx) || idx < 0 || idx > parent.length) {
        return `Indice di inserimento non valido "${last}" in "${op.path}"`;
      }
      parent.splice(idx, 0, structuredClone(op.value));
      return null;
    }
    const idx = Number(last);
    if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
      return `Indice fuori intervallo "${last}" in "${op.path}"`;
    }
    if (op.op === "replace") {
      parent[idx] = structuredClone(op.value);
      return null;
    }
    if (op.op === "remove") {
      parent.splice(idx, 1);
      return null;
    }
  } else {
    const obj = parent as Record<string, unknown>;
    if (op.op === "add") {
      obj[last] = structuredClone(op.value);
      return null;
    }
    if (op.op === "replace") {
      if (!(last in obj)) return `Campo inesistente "${last}" in "${op.path}"`;
      obj[last] = structuredClone(op.value);
      return null;
    }
    if (op.op === "remove") {
      if (!(last in obj)) return `Campo inesistente "${last}" in "${op.path}"`;
      delete obj[last];
      return null;
    }
  }
  return `Operazione non supportata: ${op.op}`;
}

const VALID_OPS = new Set<string>(["replace", "add", "remove"]);
const VALID_CATEGORIES = new Set<string>([
  "exit_port",
  "safe_zone",
  "forbidden_zone",
  "shaft_axis",
  "ground_pivot",
  "attach_frame",
  "part",
  "other",
]);

function normalizeOp(raw: unknown, index: number): AutomaPatchOp | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return `Operazione #${index}: deve essere un oggetto JSON`;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.op !== "string" || !VALID_OPS.has(r.op)) {
    return `Operazione #${index}: campo "op" non valido (${String(r.op)})`;
  }
  const op = r.op as PatchOpKind;
  if (typeof r.path !== "string" || !r.path.startsWith("/")) {
    return `Operazione #${index}: campo "path" deve iniziare con "/"`;
  }
  if ((op === "replace" || op === "add") && !("value" in r)) {
    return `Operazione #${index}: campo "value" obbligatorio per "${op}"`;
  }
  const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : `op_${index}`;
  const category =
    typeof r.category === "string" && VALID_CATEGORIES.has(r.category)
      ? (r.category as PatchCategory)
      : inferPatchCategory(r.path);
  const summary =
    typeof r.summary === "string" && r.summary.trim() ? r.summary.trim() : `${op} ${r.path}`;

  return {
    id,
    op,
    path: r.path,
    ...(op !== "remove" ? { value: r.value } : {}),
    ...("old_value" in r ? { old_value: r.old_value } : {}),
    ...(typeof r.control_id === "string" ? { control_id: r.control_id } : {}),
    category,
    summary,
  };
}

/**
 * Valida e normalizza un file `automa.patch.json` (envelope `patch_version: 1` oppure array
 * JSON Patch RFC 6902 grezzo).
 */
export function parseAutomaPatch(raw: unknown): ParsePatchResult {
  if (Array.isArray(raw)) {
    const operations: AutomaPatchOp[] = [];
    for (let i = 0; i < raw.length; i++) {
      const n = normalizeOp(raw[i], i);
      if (typeof n === "string") return { ok: false, error: n };
      operations.push(n);
    }
    return {
      ok: true,
      patch: {
        patch_version: PATCH_VERSION,
        project_name: "",
        base_schema_version: null,
        base_manifest_version: null,
        generated_at: null,
        source: "rfc6902_array",
        operations,
        warnings: [],
      },
    };
  }

  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Il file patch deve essere un oggetto JSON o un array RFC 6902." };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.patch_version !== PATCH_VERSION) {
    return {
      ok: false,
      error: `patch_version non supportata: ${String(obj.patch_version)} (attesa ${PATCH_VERSION}).`,
    };
  }
  if (!Array.isArray(obj.operations)) {
    return { ok: false, error: 'Campo "operations" mancante o non è una lista.' };
  }

  const operations: AutomaPatchOp[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < obj.operations.length; i++) {
    const n = normalizeOp(obj.operations[i], i);
    if (typeof n === "string") return { ok: false, error: n };
    const uniqueId = seenIds.has(n.id) ? `${n.id}_${i}` : n.id;
    seenIds.add(uniqueId);
    operations.push(uniqueId === n.id ? n : { ...n, id: uniqueId });
  }

  return {
    ok: true,
    patch: {
      patch_version: PATCH_VERSION,
      project_name: typeof obj.project_name === "string" ? obj.project_name : "",
      base_schema_version:
        typeof obj.base_schema_version === "string" ? obj.base_schema_version : null,
      base_manifest_version:
        typeof obj.base_manifest_version === "number" ? obj.base_manifest_version : null,
      generated_at: typeof obj.generated_at === "string" ? obj.generated_at : null,
      source: typeof obj.source === "string" ? obj.source : "blender_bridge",
      operations,
      warnings: Array.isArray(obj.warnings)
        ? obj.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
        : [],
    },
  };
}

function diagnosticKey(d: Diagnostic): string {
  return `${d.severity}|${d.code}|${d.path}|${d.message}`;
}

function collisionKey(c: CollisionEventDerived): string {
  return `${c.code}|${c.target_id}|${c.other_id ?? ""}`;
}

/** Confronto strutturale tollerante a piccoli arrotondamenti numerici (`eps = 1e-3`). */
export function patchValuesEqual(a: unknown, b: unknown, eps = 1e-3): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!patchValuesEqual(a[i], b[i], eps)) return false;
    }
    return true;
  }
  if (
    a !== null &&
    b !== null &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.hasOwn(b, k)) return false;
      if (
        !patchValuesEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], eps)
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function normalizeVec3(v: unknown): [number, number, number] | null {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    !v.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    return null;
  }
  const len = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
  if (len < 1e-9) return null;
  return [(v[0] as number) / len, (v[1] as number) / len, (v[2] as number) / len];
}

function patchFieldMatchesOldValue(
  path: string,
  currentValue: unknown,
  oldValue: unknown,
): boolean {
  if (path.endsWith("/axis")) {
    const na = normalizeVec3(currentValue);
    const nb = normalizeVec3(oldValue);
    if (na && nb) return patchValuesEqual(na, nb);
  }
  return patchValuesEqual(currentValue, oldValue);
}

function formatPatchValueShort(v: unknown): string {
  if (v === undefined) return "assente";
  return JSON.stringify(v);
}

/**
 * Calcola gli ID delle operazioni selezionate di default: tutte quelle ammesse
 * dall'allowlist che NON presentano conflitto tra `old_value` e il valore corrente.
 */
export function defaultSelectedPatchOpIds(doc: Automa, patch: AutomaPatchFile): Set<string> {
  const out = new Set<string>();
  for (const op of patch.operations) {
    if (!isAllowedPatchPath(op.path, op.op)) continue;
    const currentValue = getByJsonPointer(doc, op.path);
    const hasConflict =
      op.old_value !== undefined && !patchFieldMatchesOldValue(op.path, currentValue, op.old_value);
    if (!hasConflict) out.add(op.id);
  }
  return out;
}

/**
 * Applica in modo immutabile le operazioni selezionate e consentite dall'allowlist,
 * restituendo il documento risultante e l'esito per singola operazione.
 *
 * Se `selectedOpIds` è omesso, le operazioni con conflitto (`currentValue !== old_value`)
 * restano deselezionate di default per evitare di sovrascrivere elementi spostati/riordinati.
 */
export function applyAutomaPatch(
  doc: Automa,
  patch: AutomaPatchFile,
  selectedOpIds?: ReadonlySet<string>,
): {
  rawPatchedDoc: Record<string, unknown>;
  ops: EvaluatedPatchOp[];
  appliedCount: number;
  rejectedCount: number;
  conflictCount: number;
} {
  const clone = structuredClone(doc) as unknown as Record<string, unknown>;
  const evaluated: EvaluatedPatchOp[] = [];
  let appliedCount = 0;
  let rejectedCount = 0;
  let conflictCount = 0;

  for (const op of patch.operations) {
    const allowed = isAllowedPatchPath(op.path, op.op);
    const rejectReason = allowed
      ? null
      : `Percorso "${op.path}" con op "${op.op}" non consentito dall'allowlist D009.`;
    const currentValue = getByJsonPointer(clone, op.path);
    const hasConflict =
      allowed &&
      op.old_value !== undefined &&
      !patchFieldMatchesOldValue(op.path, currentValue, op.old_value);
    const conflictMessage = hasConflict
      ? `Conflitto: valore attuale (${formatPatchValueShort(currentValue)}) diverso da old_value atteso (${formatPatchValueShort(op.old_value)}). Elemento modificato o riordinato dopo l'export.`
      : null;
    if (hasConflict) conflictCount++;

    const selected = selectedOpIds ? allowed && selectedOpIds.has(op.id) : allowed && !hasConflict;

    if (!allowed) {
      rejectedCount++;
      evaluated.push({
        op,
        allowed: false,
        rejectReason,
        hasConflict: false,
        conflictMessage: null,
        selected: false,
        applied: false,
        applyError: null,
        currentValue,
        newValue: op.op === "remove" ? undefined : op.value,
      });
      continue;
    }

    if (!selected) {
      evaluated.push({
        op,
        allowed: true,
        rejectReason: null,
        hasConflict,
        conflictMessage,
        selected: false,
        applied: false,
        applyError: null,
        currentValue,
        newValue: op.op === "remove" ? undefined : op.value,
      });
      continue;
    }

    const err = applySingleOpMut(clone, op);
    if (err) {
      evaluated.push({
        op,
        allowed: true,
        rejectReason: null,
        hasConflict,
        conflictMessage,
        selected: true,
        applied: false,
        applyError: err,
        currentValue,
        newValue: op.op === "remove" ? undefined : op.value,
      });
    } else {
      appliedCount++;
      evaluated.push({
        op,
        allowed: true,
        rejectReason: null,
        hasConflict,
        conflictMessage,
        selected: true,
        applied: true,
        applyError: null,
        currentValue,
        newValue: op.op === "remove" ? undefined : op.value,
      });
    }
  }

  return { rawPatchedDoc: clone, ops: evaluated, appliedCount, rejectedCount, conflictCount };
}

/**
 * Simula l'applicazione della patch su `doc`, validando schema, regole strutturali,
 * cinematica e collisioni M4, e calcolando il diff completo prima/dopo.
 */
export function previewAutomaPatch(
  doc: Automa,
  patch: AutomaPatchFile,
  selectedOpIds?: ReadonlySet<string>,
  beforeReportExisting?: ProjectReport,
): PatchPreview {
  const beforeReport = beforeReportExisting ?? analyzeProject(doc);
  const { rawPatchedDoc, ops, appliedCount, rejectedCount, conflictCount } = applyAutomaPatch(
    doc,
    patch,
    selectedOpIds,
  );
  const afterReport = analyzeProject(rawPatchedDoc);

  const beforeIssueKeys = new Set(beforeReport.issues.map(diagnosticKey));
  const afterIssueKeys = new Set(afterReport.issues.map(diagnosticKey));
  const addedIssues = afterReport.issues.filter((i) => !beforeIssueKeys.has(diagnosticKey(i)));
  const resolvedIssues = beforeReport.issues.filter((i) => !afterIssueKeys.has(diagnosticKey(i)));

  const beforeCols = beforeReport.derived?.collisions?.events ?? [];
  const afterCols = afterReport.derived?.collisions?.events ?? [];
  const beforeColKeys = new Set(beforeCols.map(collisionKey));
  const afterColKeys = new Set(afterCols.map(collisionKey));
  const addedCollisions = afterCols.filter((c) => !beforeColKeys.has(collisionKey(c)));
  const resolvedCollisions = beforeCols.filter((c) => !afterColKeys.has(collisionKey(c)));

  const hasApplyErrors = ops.some((o) => o.applyError !== null);

  return {
    validSchema: afterReport.data !== null && !hasApplyErrors,
    validProject: afterReport.valid && !hasApplyErrors,
    ops,
    appliedCount,
    rejectedCount,
    conflictCount,
    patchedDoc: hasApplyErrors ? null : afterReport.data,
    rawPatchedDoc,
    beforeReport,
    afterReport,
    addedIssues,
    resolvedIssues,
    addedCollisions,
    resolvedCollisions,
    periodBeforeDeg: beforeReport.graph?.machinePeriodDeg ?? null,
    periodAfterDeg: afterReport.graph?.machinePeriodDeg ?? null,
  };
}
