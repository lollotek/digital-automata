/**
 * Albero del progetto: sezioni ed elementi, con il numero di errori e avvisi di
 * ognuno; sotto, l'elenco completo della diagnostica (clic → elemento).
 */
import type { Diagnostic, ProjectReport } from "@da/core";
import { cn } from "cn";
import { Download, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { exportReportFile } from "../project/files";
import type { ProjectDoc } from "../project/io";
import { isPrefix, type Path, parsePath } from "../project/paths";
import { useProject } from "../project/store";
import { useTimeline } from "../timeline/store";
import { KIND_LABELS, SECTIONS } from "./labels";

function Badge({ issues }: { issues: Diagnostic[] }) {
  const errors = issues.filter((d) => d.severity === "error").length;
  const warnings = issues.length - errors;
  if (!issues.length) return null;
  return (
    <span className="ml-auto flex gap-1 text-[0.7rem] tabular-nums">
      {errors > 0 && <span className="rounded bg-alarm/10 px-1 text-alarm">{errors}</span>}
      {warnings > 0 && (
        <span className="rounded bg-amber-500/15 px-1 text-amber-700">{warnings}</span>
      )}
    </span>
  );
}

/** Elemento dell'albero a cui appartiene un percorso della diagnostica. */
export function selectionFor(path: Path): Path {
  const section = SECTIONS.find((s) => s.key === path[0]);
  if (!section) return ["meta"];
  return section.list && typeof path[1] === "number" ? path.slice(0, 2) : path.slice(0, 1);
}

export function ProjectTree({ doc, report }: { doc: ProjectDoc; report: ProjectReport | null }) {
  const { selection, select, addItem } = useProject();
  const parsed = (report?.issues ?? []).map((d) => ({ d, path: parsePath(d.path) }));
  const issuesUnder = (prefix: Path) =>
    parsed.filter((x) => isPrefix(prefix, x.path)).map((x) => x.d);

  return (
    <nav aria-label="Albero del progetto" className="grid min-w-0 gap-0.5 text-sm">
      {SECTIONS.map((section) => {
        const active = selection[0] === section.key && (!section.list || selection.length < 2);
        const items =
          section.list && Array.isArray(doc[section.key])
            ? (doc[section.key] as Record<string, unknown>[])
            : [];
        return (
          <div key={section.key} className="grid gap-0.5">
            {section.list ? (
              <div className="mt-2 flex items-center gap-1 px-2 py-1 text-xs font-medium uppercase tracking-wide text-ink-soft">
                <span data-testid={`tree-${section.key}`}>{section.label}</span>
                <Badge issues={issuesUnder([section.key]).filter((d) => d.path === section.key)} />
                <button
                  type="button"
                  onClick={() => addItem(section.key)}
                  className="ml-auto rounded p-0.5 hover:bg-muted hover:text-ink"
                  title={`Aggiungi in ${section.label.toLowerCase()}`}
                  aria-label={`Aggiungi in ${section.label.toLowerCase()}`}
                  data-testid={`add-${section.key}`}
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => select([section.key])}
                className={cn(
                  "flex items-center rounded px-2 py-1 text-left hover:bg-muted",
                  active && "bg-muted font-medium",
                )}
                data-testid={`tree-${section.key}`}
              >
                {section.label}
                <Badge issues={issuesUnder([section.key])} />
              </button>
            )}
            {items.map((item, i) => {
              const path: Path = [section.key, i];
              const selected = selection[0] === section.key && selection[1] === i;
              const kind = typeof item?.kind === "string" ? item.kind : null;
              const disabled = item?.enabled === false;
              return (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: gli elementi sono posizionali (il percorso è l'identità)
                  key={`${section.key}-${i}-${String(item?.id)}`}
                  type="button"
                  onClick={() => select(path)}
                  className={cn(
                    "flex min-w-0 items-center gap-2 rounded py-1 pr-2 pl-4 text-left hover:bg-muted",
                    selected && "bg-muted font-medium",
                    disabled && "text-ink-soft",
                  )}
                  data-testid={`tree-${section.key}-${i}`}
                >
                  <span className="truncate">
                    {typeof item?.id === "string" ? item.id : `#${i + 1}`}
                  </span>
                  {kind && (
                    <span className="truncate text-xs text-ink-soft">
                      {KIND_LABELS[kind] ?? kind}
                    </span>
                  )}
                  <Badge issues={issuesUnder(path)} />
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

export function IssuesPanel({ report }: { report: ProjectReport | null }) {
  const select = useProject((s) => s.select);
  const setTheta = useTimeline((s) => s.setTheta);
  if (!report) return null;
  const errors = report.issues.filter((d) => d.severity === "error").length;
  const warnings = report.issues.length - errors;
  return (
    <section aria-label="Diagnostica" className="grid gap-2" data-testid="issues">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Diagnostica
          <span
            className={cn("text-xs font-normal", report.valid ? "text-emerald-700" : "text-alarm")}
            data-testid="validity"
            data-valid={report.valid}
          >
            {report.valid ? "valido" : "non valido"} · {errors} errori, {warnings} avvisi
          </span>
        </h2>
        <Button
          size="xs"
          variant="outline"
          onClick={() => void exportReportFile(report)}
          title="Esporta report di validazione (automa.report.json)"
          data-testid="export-report"
        >
          <Download className="size-3" />
          Report
        </Button>
      </div>
      <ul className="grid gap-1">
        {report.issues.map((d, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: due diagnostiche possono avere stesso codice e percorso
          <li key={`${d.path}-${d.code}-${i}`}>
            <button
              type="button"
              onClick={() => {
                select(selectionFor(parsePath(d.path)));
                if (d.theta_deg !== undefined) {
                  setTheta(d.theta_deg, report.derived?.machine_period_deg ?? 360);
                }
              }}
              className="grid w-full gap-0.5 rounded px-2 py-1 text-left text-xs hover:bg-muted"
              data-code={d.code}
            >
              <span
                className={
                  d.severity === "error" ? "font-medium text-alarm" : "font-medium text-amber-700"
                }
              >
                {d.code}
                {d.theta_deg !== undefined && (
                  <span className="font-normal text-ink-soft">
                    {" "}
                    · θ = {Math.round(d.theta_deg * 10) / 10}°
                  </span>
                )}
              </span>
              <span className="text-ink-soft">{d.path || "(progetto)"}</span>
              <span className="text-ink">{d.message}</span>
            </button>
          </li>
        ))}
      </ul>
      {report.notYetChecked.length > 0 && (
        <details className="text-xs text-ink-soft">
          <summary className="cursor-pointer">
            Non ancora verificato ({report.notYetChecked.length})
          </summary>
          <ul className="mt-1 list-disc pl-5">
            {report.notYetChecked.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
