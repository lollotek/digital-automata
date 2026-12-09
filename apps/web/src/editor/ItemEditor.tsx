/** Form dell'elemento selezionato nell'albero, con valori calcolati e azioni. */
import type { ProjectReport } from "@da/core";
import { Copy, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { issuesByPath } from "../project/analysis";
import type { ProjectDoc } from "../project/io";
import { formatPath, getIn, type Path } from "../project/paths";
import { defaultFor, schemaAt, unwrap } from "../project/schemaForm";
import { useProject } from "../project/store";
import { DerivedPanel } from "./DerivedPanel";
import { itemTitle, SECTIONS } from "./labels";
import { MeshImportField } from "./MeshImportField";
import { SchemaField } from "./SchemaField";

export function ItemEditor({ doc, report }: { doc: ProjectDoc; report: ProjectReport | null }) {
  const { selection, edit, removeItem, duplicateItem } = useProject();
  const issues = useMemo(() => issuesByPath(report), [report]);
  const section = SECTIONS.find((s) => s.key === selection[0]);
  const path: Path = section?.list ? selection.slice(0, 2) : selection.slice(0, 1);
  const schema = schemaAt(path);
  const value = getIn(doc, path);

  if (!section || !schema || (section.list && (path.length < 2 || value === undefined))) {
    return (
      <p className="p-4 text-sm text-ink-soft">
        Scegli un elemento nell'albero del progetto per modificarne i parametri.
      </p>
    );
  }

  return (
    <div className="grid gap-3 p-4" data-testid="item-editor">
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-sm font-semibold" data-testid="item-title">
          {itemTitle(doc, path)}
        </h2>
        {section.list && (
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              title="Duplica"
              aria-label="Duplica"
              onClick={() => duplicateItem(path)}
            >
              <Copy />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title="Elimina"
              aria-label="Elimina"
              className="hover:text-alarm"
              onClick={() => removeItem(path)}
            >
              <Trash2 />
            </Button>
          </div>
        )}
      </div>
      {(issues.get(formatPath(path)) ?? []).map((d) => (
        <p
          key={`${d.code}-${d.message}`}
          role="alert"
          className={
            d.severity === "error"
              ? "rounded-md border border-alarm/40 px-2 py-1 text-xs text-alarm"
              : "rounded-md border border-amber-500/40 px-2 py-1 text-xs text-amber-700"
          }
        >
          {d.message}
          {d.theta_deg !== undefined && ` (θ = ${Math.round(d.theta_deg * 10) / 10}°)`}
        </p>
      ))}
      {report && <DerivedPanel doc={doc} report={report} path={path} onEdit={edit} />}
      {section.key === "parts" &&
        typeof value === "object" &&
        value !== null &&
        typeof (value as { id?: unknown }).id === "string" && (
          <MeshImportField
            partId={(value as { id: string }).id}
            path={path}
            value={
              (value as { imported_mesh?: { source_path: string; scale_to_proxy: boolean } | null })
                .imported_mesh
            }
            onEdit={edit}
          />
        )}
      {value === undefined ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => edit(path, defaultFor(unwrap(schema).schema))}
        >
          Aggiungi {section.label.toLowerCase()}
        </Button>
      ) : (
        <SchemaField
          ctx={{ doc, onEdit: edit, issues }}
          schema={schema}
          value={value}
          path={path}
          fieldKey={String(path[0])}
        />
      )}
    </div>
  );
}
