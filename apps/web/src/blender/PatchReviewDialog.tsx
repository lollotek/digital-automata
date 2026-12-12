/**
 * Dialogo di revisione e applicazione proposte `automa.patch.json` da Blender (M9, D009, D018).
 *
 * Consente di:
 * - caricare un file `.patch.json` (RFC 6902 envelope o array);
 * - ispezionare ogni operazione proposta (prima → dopo, categoria, JSON Pointer) con checkbox;
 * - vedere in tempo reale l'impatto su schema, diagnostica cinematica e collisioni M4;
 * - applicare in tutto o in parte le modifiche selezionate in un solo passo di undo atomico.
 */
import {
  type AutomaPatchFile,
  defaultSelectedPatchOpIds,
  isAllowedPatchPath,
  type PatchCategory,
  type ProjectReport,
  parseAutomaPatch,
  previewAutomaPatch,
} from "@da/core";
import { AlertTriangle, CheckCircle2, FileDiff, ShieldAlert, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { ProjectDoc } from "../project/io";
import { useProject } from "../project/store";

const CATEGORY_LABELS: Record<PatchCategory, string> = {
  exit_port: "Apertura",
  safe_zone: "Zona sicura",
  forbidden_zone: "Zona vietata",
  shaft_axis: "Albero",
  ground_pivot: "Perno fisso",
  attach_frame: "Attacco parte",
  part: "Parte",
  other: "Altro",
};

function formatCompactValue(v: unknown): string {
  if (v === undefined) return "—";
  if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
  if (Array.isArray(v)) {
    if (v.length <= 4 && v.every((x) => typeof x === "number")) {
      return `[${v.map((x) => Math.round((x as number) * 1000) / 1000).join(", ")}]`;
    }
    return `[${v.length} elementi]`;
  }
  if (typeof v === "object" && v !== null) {
    const rec = v as Record<string, unknown>;
    if (typeof rec.id === "string") return `{ id: "${rec.id}", … }`;
    return "{ … }";
  }
  return JSON.stringify(v);
}

export function PatchReviewDialog({ report }: { report: ProjectReport }) {
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState<AutomaPatchFile | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmRisky, setConfirmRisky] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceDoc = useProject((s) => s.replaceDoc);

  const loadPatchText = (text: string, name: string) => {
    setFileName(name);
    setParseError(null);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      setPatch(null);
      setParseError(`JSON non valido: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const parsed = parseAutomaPatch(raw);
    if (!parsed.ok) {
      setPatch(null);
      setParseError(parsed.error);
      return;
    }
    setPatch(parsed.patch);
    const initial = report.data
      ? defaultSelectedPatchOpIds(report.data, parsed.patch)
      : new Set(
          parsed.patch.operations.filter((o) => isAllowedPatchPath(o.path, o.op)).map((o) => o.id),
        );
    setSelectedIds(initial);
    setConfirmRisky(false);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    loadPatchText(text, file.name);
  };

  const preview = useMemo(() => {
    if (!patch || !report.data) return null;
    return previewAutomaPatch(report.data, patch, selectedIds, report);
  }, [patch, report, selectedIds]);

  const toggleOp = (id: string) => {
    setConfirmRisky(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllAllowed = () => {
    if (!patch) return;
    setConfirmRisky(false);
    setSelectedIds(
      new Set(patch.operations.filter((o) => isAllowedPatchPath(o.path, o.op)).map((o) => o.id)),
    );
  };

  const deselectAll = () => {
    setConfirmRisky(false);
    setSelectedIds(new Set());
  };

  const hasRiskyImpact = Boolean(
    preview && (!preview.validProject || preview.addedCollisions.length > 0),
  );

  const handleApply = () => {
    if (!preview?.patchedDoc || preview.appliedCount === 0) return;
    if (hasRiskyImpact && !confirmRisky) {
      setConfirmRisky(true);
      return;
    }
    replaceDoc(preview.patchedDoc as unknown as ProjectDoc);
    setOpen(false);
    setPatch(null);
    setFileName(null);
    setParseError(null);
    setConfirmRisky(false);
  };

  const canApply = Boolean(preview?.validSchema && preview.patchedDoc && preview.appliedCount > 0);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="xs"
          variant="outline"
          className="shrink-0 whitespace-nowrap"
          disabled={!report.data}
          title="Importa una proposta di modifica automa.patch.json da Blender (D009)"
          data-testid="open-patch-review"
        >
          <FileDiff className="size-3.5" />
          Patch
        </Button>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden"
        data-testid="patch-review-dialog"
      >
        <DialogHeader>
          <DialogTitle>Proposta di modifica da Blender (automa.patch.json)</DialogTitle>
          <DialogDescription>
            Verifica le modifiche proposte, scegli quali accettare e controlla l'impatto su
            cinematica e collisioni prima di applicarle (annullabili con Ctrl+Z).
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2 border-b border-rule pb-3">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.patch.json"
              className="hidden"
              onChange={(e) => void handleFileChange(e)}
              data-testid="patch-file-input"
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              data-testid="patch-choose-file"
            >
              <Upload className="size-3.5" />
              Scegli file .patch.json
            </Button>
            {fileName && (
              <span className="text-xs text-ink-soft" data-testid="patch-file-name">
                {fileName}
              </span>
            )}
          </div>
          {patch && (
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={selectAllAllowed}>
                Tutte
              </Button>
              <Button size="xs" variant="ghost" onClick={deselectAll}>
                Nessuna
              </Button>
            </div>
          )}
        </div>

        {parseError && (
          <div
            role="alert"
            className="rounded border border-alarm/40 bg-alarm/10 p-2 text-xs text-alarm"
            data-testid="patch-parse-error"
          >
            {parseError}
          </div>
        )}

        {preview && patch && (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-1">
            {/* Banner di impatto live */}
            <div
              className="grid grid-cols-3 gap-2 rounded border border-rule bg-muted/40 p-2 text-xs"
              data-testid="patch-impact-summary"
            >
              <div className="flex items-center gap-1.5">
                {preview.validSchema ? (
                  <CheckCircle2 className="size-4 text-emerald-600" />
                ) : (
                  <ShieldAlert className="size-4 text-alarm" />
                )}
                <span>
                  Schema: <strong>{preview.validSchema ? "valido" : "errore"}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {preview.addedCollisions.length > 0 ? (
                  <AlertTriangle className="size-4 text-amber-600" />
                ) : (
                  <CheckCircle2 className="size-4 text-emerald-600" />
                )}
                <span>
                  Collisioni: <strong>+{preview.addedCollisions.length}</strong> /{" "}
                  <strong>-{preview.resolvedCollisions.length}</strong>
                </span>
              </div>
              <div>
                Applicate: <strong>{preview.appliedCount}</strong> / {patch.operations.length}
                {preview.conflictCount > 0 && (
                  <span
                    className="ml-1 font-medium text-amber-700"
                    data-testid="patch-conflict-count"
                  >
                    ({preview.conflictCount} conflitti)
                  </span>
                )}
                {preview.rejectedCount > 0 && (
                  <span className="ml-1 text-alarm">({preview.rejectedCount} rifiutate)</span>
                )}
              </div>
            </div>

            {patch.project_name && report.data && patch.project_name !== report.data.meta.name && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700">
                Attenzione: la patch proviene dal progetto <code>{patch.project_name}</code>,
                diverso dal progetto aperto <code>{report.data.meta.name}</code>.
              </div>
            )}

            {patch.base_schema_version &&
              report.data &&
              patch.base_schema_version !== report.data.schema_version && (
                <div
                  className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700"
                  data-testid="patch-schema-warning"
                >
                  Attenzione: la patch è stata generata su schema{" "}
                  <code>{patch.base_schema_version}</code>, mentre il progetto aperto usa{" "}
                  <code>{report.data.schema_version}</code>.
                </div>
              )}

            {patch.warnings.length > 0 && (
              <div
                className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-800"
                data-testid="patch-blender-warnings"
              >
                <div className="font-medium">Avvisi dall'addon Blender:</div>
                <ul className="mt-1 list-disc pl-4">
                  {patch.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Lista operazioni con checkbox */}
            <div className="flex flex-col gap-1.5" data-testid="patch-ops-list">
              {preview.ops.map((item) => {
                const disabled = !item.allowed;
                return (
                  <label
                    key={item.op.id}
                    className={`flex cursor-pointer items-start gap-2 rounded border p-2 text-xs ${
                      disabled
                        ? "cursor-not-allowed border-alarm/40 bg-alarm/5 opacity-80"
                        : item.selected
                          ? "border-ink/30 bg-paper"
                          : "border-rule bg-muted/20 opacity-70"
                    }`}
                    data-testid={`patch-op-${item.op.id}`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      disabled={disabled}
                      checked={item.selected}
                      onChange={() => toggleOp(item.op.id)}
                      data-testid={`patch-check-${item.op.id}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase">
                          {CATEGORY_LABELS[item.op.category]}
                        </span>
                        {item.hasConflict && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800">
                            Conflitto
                          </span>
                        )}
                        <span className="font-medium">{item.op.summary}</span>
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-ink-soft">
                        {item.op.op} <code>{item.op.path}</code>
                        {item.op.op !== "add" && (
                          <span>
                            {" "}
                            · {formatCompactValue(item.currentValue)} →{" "}
                            <strong>{formatCompactValue(item.newValue)}</strong>
                          </span>
                        )}
                      </div>
                      {item.conflictMessage && (
                        <div
                          className="mt-1 text-amber-800"
                          data-testid={`patch-conflict-${item.op.id}`}
                        >
                          {item.conflictMessage}
                        </div>
                      )}
                      {item.rejectReason && (
                        <div className="mt-1 text-alarm">{item.rejectReason}</div>
                      )}
                      {item.applyError && (
                        <div className="mt-1 text-alarm">
                          Errore applicazione: {item.applyError}
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            {preview.addedIssues.length > 0 && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                <div className="font-medium text-amber-800">
                  Nuove segnalazioni introdotte ({preview.addedIssues.length}):
                </div>
                <ul className="mt-1 list-disc pl-4 text-amber-900">
                  {preview.addedIssues.slice(0, 6).map((iss) => (
                    <li key={`${iss.code}-${iss.path}-${iss.message}`}>
                      <code>{iss.path}</code>: {iss.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {!patch && !parseError && (
          <p className="py-6 text-center text-xs text-ink-soft">
            Seleziona un file <code>automa.patch.json</code> esportato dall'addon Blender per
            esaminare il diff prima di modificare il progetto.
          </p>
        )}

        {confirmRisky && hasRiskyImpact && (
          <div
            role="alert"
            className="rounded border border-alarm/40 bg-alarm/10 p-2 text-xs text-alarm"
            data-testid="patch-risky-confirm"
          >
            La patch selezionata introduce errori cinematici o nuove collisioni. Clicca di nuovo su{" "}
            <strong>Conferma e applica</strong> per procedere (annullabile con Ctrl+Z).
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-rule pt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setConfirmRisky(false);
              setOpen(false);
            }}
          >
            Annulla
          </Button>
          <Button
            size="sm"
            variant={hasRiskyImpact ? "destructive" : "default"}
            disabled={!canApply}
            onClick={handleApply}
            data-testid="patch-apply"
          >
            {confirmRisky && hasRiskyImpact
              ? `Conferma e applica (${preview?.appliedCount ?? 0})`
              : hasRiskyImpact
                ? `Applica comunque (${preview?.appliedCount ?? 0})`
                : `Applica selezionate (${preview?.appliedCount ?? 0})`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
