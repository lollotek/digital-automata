/**
 * Controllo per importare una mesh di riferimento (STL/OBJ) su una `Part` e scalarla
 * sul volume proxy (docs/spec.md §3.5, docs/roadmap.md M4).
 */
import { Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Path } from "../project/paths";
import { parseReferenceMesh } from "../viewport/meshLoader";
import { useImportedMeshes } from "../viewport/meshStore";

interface ImportedMeshValue {
  source_path: string;
  scale_to_proxy: boolean;
}

export function MeshImportField({
  partId,
  path,
  value,
  onEdit,
}: {
  partId: string;
  path: Path;
  value: ImportedMeshValue | null | undefined;
  onEdit: (path: Path, value: unknown) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const loaded = useImportedMeshes((s) => s.meshes[partId]);
  const setPartMesh = useImportedMeshes((s) => s.setPartMesh);
  const removePartMesh = useImportedMeshes((s) => s.removePartMesh);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const buffer = await file.arrayBuffer();
      const parsed = parseReferenceMesh(buffer, file.name);
      setPartMesh(partId, parsed);
      onEdit([...path, "imported_mesh"], {
        source_path: file.name,
        scale_to_proxy: value?.scale_to_proxy ?? true,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleRemove = () => {
    removePartMesh(partId);
    onEdit([...path, "imported_mesh"], null);
    setError(null);
  };

  return (
    <section
      className="grid gap-2 rounded-md border border-rule p-2.5 text-xs"
      aria-label="Mesh di riferimento"
      data-testid="mesh-import-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium uppercase tracking-wide text-ink-soft">
          Mesh di riferimento (STL/OBJ)
        </span>
        <input
          ref={inputRef}
          type="file"
          accept=".stl,.obj"
          className="hidden"
          data-testid="mesh-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFile(file);
          }}
        />
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            onClick={() => inputRef.current?.click()}
            data-testid="import-mesh-btn"
          >
            <Upload className="size-3" />
            Importa STL/OBJ
          </Button>
          {(value || loaded) && (
            <Button
              size="xs"
              variant="ghost"
              className="hover:text-alarm"
              onClick={handleRemove}
              title="Rimuovi mesh di riferimento"
              aria-label="Rimuovi mesh di riferimento"
              data-testid="remove-mesh-btn"
            >
              <Trash2 className="size-3" />
            </Button>
          )}
        </div>
      </div>

      {loaded && value && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-ink">
          <span className="truncate" data-testid="mesh-loaded-info">
            {loaded.sourcePath} ({loaded.triangles.toLocaleString("it-IT")} triangoli)
          </span>
          <label className="flex items-center gap-1.5 text-ink-soft">
            <input
              type="checkbox"
              checked={value.scale_to_proxy}
              onChange={(e) =>
                onEdit([...path, "imported_mesh", "scale_to_proxy"], e.target.checked)
              }
              data-testid="mesh-scale-toggle"
            />
            Scala sul proxy
          </label>
        </div>
      )}

      {!loaded && value?.source_path && (
        <p className="text-ink-soft" data-testid="mesh-not-loaded">
          Mesh indicata nel progetto (<code>{value.source_path}</code>) non caricata in questa
          sessione: seleziona il file per visualizzarla in 3D.
        </p>
      )}

      {error && (
        <p role="alert" className="text-alarm">
          {error}
        </p>
      )}
    </section>
  );
}
