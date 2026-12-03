import { useEffect, useState } from "react";
import { useSettings } from "./settings/store";

type Status = { state: "checking" } | { state: "online"; version: string } | { state: "offline" };

/** Indicatore del backend locale: serve solo per STEP e Blender, la PWA lavora anche senza. */
export function BackendStatus() {
  const url = useSettings((s) => s.settings.general.backend_url);
  const [status, setStatus] = useState<Status>({ state: "checking" });

  useEffect(() => {
    const ctrl = new AbortController();
    setStatus({ state: "checking" });
    fetch(`${url.replace(/\/$/, "")}/api/health`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { version?: string }) =>
        setStatus({ state: "online", version: body.version ?? "?" }),
      )
      .catch(() => {
        if (!ctrl.signal.aborted) setStatus({ state: "offline" });
      });
    return () => ctrl.abort();
  }, [url]);

  const label =
    status.state === "online"
      ? `Backend ${status.version}`
      : status.state === "offline"
        ? "Backend non raggiungibile"
        : "Backend…";
  const dot =
    status.state === "online"
      ? "bg-emerald-500"
      : status.state === "offline"
        ? "bg-ink-soft/40"
        : "bg-amber-400";

  return (
    <span
      className="flex items-center gap-2 text-xs text-ink-soft"
      title="Il backend locale serve per STEP (M7) e Blender (M8)"
      data-testid="backend-status"
      data-state={status.state}
    >
      <span className={`size-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
