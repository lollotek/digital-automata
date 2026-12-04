import { BackendStatus } from "./BackendStatus";
import { ItemEditor } from "./editor/ItemEditor";
import { ProjectToolbar } from "./editor/ProjectToolbar";
import { IssuesPanel, ProjectTree } from "./editor/ProjectTree";
import { useAnalysis } from "./project/analysis";
import { useProject } from "./project/store";
import { HIDDEN_EDGE_LABELS, SettingsDialog } from "./settings/SettingsDialog";
import { useSettings } from "./settings/store";
import { Timeline } from "./timeline/Timeline";
import { EdgeStylePreview } from "./viewport/EdgeStylePreview";
import { PlaneViews } from "./views/PlaneViews";

/** Guscio dell'applicazione: editor del progetto, viewport e timeline, Impostazioni. */
export function App() {
  const viewport = useSettings((s) => s.settings.viewport);
  const doc = useProject((s) => s.doc);
  const report = useAnalysis();

  return (
    <div className="grid h-full grid-rows-[auto_1fr_auto] bg-paper text-ink">
      <header className="flex items-center justify-between border-b border-rule px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-base font-semibold tracking-tight">Digital Automata</h1>
          <span className="text-xs text-ink-soft">v0.5 · M1</span>
          <ProjectToolbar />
        </div>
        <div className="flex items-center gap-4">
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
            <PlaneViews report={report} />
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
