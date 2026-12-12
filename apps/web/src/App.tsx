import { SCHEMA_VERSION } from "@da/schema";
import { Box, Eye, EyeOff, Layers } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { BackendStatus } from "./BackendStatus";
import { PatchReviewDialog } from "./blender/PatchReviewDialog";
import { ItemEditor } from "./editor/ItemEditor";
import { ProjectToolbar } from "./editor/ProjectToolbar";
import { IssuesPanel, ProjectTree } from "./editor/ProjectTree";
import { ExportDialog } from "./fabrication/ExportDialog";
import { useAnalysis } from "./project/analysis";
import { useProject } from "./project/store";
import { HIDDEN_EDGE_LABELS, SettingsDialog } from "./settings/SettingsDialog";
import { useSettings } from "./settings/store";
import { SynthesisDialog } from "./synthesis/SynthesisDialog";
import { Timeline } from "./timeline/Timeline";
import { EdgeStylePreview } from "./viewport/EdgeStylePreview";
import { PlaneViews } from "./views/PlaneViews";

const Viewport3D = lazy(() =>
  import("./viewport/Viewport3D").then((m) => ({ default: m.Viewport3D })),
);

/** Guscio dell'applicazione: editor del progetto, viste 2D + 3D affiancate, timeline e Impostazioni. */
export function App() {
  const viewport = useSettings((s) => s.settings.viewport);
  const doc = useProject((s) => s.doc);
  const report = useAnalysis();
  const [show2D, setShow2D] = useState(true);
  const [show3D, setShow3D] = useState(true);

  const toggle2D = () => {
    const next2D = !show2D;
    setShow2D(next2D);
    if (!next2D && !show3D) setShow3D(true);
  };
  const toggle3D = () => {
    const next3D = !show3D;
    setShow3D(next3D);
    if (!next3D && !show2D) setShow2D(true);
  };

  return (
    <div className="grid h-full grid-rows-[auto_1fr_auto] bg-paper text-ink">
      <header className="flex flex-nowrap items-center justify-between gap-2 border-b border-rule px-4 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
          <h1 className="shrink-0 whitespace-nowrap text-base font-semibold tracking-tight">
            Digital Automata
          </h1>
          <span className="shrink-0 whitespace-nowrap text-xs text-ink-soft">
            schema {SCHEMA_VERSION}
          </span>
          <ProjectToolbar />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {doc && report && (
            <div className="flex items-center gap-1 border-r border-rule pr-2">
              <Button
                size="xs"
                variant={show2D ? "secondary" : "outline"}
                onClick={toggle2D}
                aria-pressed={show2D}
                title={show2D ? "Nascondi vista 2D" : "Mostra vista 2D"}
                data-testid="toggle-2d"
              >
                {show2D ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                <Layers className="size-3.5" />
                2D
              </Button>
              <Button
                size="xs"
                variant={show3D ? "secondary" : "outline"}
                onClick={toggle3D}
                aria-pressed={show3D}
                title={show3D ? "Nascondi viewport 3D" : "Mostra viewport 3D"}
                data-testid="toggle-3d"
              >
                {show3D ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                <Box className="size-3.5" />
                3D
              </Button>
              <SynthesisDialog report={report} />
              <PatchReviewDialog report={report} />
              <ExportDialog report={report} />
            </div>
          )}
          <BackendStatus />
          <SettingsDialog />
        </div>
      </header>

      <div
        className={
          doc ? "grid min-h-0 grid-cols-[16rem_27rem_1fr]" : "grid min-h-0 grid-cols-[18rem_1fr]"
        }
      >
        <aside
          className="grid min-h-0 min-w-0 content-start gap-4 overflow-x-hidden overflow-y-auto border-r border-rule p-3"
          aria-label="Editor del progetto"
        >
          {doc ? (
            <>
              <ProjectTree doc={doc} report={report} />
              <IssuesPanel report={report} />
            </>
          ) : (
            <div className="p-1">
              <h2 className="text-sm font-medium">Progetto</h2>
              <p className="mt-2 text-sm text-ink-soft">
                Apri un file <code>automa.json</code> oppure l'esempio per modificarne i parametri.
              </p>
            </div>
          )}
        </aside>
        {doc && (
          <section
            className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto border-r border-rule"
            aria-label="Parametri"
          >
            <ItemEditor doc={doc} report={report} />
          </section>
        )}

        <main
          className={
            doc && report
              ? "flex min-h-0 min-w-0 flex-col"
              : "flex min-h-0 flex-col items-center justify-center gap-3 p-6"
          }
          style={{ background: viewport.colors.background }}
          aria-label="Viewport"
        >
          {doc && report ? (
            <div
              className={
                show2D && show3D
                  ? "grid min-h-0 flex-1 grid-cols-2 divide-x divide-rule"
                  : "flex min-h-0 flex-1 flex-col"
              }
            >
              {show2D && (
                <div className="flex min-h-0 min-w-0 flex-col">
                  <PlaneViews report={report} />
                </div>
              )}
              {show3D && (
                <Suspense
                  fallback={
                    <p className="m-auto text-xs text-ink-soft">Caricamento viewport 3D…</p>
                  }
                >
                  <Viewport3D report={report} />
                </Suspense>
              )}
            </div>
          ) : (
            <>
              <EdgeStylePreview viewport={viewport} />
              <p className="text-xs text-ink-soft" data-testid="hidden-style-label">
                Spigoli nascosti: {HIDDEN_EDGE_LABELS[viewport.hidden_edges].toLowerCase()}
              </p>
            </>
          )}
        </main>
      </div>

      <section className="border-t border-rule px-4 py-2" aria-label="Timeline">
        <Timeline report={doc ? report : null} />
      </section>
    </div>
  );
}
