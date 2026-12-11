/**
 * Pannello Fabbricazione & Export nella PWA (docs/spec.md §3.8, M5a + M7):
 * - offline: SVG 1:1, DXF 1:1, STL watertight (`manifold-3d` WASM) e IR JSON;
 * - con backend locale (`build123d`): STEP singola parte, pacchetto STEP (.zip) e STL conici.
 */
import type { ProjectReport } from "@da/core";
import {
  buildBlenderManifest,
  buildFabricationIR,
  exportPartToDxf,
  exportPartToStl,
  exportPartToSvg,
  exportSheetToDxf,
  exportSheetToSvg,
  type FabricationCategory,
  type FabricationPartIR,
} from "@da/fabrication";
import { Archive, Box, Download, FileCode2, Layers, Package, RefreshCw } from "lucide-react";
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
import {
  exportBlenderBundleZip,
  exportBundleToStepZip,
  exportPartToBackendStl,
  exportPartToStep,
  useBackendStatus,
} from "../backend/client";
import { saveExportFile } from "../project/files";
import { useSettings } from "../settings/store";
import { PartThumbnail } from "./PartThumbnail";

const CATEGORY_LABELS: Record<FabricationCategory, string> = {
  gear: "Ingranaggi cilindrici",
  bevel_gear: "Ingranaggi conici 90° (STEP / STL via backend)",
  rack: "Cremagliere",
  cam: "Camme",
  cam_positive: "Camme a canale (positive)",
  link: "Membri e leveraggi",
  shaft: "Alberi stampati",
  bushing: "Boccole di scorrimento",
  panel: "Pannelli supporto",
  template: "Dime di foratura 2D",
  part: "Parti",
  calibration_test: "Provini di calibrazione",
};

const CATEGORY_ORDER: readonly FabricationCategory[] = [
  "gear",
  "bevel_gear",
  "rack",
  "cam",
  "cam_positive",
  "link",
  "shaft",
  "bushing",
  "panel",
  "template",
  "part",
  "calibration_test",
];

