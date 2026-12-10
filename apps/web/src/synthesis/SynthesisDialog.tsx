/**
 * Dialog "Sintesi meccanismo" (M6, docs/spec.md §3.2):
 * descrivi il moto (o scegli un moto esistente del progetto) → confronta i candidati
 * ordinati per semplicità → inserisci il meccanismo nel progetto con undo atomico.
 */
import {
  applySynthesisCandidate,
  type MotionItem,
  type MotionSpec,
  type ProjectReport,
  type SynthesisCandidate,
  type SynthesisResult,
  synthesizeFromProjectMotion,
  synthesizeMotion,
  type V2,
} from "@da/core";
import type { Automa, CamFollower } from "@da/schema";
import { AlertTriangle, CheckCircle2, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ProjectDoc } from "../project/io";
import { useProject } from "../project/store";
import { MotionPreviewSvg } from "./MotionPreviewSvg";
import { PATH_PRESETS, PathSketcher } from "./PathSketcher";

type MotionKind = MotionItem["kind"];
type KeyLaw = "linear" | "hold" | "smooth" | "fast";

interface EditableKey {
  id: string;
  theta_deg: number;
  value: number;
  law: KeyLaw;
}

const DEFAULT_KEYS: EditableKey[] = [
  { id: "k1", theta_deg: 0, value: 0, law: "linear" },
  { id: "k2", theta_deg: 90, value: 0, law: "hold" },
  { id: "k3", theta_deg: 210, value: 8, law: "smooth" },
  { id: "k4", theta_deg: 250, value: 0, law: "fast" },
  { id: "k5", theta_deg: 360, value: 0, law: "hold" },
];

const fmt = (x: number, digits = 2) =>
  (Math.round(x * 10 ** digits) / 10 ** digits).toLocaleString("it-IT", {
    maximumFractionDigits: digits,
  });

function pathPointsToKeys(points: V2[], periodDeg: number): NonNullable<MotionItem["keys"]> {
  if (points.length < 2) return [];
  const closed = [...points, points[0] as V2];
  const n = points.length;
  return closed.map((pt, i) => ({
    theta_deg: Math.round(((periodDeg * i) / n) * 100) / 100,
    value: [pt[0], pt[1]] as [number, number],
    ...(i > 0 ? { law: "linear" as const } : {}),
  }));
}

