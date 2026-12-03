import { BackendStatus } from "./BackendStatus";
import { HIDDEN_EDGE_LABELS, SettingsDialog } from "./settings/SettingsDialog";
import { useSettings } from "./settings/store";
import { EdgeStylePreview } from "./viewport/EdgeStylePreview";

/** Guscio dell'applicazione (M0): aree di editor, viewport e timeline, Impostazioni funzionanti. */
export function App() {
  const viewport = useSettings((s) => s.settings.viewport);

  return (
    <div className="grid h-full grid-rows-[auto_1fr_auto] bg-paper text-ink">
      <header className="flex items-center justify-between border-b border-rule px-4 py-2">
        <div className="flex items-baseline gap-3">
          <h1 className="text-base font-semibold tracking-tight">Digital Automata</h1>
          <span className="text-xs text-ink-soft">v0.5 · M0</span>
        </div>
        <div className="flex items-center gap-4">
          <BackendStatus />
          <SettingsDialog />
        </div>
      </header>

      <div className="grid min-h-0 grid-cols-[18rem_1fr]">
        <aside className="border-r border-rule p-4" aria-label="Editor del progetto">
          <h2 className="text-sm font-medium">Progetto</h2>
          <p className="mt-2 text-sm text-ink-soft">
            L'editor di alberi, trasmissioni e meccanismi arriva in M1.
          </p>
        </aside>

        <main
          className="flex min-h-0 flex-col items-center justify-center gap-3 p-6"
          style={{ background: viewport.colors.background }}
          aria-label="Viewport"
        >
          <EdgeStylePreview viewport={viewport} />
          <p className="text-xs text-ink-soft" data-testid="hidden-style-label">
            Spigoli nascosti: {HIDDEN_EDGE_LABELS[viewport.hidden_edges].toLowerCase()}
          </p>
        </main>
      </div>

      <section className="border-t border-rule px-4 py-3" aria-label="Timeline">
        <div className="flex items-center gap-3 text-xs text-ink-soft">
          <span className="font-medium text-ink">Timeline</span>
          <div className="h-1 flex-1 rounded-full bg-rule" />
          <span>0° — periodo macchina (M1)</span>
        </div>
      </section>
    </div>
  );
}