export function ExportDialog({ report }: { report: ProjectReport }) {
  const [open, setOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const backendUrl = useSettings((s) => s.settings.general.backend_url);
  const backendState = useBackendStatus((s) => s.state);
  const checkBackend = useBackendStatus((s) => s.check);
  const backendOnline = backendState === "online";

  useEffect(() => {
    if (open) void checkBackend(backendUrl);
  }, [open, backendUrl, checkBackend]);

  const ir = useMemo(() => (open ? buildFabricationIR(report) : null), [open, report]);

  const grouped = useMemo(() => {
    if (!ir) return [];
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      label: CATEGORY_LABELS[cat],
      items: ir.parts.filter((p) => p.category === cat),
    })).filter((g) => g.items.length > 0);
  }, [ir]);

  const hasStepParts = useMemo(
    () => Boolean(ir?.parts.some((p) => p.exports.includes("step"))),
    [ir],
  );

  const safeProject = (report.data?.meta.name ?? "automa").replace(/[^a-zA-Z0-9._-]+/g, "_");

  const handleSvg = async (part: FabricationPartIR) => {
    const svg = exportPartToSvg(part);
    const saved = await saveExportFile(svg, `${part.id}.svg`, "image/svg+xml", "SVG 1:1", ".svg");
    if (saved) setStatus(`Esportato ${saved} (SVG 1:1)`);
  };

  const handleDxf = async (part: FabricationPartIR) => {
    const dxf = exportPartToDxf(part);
    const saved = await saveExportFile(dxf, `${part.id}.dxf`, "application/dxf", "DXF 1:1", ".dxf");
    if (saved) setStatus(`Esportato ${saved} (DXF 1:1)`);
  };

  const handleStl = async (part: FabricationPartIR) => {
    setBusyKey(`stl:${part.id}`);
    setStatus(null);
    try {
      const res = await exportPartToStl(part);
      const saved = await saveExportFile(
        res.stl,
        `${part.id}.stl`,
        "model/stl",
        "STL binario",
        ".stl",
      );
      if (saved) {
        setStatus(
          `Esportato ${saved} (${res.triangles.toLocaleString("it-IT")} triangoli, ${res.volumeMm3} mm³, ${res.watertight ? "watertight" : "verifica mesh"})`,
        );
      }
    } catch (e) {
      setStatus(`Errore STL su ${part.id}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBackendStl = async (part: FabricationPartIR) => {
    setBusyKey(`stl:${part.id}`);
    setStatus(null);
    try {
      const res = await exportPartToBackendStl(backendUrl, part);
      const saved = await saveExportFile(
        res.bytes,
        `${part.id}.stl`,
        "model/stl",
        "STL binario (backend)",
        ".stl",
      );
      if (saved) {
        const meta = [
          res.volumeMm3 !== null ? `${res.volumeMm3} mm³` : null,
          res.bboxMm ? `ingombro ${res.bboxMm} mm` : null,
        ]
          .filter(Boolean)
          .join(", ");
        setStatus(`Esportato ${saved} via backend${meta ? ` (${meta})` : ""}`);
      }
    } catch (e) {
      setStatus(`Errore STL backend su ${part.id}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleStep = async (part: FabricationPartIR) => {
    setBusyKey(`step:${part.id}`);
    setStatus(null);
    try {
      const res = await exportPartToStep(backendUrl, part);
      const saved = await saveExportFile(
        res.bytes,
        `${part.id}.step`,
        "application/step",
        "STEP 3D (ISO 10303-21)",
        ".step",
      );
      if (saved) {
        const meta = [
          res.volumeMm3 !== null ? `${res.volumeMm3} mm³` : null,
          res.bboxMm ? `ingombro ${res.bboxMm} mm` : null,
        ]
          .filter(Boolean)
          .join(", ");
        setStatus(`Esportato ${saved} (STEP${meta ? `, ${meta}` : ""})`);
      }
    } catch (e) {
      setStatus(`Errore STEP su ${part.id}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleStepBundle = async () => {
    if (!ir) return;
    setBusyKey("step-bundle");
    setStatus(null);
    try {
      const bytes = await exportBundleToStepZip(backendUrl, ir);
      const saved = await saveExportFile(
        bytes,
        `${safeProject}_step.zip`,
        "application/zip",
        "Pacchetto STEP (.zip)",
        ".zip",
      );
      if (saved) {
        const count = ir.parts.filter((p) => p.exports.includes("step")).length;
        setStatus(`Esportato ${saved} (${count} parti STEP + manifest.json)`);
      }
    } catch (e) {
      setStatus(`Errore pacchetto STEP: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBlenderBundle = async () => {
    if (!ir || !report.data) return;
    setBusyKey("blender-bundle");
    setStatus(null);
    try {
      const manifest = buildBlenderManifest(report, ir);
      const bytes = await exportBlenderBundleZip(backendUrl, ir, manifest, report.data);
      const saved = await saveExportFile(
        bytes,
        `${safeProject}_blender.zip`,
        "application/zip",
        "Pacchetto Blender (.zip)",
        ".zip",
      );
      if (saved) {
        setStatus(
          `Esportato ${saved} (${manifest.objects.length} oggetti, ${manifest.controls.length} controlli + manifest.json)`,
        );
      }
    } catch (e) {
      setStatus(`Errore pacchetto Blender: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSheetSvg = async () => {
    if (!ir) return;
    const svg = exportSheetToSvg(ir.parts);
    const saved = await saveExportFile(
      svg,
      `${safeProject}_sheet.svg`,
      "image/svg+xml",
      "Foglio SVG 1:1",
      ".svg",
    );
    if (saved) setStatus(`Esportato ${saved} (${ir.parts.length} pezzi)`);
  };

  const handleSheetDxf = async () => {
    if (!ir) return;
    const dxf = exportSheetToDxf(ir.parts);
    const saved = await saveExportFile(
      dxf,
      `${safeProject}_sheet.dxf`,
      "application/dxf",
      "Foglio DXF 1:1",
      ".dxf",
    );
    if (saved) setStatus(`Esportato ${saved} (${ir.parts.length} pezzi)`);
  };

  const handleIrJson = async () => {
    if (!ir) return;
    const text = `${JSON.stringify(ir, null, 2)}\n`;
    const saved = await saveExportFile(
      text,
      `${safeProject}.ir.json`,
      "application/json",
      "IR di fabbricazione",
      ".json",
    );
    if (saved) setStatus(`Esportato ${saved}`);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="xs"
          variant="outline"
          disabled={!report.data}
          title="Fabbricazione ed export (SVG, DXF, STL offline; STEP via backend locale)"
          data-testid="open-export"
        >
          <Package className="size-3.5" />
          Esporta
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto" data-testid="export-dialog">
        <DialogHeader>
          <DialogTitle>Fabbricazione ed export</DialogTitle>
          <DialogDescription>
            Profili 2D 1:1 (SVG/DXF) e STL watertight (manifold-3d) funzionano offline; i solidi
            B-Rep STEP e gli STL dei conici a 90° sono generati dal backend locale (build123d).
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 border-b border-rule pb-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleSheetSvg()}
            disabled={!ir?.parts.length}
            data-testid="export-sheet-svg"
          >
            <Layers className="size-3.5" />
            Foglio SVG 1:1
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleSheetDxf()}
            disabled={!ir?.parts.length}
            data-testid="export-sheet-dxf"
          >
            <Layers className="size-3.5" />
            Foglio DXF 1:1
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleStepBundle()}
            disabled={!backendOnline || !hasStepParts || busyKey === "step-bundle"}
            title={
              backendOnline
                ? "Esporta tutte le parti STEP del progetto in un archivio .zip"
                : "Richiede il backend locale attivo (pnpm dev)"
            }
            data-testid="export-step-bundle"
          >
            <Archive className="size-3.5" />
            {busyKey === "step-bundle" ? "STEP (.zip)…" : "Pacchetto STEP (.zip)"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleBlenderBundle()}
            disabled={!backendOnline || !ir || !report.data || busyKey === "blender-bundle"}
            title={
              backendOnline
                ? "Esporta il pacchetto completo per l'addon Blender (automa.json, manifest.json, meshes/*.stl)"
                : "Richiede il backend locale attivo (pnpm dev)"
            }
            data-testid="export-blender-bundle"
          >
            <Box className="size-3.5" />
            {busyKey === "blender-bundle" ? "Blender (.zip)…" : "Pacchetto Blender (.zip)"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleIrJson()}
            disabled={!ir}
            data-testid="export-ir-json"
          >
            <FileCode2 className="size-3.5" />
            IR JSON
          </Button>
        </div>

        {!backendOnline && (
          <div
            className="flex items-center justify-between gap-2 rounded-md border border-rule bg-muted/40 px-2.5 py-1.5 text-xs text-ink-soft"
            data-testid="export-backend-offline"
          >
            <span>
              Backend locale non raggiungibile: SVG, DXF e STL funzionano offline; avvia{" "}
              <code>pnpm dev</code> per abilitare STEP, STL conici e pacchetto Blender.
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void checkBackend(backendUrl)}
              data-testid="export-backend-retry"
            >
              <RefreshCw className="size-3" />
              Riprova
            </Button>
          </div>
        )}

        {!report.valid && (
          <p
            role="alert"
            className="rounded-md border border-alarm/40 bg-alarm/5 px-2.5 py-1.5 text-xs text-alarm"
            data-testid="export-invalid-warning"
          >
            Il progetto contiene errori di validazione: verifica la diagnostica prima di fabbricare
            i pezzi esportati.
          </p>
        )}

        {ir && ir.warnings.length > 0 && (
          <ul
            className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-1.5 text-xs text-amber-800"
            data-testid="export-ir-warnings"
          >
            {ir.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}

        {status && (
          <p
            role="status"
            className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs text-ink"
            data-testid="export-status"
          >
            {status}
          </p>
        )}

        <div className="grid gap-4">
          {grouped.map((group) => (
            <section key={group.category} className="grid gap-1.5">
              <h3 className="text-xs font-medium uppercase tracking-wide text-ink-soft">
                {group.label} ({group.items.length})
              </h3>
              <ul className="grid gap-1">
                {group.items.map((part) => {
                  const isBevel = part.category === "bevel_gear";
                  const stlBusy = busyKey === `stl:${part.id}`;
                  const stepBusy = busyKey === `step:${part.id}`;
                  return (
                    <li
                      key={part.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rule px-2.5 py-1.5 text-xs"
                      data-testid={`export-part-${part.id}`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <PartThumbnail part={part} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{part.label}</div>
                          <div className="text-[0.7rem] text-ink-soft">
                            spessore {Math.round(part.thickness_mm * 10) / 10} mm ·{" "}
                            {part.holes.length} fori · hash{" "}
                            <code>{part.params_hash.slice(0, 8)}</code>
                          </div>
                          {part.note && (
                            <div className="text-[0.7rem] text-ink-soft italic">{part.note}</div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void handleSvg(part)}
                          data-testid={`export-svg-${part.id}`}
                        >
                          <Download className="size-3" />
                          SVG
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void handleDxf(part)}
                          data-testid={`export-dxf-${part.id}`}
                        >
                          <Download className="size-3" />
                          DXF
                        </Button>
                        {part.exports.includes("stl") && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={stlBusy}
                            onClick={() => void handleStl(part)}
                            data-testid={`export-stl-${part.id}`}
                          >
                            <Download className="size-3" />
                            {stlBusy ? "STL…" : "STL"}
                          </Button>
                        )}
                        {isBevel && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!backendOnline || stlBusy}
                            title={
                              backendOnline
                                ? "Esporta STL ad alta qualità dal backend (build123d)"
                                : "Richiede il backend locale attivo"
                            }
                            onClick={() => void handleBackendStl(part)}
                            data-testid={`export-bevel-stl-${part.id}`}
                          >
                            <Download className="size-3" />
                            {stlBusy ? "STL…" : "STL"}
                          </Button>
                        )}
                        {part.exports.includes("step") && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!backendOnline || stepBusy}
                            title={
                              backendOnline
                                ? "Esporta solido B-Rep STEP tramite il backend locale"
                                : "Richiede il backend locale attivo"
                            }
                            onClick={() => void handleStep(part)}
                            data-testid={`export-step-${part.id}`}
                          >
                            <Download className="size-3" />
                            {stepBusy ? "STEP…" : "STEP"}
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
