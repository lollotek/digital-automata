"""Caricamento e validazione del pacchetto Blender (`.zip` o cartella estratta)."""

from __future__ import annotations

import json
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

SUPPORTED_MANIFEST_VERSIONS = (1, 2)


def _validate_rel_path(rel_path: str) -> str:
    pure = PurePosixPath(rel_path.replace("\\", "/"))
    if pure.is_absolute() or ".." in pure.parts:
        raise ValueError(f"Percorso non sicuro nel manifest: {rel_path!r}")
    return pure.as_posix()


def _validate_manifest(manifest: Any) -> dict[str, Any]:
    if not isinstance(manifest, dict):
        raise ValueError("manifest.json non contiene un oggetto JSON.")
    version = manifest.get("blender_manifest_version")
    if version not in SUPPORTED_MANIFEST_VERSIONS:
        raise ValueError(
            f"Versione manifest non supportata: {version!r} (attese {SUPPORTED_MANIFEST_VERSIONS})."
        )
    if not isinstance(manifest.get("project_name"), str) or not manifest["project_name"]:
        raise ValueError("manifest.json: project_name mancante o vuoto.")
    if not isinstance(manifest.get("objects"), list):
        raise ValueError("manifest.json: campo 'objects' mancante o non valido.")
    if not isinstance(manifest.get("controls"), list):
        raise ValueError("manifest.json: campo 'controls' mancante o non valido.")
    return manifest


@dataclass(frozen=True)
class LoadedPackage:
    """Pacchetto Blender caricato in memoria (da `.zip` o cartella)."""

    source_path: Path
    manifest: dict[str, Any]
    automa: dict[str, Any]
    meshes: dict[str, bytes]

    @property
    def project_name(self) -> str:
        return str(self.manifest["project_name"])

    def extract_mesh(self, rel_path: str, target_dir: Path) -> Path:
        """Estrae una mesh `.stl` nella cartella temporanea `target_dir` e restituisce il Path."""
        clean = _validate_rel_path(rel_path)
        data = self.meshes.get(clean)
        if data is None:
            raise FileNotFoundError(
                f"Mesh '{clean}' non trovata nel pacchetto '{self.source_path}'."
            )
        dest = target_dir / Path(clean).name
        dest.write_bytes(data)
        return dest


def load_blender_package(path: str | Path) -> LoadedPackage:
    """Carica un pacchetto Blender da un file `.zip`, una cartella o un `manifest.json`."""
    src = Path(path)
    if not src.exists():
        raise FileNotFoundError(f"Pacchetto non trovato: {src}")

    if src.is_file() and src.suffix.lower() == ".zip":
        with zipfile.ZipFile(src, mode="r") as zf:
            names = set(zf.namelist())
            if "manifest.json" not in names:
                raise ValueError("Archivio .zip privo di manifest.json.")
            manifest = _validate_manifest(json.loads(zf.read("manifest.json").decode("utf-8")))
            automa = (
                json.loads(zf.read("automa.json").decode("utf-8")) if "automa.json" in names else {}
            )
            meshes: dict[str, bytes] = {}
            for obj in manifest["objects"]:
                if not isinstance(obj, dict):
                    continue
                mf = obj.get("mesh_file")
                if isinstance(mf, str) and mf:
                    clean = _validate_rel_path(mf)
                    if clean in names:
                        meshes[clean] = zf.read(clean)
            return LoadedPackage(source_path=src, manifest=manifest, automa=automa, meshes=meshes)

    base_dir = src.parent if src.is_file() and src.name == "manifest.json" else src
    manifest_file = base_dir / "manifest.json"
    if not manifest_file.is_file():
        raise ValueError(f"manifest.json non trovato in {base_dir}")

    manifest = _validate_manifest(json.loads(manifest_file.read_text(encoding="utf-8")))
    automa_file = base_dir / "automa.json"
    automa = json.loads(automa_file.read_text(encoding="utf-8")) if automa_file.is_file() else {}
    meshes = {}
    for obj in manifest["objects"]:
        if not isinstance(obj, dict):
            continue
        mf = obj.get("mesh_file")
        if isinstance(mf, str) and mf:
            clean = _validate_rel_path(mf)
            mesh_path = base_dir / clean
            if mesh_path.is_file():
                meshes[clean] = mesh_path.read_bytes()

    return LoadedPackage(source_path=base_dir, manifest=manifest, automa=automa, meshes=meshes)
