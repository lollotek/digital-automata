import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { useBackendStatus } from "./backend/client";
import { useSettings } from "./settings/store";

/** Indicatore del backend locale: serve solo per STEP (M7) e Blender (M8), la PWA lavora anche offline. */
export function BackendStatus() {
  const url = useSettings((s) => s.settings.general.backend_url);
  const state = useBackendStatus((s) => s.state);
  const version = useBackendStatus((s) => s.version);
  const build123dVersion = useBackendStatus((s) => s.build123dVersion);
  const check = useBackendStatus((s) => s.check);

  useEffect(() => {
    void check(url);
  }, [url, check]);

  // Se il backend era spento, ricontrolla automaticamente al ritorno sulla scheda.
  useEffect(() => {
    const onFocus = () => {
      if (useBackendStatus.getState().state === "offline") {
        void check(url);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [url, check]);

  const label =
    state === "online"
      ? `Backend ${version ?? "?"}`
      : state === "offline"
        ? "Backend non raggiungibile"
        : "Backend…";
  const dot =
    state === "online" ? "bg-emerald-500" : state === "offline" ? "bg-ink-soft/40" : "bg-amber-400";

  const tooltip =
    state === "online"
      ? `Backend locale attivo (${url})${build123dVersion ? ` · build123d ${build123dVersion}` : ""}. Clicca per aggiornare.`
      : `Il backend locale (${url}) serve per STEP e STL conici. Avvia 'pnpm dev' e clicca per ritentare.`;

  return (
    <button
      type="button"
      onClick={() => void check(url)}
      className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-ink-soft transition-colors hover:bg-muted/60 hover:text-ink"
      title={tooltip}
      data-testid="backend-status"
      data-state={state}
    >
      <span className={`size-2 rounded-full ${dot}`} />
      <span>{label}</span>
      {state === "offline" && <RefreshCw className="size-3 opacity-70" />}
    </button>
  );
}