export function SynthesisDialog({
  report,
  initialMotionId,
  triggerLabel,
  triggerTestId,
}: {
  report: ProjectReport;
  initialMotionId?: string;
  triggerLabel?: string;
  triggerTestId?: string;
}) {
  const { replaceDoc, select } = useProject();
  const doc = report.data;
  const [open, setOpen] = useState(false);

  // Sorgente: "__new__" oppure l'id di un moto esistente in `doc.motions`.
  const [sourceId, setSourceId] = useState<string>(initialMotionId ?? "__new__");
  const [kind, setKind] = useState<MotionKind>("oscillate");
  const [mode, setMode] = useState<"params" | "keys">("params");
  const [shaftId, setShaftId] = useState<string>("");

  // Parametri rapidi
  const [ratio, setRatio] = useState(0.5);
  const [centerDistance, setCenterDistance] = useState<string>("");
  const [amplitude, setAmplitude] = useState(40);
  const [periodDeg, setPeriodDeg] = useState(360);
  const [phaseDeg, setPhaseDeg] = useState(0);
  const [returnRatio, setReturnRatio] = useState(1);
  const [camReturn, setCamReturn] = useState<CamFollower["return"]>("gravity");

  // Chiavi scalari / traiettoria 2D
  const [keys, setKeys] = useState<EditableKey[]>(DEFAULT_KEYS);
  const [pathPoints, setPathPoints] = useState<V2[]>(
    PATH_PRESETS.walk?.points.map((p) => [p[0], p[1]]) ?? [],
  );

  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);

  // Sincronizza default albero / moto all'apertura del dialog.
  useEffect(() => {
    if (!open || !doc) return;
    if (initialMotionId) setSourceId(initialMotionId);
    if (!shaftId || !doc.shafts.some((s) => s.id === shaftId)) {
      setShaftId(doc.timeline.master_shaft_id ?? doc.shafts[0]?.id ?? "");
    }
  }, [open, doc, initialMotionId, shaftId]);

  const currentSpec = useMemo<MotionSpec | null>(() => {
    if (!doc) return null;
    if (sourceId !== "__new__") {
      const mo = doc.motions.find((m) => m.id === sourceId);
      if (!mo) return null;
      return {
        kind: mo.kind,
        ...(mo.keys ? { keys: mo.keys } : {}),
        ...(mo.params ? { params: mo.params } : {}),
      };
    }
    if (kind === "rotate") {
      return { kind: "rotate", params: { ratio } };
    }
    if (kind === "path") {
      return { kind: "path", keys: pathPointsToKeys(pathPoints, periodDeg) };
    }
    if (mode === "keys") {
      const sorted = [...keys].sort((a, b) => a.theta_deg - b.theta_deg);
      return {
        kind,
        keys: sorted.map((k, i) => ({
          theta_deg: k.theta_deg,
          value: k.value,
          ...(i > 0 ? { law: k.law } : {}),
        })),
      };
    }
    return {
      kind,
      params: {
        ...(kind === "oscillate" ? { amplitude_deg: amplitude } : { amplitude_mm: amplitude }),
        period_deg: periodDeg,
        phase_deg: phaseDeg,
        return_ratio: returnRatio,
      },
    };
  }, [
    doc,
    sourceId,
    kind,
    mode,
    ratio,
    amplitude,
    periodDeg,
    phaseDeg,
    returnRatio,
    keys,
    pathPoints,
  ]);

  const result = useMemo<SynthesisResult | null>(() => {
    if (!open || !doc || !currentSpec) return null;
    if (sourceId !== "__new__") {
      return synthesizeFromProjectMotion(doc, sourceId);
    }
    const cdNum = centerDistance.trim() ? Number(centerDistance) : undefined;
    return synthesizeMotion(currentSpec, {
      doc,
      shaftId: shaftId || undefined,
      centerDistance: cdNum && cdNum > 0 ? cdNum : undefined,
      camReturn,
    });
  }, [open, doc, currentSpec, sourceId, shaftId, centerDistance, camReturn]);

  const activeCandidate: SynthesisCandidate | null = useMemo(() => {
    if (!result || result.candidates.length === 0) return null;
    return (
      result.candidates.find((c) => c.id === selectedCandidateId) ?? result.candidates[0] ?? null
    );
  }, [result, selectedCandidateId]);

  if (!doc) return null;

  const handleApply = () => {
    if (!activeCandidate || !currentSpec) return;
    const applied = applySynthesisCandidate(doc as Automa, activeCandidate, currentSpec, {
      existingMotionId: sourceId !== "__new__" ? sourceId : undefined,
      applySuggestedReduction: true,
    });
    replaceDoc(applied.doc as unknown as ProjectDoc);
    if (applied.mechanismId) {
      const idx = applied.doc.mechanisms.findIndex((m) => m.id === applied.mechanismId);
      if (idx >= 0) select(["mechanisms", idx]);
    } else if (applied.transmissionId) {
      const idx = applied.doc.transmissions.findIndex((t) => t.id === applied.transmissionId);
      if (idx >= 0) select(["transmissions", idx]);
    }
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="xs"
          variant="outline"
          title="Sintetizza un meccanismo a partire dal moto desiderato"
          data-testid={triggerTestId ?? "open-synthesis"}
        >
          <Sparkles className="size-3.5" />
          {triggerLabel ?? "Sintesi"}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[88vh] max-w-4xl flex-col gap-3 overflow-hidden"
        data-testid="synthesis-dialog"
      >
        <DialogHeader>
          <DialogTitle>Sintesi semplificata &ldquo;motion-first&rdquo;</DialogTitle>
          <DialogDescription>
            Descrivi il moto desiderato (o scegli un moto del progetto), confronta i candidati dal
            più semplice al più flessibile e inseriscilo nel progetto.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto md:grid-cols-[19rem_1fr]">
          {/* Colonna 1: Descrivi il moto */}
          <div className="flex flex-col gap-3 rounded-md border border-rule p-3">
            <div className="grid gap-1">
              <Label className="text-xs">Sorgente del moto</Label>
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger size="sm" data-testid="synthesis-source">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__new__">Nuovo moto…</SelectItem>
                  {doc.motions.map((m) => (
                    <SelectItem key={m.id} value={m.id} data-testid={`synthesis-source-${m.id}`}>
                      Moto esistente: {m.id} ({m.kind})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {sourceId === "__new__" ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="grid gap-1">
                    <Label className="text-xs">Tipo di moto</Label>
                    <Select value={kind} onValueChange={(v) => setKind(v as MotionKind)}>
                      <SelectTrigger size="sm" data-testid="synthesis-kind">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="oscillate">Oscillazione</SelectItem>
                        <SelectItem value="translate">Traslazione</SelectItem>
                        <SelectItem value="rotate">Rotazione</SelectItem>
                        <SelectItem value="path">Traiettoria 2D</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs">Albero</Label>
                    <Select value={shaftId} onValueChange={setShaftId}>
                      <SelectTrigger size="sm" data-testid="synthesis-shaft">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {doc.shafts.map((s) => {
                          const ds = report.derived?.shafts.find((x) => x.id === s.id);
                          return (
                            <SelectItem key={s.id} value={s.id}>
                              {s.id} {ds ? `(${ds.ratio})` : ""}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {kind === "rotate" && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="grid gap-1">
                      <Label className="text-xs">Rapporto</Label>
                      <Input
                        type="number"
                        step="0.05"
                        min="0.1"
                        value={ratio}
                        onChange={(e) => setRatio(Number(e.target.value) || 0.5)}
                        data-testid="synthesis-ratio"
                      />
                    </div>
                    <div className="grid gap-1">
                      <Label className="text-xs">Interasse (mm, opz.)</Label>
                      <Input
                        type="number"
                        step="0.5"
                        placeholder="libero"
                        value={centerDistance}
                        onChange={(e) => setCenterDistance(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {(kind === "translate" || kind === "oscillate") && (
                  <>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant={mode === "params" ? "secondary" : "outline"}
                        onClick={() => setMode("params")}
                        data-testid="synthesis-mode-params"
                      >
                        Parametri rapidi
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={mode === "keys" ? "secondary" : "outline"}
                        onClick={() => setMode("keys")}
                        data-testid="synthesis-mode-keys"
                      >
                        Chiavi (pause/cadute)
                      </Button>
                    </div>

                    {mode === "params" ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div className="grid gap-1">
                          <Label className="text-xs">
                            Ampiezza ({kind === "oscillate" ? "°" : "mm"})
                          </Label>
                          <Input
                            type="number"
                            step="1"
                            min="1"
                            value={amplitude}
                            onChange={(e) => setAmplitude(Number(e.target.value) || 1)}
                            data-testid="synthesis-amplitude"
                          />
                        </div>
                        <div className="grid gap-1">
                          <Label className="text-xs">Periodo (°)</Label>
                          <Input
                            type="number"
                            step="90"
                            min="90"
                            value={periodDeg}
                            onChange={(e) => setPeriodDeg(Number(e.target.value) || 360)}
                          />
                        </div>
                        <div className="grid gap-1">
                          <Label className="text-xs">Fase (°)</Label>
                          <Input
                            type="number"
                            step="15"
                            value={phaseDeg}
                            onChange={(e) => setPhaseDeg(Number(e.target.value) || 0)}
                          />
                        </div>
                        <div className="grid gap-1">
                          <Label className="text-xs">Andata / ritorno</Label>
                          <Input
                            type="number"
                            step="0.1"
                            min="0.3"
                            max="3"
                            value={returnRatio}
                            onChange={(e) => setReturnRatio(Number(e.target.value) || 1)}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid gap-1.5">
                        <div className="grid grid-cols-[4rem_4rem_1fr_auto] gap-1 text-[11px] text-ink-soft">
                          <span>θ (°)</span>
                          <span>Valore</span>
                          <span>Legge</span>
                          <span />
                        </div>
                        {keys.map((k, idx) => (
                          <div
                            key={k.id}
                            className="grid grid-cols-[4rem_4rem_1fr_auto] items-center gap-1"
                          >
                            <Input
                              type="number"
                              className="h-7 px-1.5 text-xs"
                              value={k.theta_deg}
                              onChange={(e) =>
                                setKeys((prev) =>
                                  prev.map((x, i) =>
                                    i === idx
                                      ? { ...x, theta_deg: Number(e.target.value) || 0 }
                                      : x,
                                  ),
                                )
                              }
                            />
                            <Input
                              type="number"
                              className="h-7 px-1.5 text-xs"
                              value={k.value}
                              onChange={(e) =>
                                setKeys((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, value: Number(e.target.value) || 0 } : x,
                                  ),
                                )
                              }
                            />
                            <Select
                              value={k.law}
                              onValueChange={(v) =>
                                setKeys((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, law: v as KeyLaw } : x)),
                                )
                              }
                            >
                              <SelectTrigger size="sm" className="h-7 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="linear">lineare</SelectItem>
                                <SelectItem value="smooth">smooth</SelectItem>
                                <SelectItem value="fast">caduta</SelectItem>
                                <SelectItem value="hold">pausa</SelectItem>
                              </SelectContent>
                            </Select>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              disabled={keys.length <= 2}
                              onClick={() => setKeys((prev) => prev.filter((_, i) => i !== idx))}
                              aria-label="Rimuovi chiave"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        ))}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            const last = keys[keys.length - 1];
                            setKeys((prev) => [
                              ...prev,
                              {
                                id: `k_${Date.now()}_${prev.length}`,
                                theta_deg: (last?.theta_deg ?? 0) + 60,
                                value: last?.value ?? 0,
                                law: "smooth",
                              },
                            ]);
                          }}
                        >
                          <Plus className="size-3.5" />
                          Aggiungi chiave
                        </Button>
                      </div>
                    )}

                    <div className="grid gap-1">
                      <Label className="text-xs">Ritorno camma (se scelta)</Label>
                      <Select
                        value={camReturn}
                        onValueChange={(v) => setCamReturn(v as CamFollower["return"])}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="gravity">Gravità</SelectItem>
                          <SelectItem value="spring_external">Molla esterna</SelectItem>
                          <SelectItem value="positive">Positivo (camma a canale)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}

                {kind === "path" && <PathSketcher points={pathPoints} onChange={setPathPoints} />}
              </>
            ) : (
              <p className="text-xs text-ink-soft">
                I candidati vengono calcolati direttamente dalle chiavi/parametri del moto{" "}
                <code>{sourceId}</code> nel contesto del progetto corrente.
              </p>
            )}
          </div>

          {/* Colonna 2: Candidati e anteprima */}
          <div className="flex min-h-0 flex-col gap-3">
            {result?.notes.map((n) => (
              <p
                key={n}
                className="rounded border border-rule bg-muted/40 px-2.5 py-1.5 text-xs text-ink-soft"
              >
                {n}
              </p>
            ))}

            <div className="grid gap-2" data-testid="synthesis-candidates">
              {result?.candidates.map((c) => {
                const isSelected = activeCandidate?.id === c.id;
                const unit = c.metrics.unit === "deg" ? "°" : " mm";
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedCandidateId(c.id)}
                    data-testid={`candidate-${c.kind}`}
                    className={
                      isSelected
                        ? "grid gap-1 rounded-md border-2 border-blue-600 bg-blue-50/40 p-2.5 text-left"
                        : "grid gap-1 rounded-md border border-rule p-2.5 text-left hover:bg-muted/40"
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        {c.valid ? (
                          <CheckCircle2 className="size-4 text-emerald-600" />
                        ) : (
                          <AlertTriangle className="size-4 text-alarm" />
                        )}
                        {c.label}
                      </span>
                      <span className="text-xs tabular-nums text-ink-soft">
                        scarto max <strong>{fmt(c.metrics.maxDeviation)}</strong>
                        {unit} · RMS {fmt(c.metrics.rmsDeviation)}
                        {unit}
                      </span>
                    </div>
                    <p className="text-xs text-ink-soft">{c.summary}</p>
                    {c.withinTolerance === false && (
                      <p className="text-[11px] font-medium text-amber-700">Scarto oltre soglia</p>
                    )}
                    {c.diagnostics.map((d, i) => (
                      <p
                        // biome-ignore lint/suspicious/noArrayIndexKey: diagnostica statica del candidato
                        key={i}
                        className={
                          d.severity === "error"
                            ? "text-[11px] text-alarm"
                            : "text-[11px] text-amber-700"
                        }
                      >
                        {d.message}
                      </p>
                    ))}
                  </button>
                );
              })}
              {result && result.candidates.length === 0 && (
                <p className="text-sm text-ink-soft">
                  Nessun candidato disponibile per questa specifica di moto.
                </p>
              )}
            </div>

            {activeCandidate && <MotionPreviewSvg candidate={activeCandidate} />}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-rule pt-3">
          <span className="text-xs text-ink-soft">
            {activeCandidate
              ? `Uscita collegata: ${activeCandidate.outputMember}${activeCandidate.suggestedReduction && !activeCandidate.suggestedReduction.existingShaftId ? ` · include riduzione ${activeCandidate.suggestedReduction.teethDriver}:${activeCandidate.suggestedReduction.teethDriven}` : ""}${sourceId !== "__new__" ? " · il meccanismo sostituito viene disabilitato se nessun altro moto lo usa" : ""}`
              : "Seleziona un candidato"}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              Chiudi
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!activeCandidate}
              onClick={handleApply}
              data-testid="synthesis-apply"
            >
              {sourceId === "__new__" ? "Inserisci nel progetto" : "Collega al moto"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
