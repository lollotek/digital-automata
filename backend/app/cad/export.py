"""Export B-Rep verso STEP, STL binario e pacchetto ZIP multi-parte."""

from __future__ import annotations

import io
import json
import re
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path

from build123d import Shape, Unit, export_step, export_stl

from app.cad.builder import BuildResult, build_part_solid
from app.models import FabricationIR, FabricationPartIR


@dataclass(frozen=True)
class ExportedPartBytes:
    data: bytes
    build: BuildResult


def safe_filename(name: str, fallback: str = "part") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", name).strip("_")
    return cleaned or fallback


def export_shape_to_step_bytes(shape: Shape) -> bytes:
    """Esporta una `Shape` in formato STEP (unità `mm`) restituendo i byte del file."""
    with tempfile.TemporaryDirectory() as tmp:
        out_path = Path(tmp) / "part.step"
        ok = export_step(shape, out_path, unit=Unit.MM)
        if not ok or not out_path.exists():
            raise RuntimeError("Esportazione STEP fallita in OpenCascade.")
        data = out_path.read_bytes()
    if not data.startswith(b"ISO-10303-21;"):
        raise RuntimeError("File STEP generato non valido (header ISO-10303-21 mancante).")
    return data


def export_shape_to_stl_bytes(
    shape: Shape,
    tolerance: float = 0.05,
    angular_tolerance: float = 0.1,
) -> bytes:
    """Esporta una `Shape` in formato STL binario ad alta qualità."""
    with tempfile.TemporaryDirectory() as tmp:
        out_path = Path(tmp) / "part.stl"
        ok = export_stl(
            shape,
            out_path,
            tolerance=tolerance,
            angular_tolerance=angular_tolerance,
            ascii_format=False,
        )
        if not ok or not out_path.exists():
            raise RuntimeError("Esportazione STL fallita in OpenCascade.")
        return out_path.read_bytes()


def export_part_step(part: FabricationPartIR) -> ExportedPartBytes:
    """Costruisce il solido B-Rep di una parte IR e lo serializza in STEP."""
    built = build_part_solid(part)
    return ExportedPartBytes(data=export_shape_to_step_bytes(built.shape), build=built)


def export_part_stl(part: FabricationPartIR) -> ExportedPartBytes:
    """Costruisce il solido B-Rep di una parte IR e lo serializza in STL binario."""
    built = build_part_solid(part)
    return ExportedPartBytes(data=export_shape_to_stl_bytes(built.shape), build=built)


def export_ir_step_zip(ir: FabricationIR, part_ids: list[str] | None = None) -> bytes:
    """Genera un archivio ZIP con gli `.step` delle parti richieste e un `manifest.json`."""
    selected_ids = set(part_ids) if part_ids is not None else None
    targets = [
        p
        for p in ir.parts
        if "step" in p.exports and (selected_ids is None or p.id in selected_ids)
    ]
    if not targets:
        raise ValueError("Nessuna parte esportabile in STEP trovata nell'IR fornito.")

    manifest_parts: list[dict[str, object]] = []
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for part in targets:
            res = export_part_step(part)
            fname = f"{safe_filename(part.id)}.step"
            zf.writestr(fname, res.data)
            manifest_parts.append(
                {
                    "id": part.id,
                    "label": part.label,
                    "category": part.category,
                    "file": fname,
                    "params_hash": part.params_hash,
                    "volume_mm3": res.build.volume_mm3,
                    "bbox_mm": list(res.build.bbox_mm),
                }
            )

        manifest = {
            "ir_version": ir.ir_version,
            "project_name": ir.project_name,
            "schema_version": ir.schema_version,
            "parts": manifest_parts,
            "warnings": list(ir.warnings),
        }
        zf.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")

    return buf.getvalue()
