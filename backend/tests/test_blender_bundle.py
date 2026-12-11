"""Test dell'endpoint `/api/export/blender-bundle` (M8)."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app

GOLDEN_DIR = Path(__file__).parent / "golden" / "ir"
FIXTURES_DIR = Path(__file__).parents[2] / "fixtures"


def _minimal_manifest_from_ir(ir: dict) -> dict:
    objects = []
    for part in ir["parts"]:
        if part["category"] in ("panel", "template", "calibration_test", "bushing"):
            continue
        objects.append(
            {
                "automa_id": part["id"],
                "label": part["label"],
                "role": "shell" if part["category"] == "part" else "mechanical",
                "category": part["category"],
                "params_hash": part["params_hash"],
                "ir_part_id": part["id"],
                "mesh_file": f"meshes/{part['id']}.stl",
                "frame": {
                    "origin": [0.0, 0.0, 0.0],
                    "u": [1.0, 0.0, 0.0],
                    "v": [0.0, 1.0, 0.0],
                    "w": [0.0, 0.0, 1.0],
                },
                "local_mesh_offset": [0.0, 0.0, 0.0],
            }
        )
    return {
        "blender_manifest_version": 1,
        "schema_version": ir["schema_version"],
        "ir_version": ir["ir_version"],
        "project_name": ir["project_name"],
        "units": "mm",
        "machine_period_deg": 720,
        "master_shaft_id": "shaft_main",
        "objects": objects,
        "controls": [],
        "transmissions": [],
        "collisions": {"total": 0, "shell_collisions": 0, "items": []},
        "warnings": [],
    }


def test_health_exposes_blender_bundle_capability() -> None:
    client = TestClient(create_app())
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert "blender_bundle" in body["capabilities"]


def test_blender_bundle_pedestal_head_and_leg() -> None:
    ir = json.loads((GOLDEN_DIR / "pedestal_head_and_leg.ir.json").read_text(encoding="utf-8"))
    automa = json.loads(
        (FIXTURES_DIR / "pedestal_head_and_leg.automa.json").read_text(encoding="utf-8")
    )
    manifest = _minimal_manifest_from_ir(ir)

    client = TestClient(create_app())
    res = client.post(
        "/api/export/blender-bundle",
        json={"ir": ir, "manifest": manifest, "automa": automa},
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/zip"

    with zipfile.ZipFile(io.BytesIO(res.content), "r") as zf:
        names = set(zf.namelist())
        assert "automa.json" in names
        assert "manifest.json" in names
        assert "meshes/gear_main_to_cam_driver.stl" in names
        assert "meshes/cam_head.stl" in names
        assert "meshes/part_head.stl" in names
        # Verifica STL binario valido (> 84 byte header + triangoli)
        stl_bytes = zf.read("meshes/gear_main_to_cam_driver.stl")
        assert len(stl_bytes) > 84


def test_blender_bundle_includes_3d_bevel_gears() -> None:
    ir = json.loads((GOLDEN_DIR / "wall_bevel_and_linkages.ir.json").read_text(encoding="utf-8"))
    automa = json.loads(
        (FIXTURES_DIR / "wall_bevel_and_linkages.automa.json").read_text(encoding="utf-8")
    )
    manifest = _minimal_manifest_from_ir(ir)
    # Limita ai soli conici per rendere il test velocissimo
    manifest["objects"] = [o for o in manifest["objects"] if o["category"] == "bevel_gear"]
    assert len(manifest["objects"]) == 2

    client = TestClient(create_app())
    res = client.post(
        "/api/export/blender-bundle",
        json={"ir": ir, "manifest": manifest, "automa": automa},
    )
    assert res.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res.content), "r") as zf:
        for obj in manifest["objects"]:
            data = zf.read(obj["mesh_file"])
            assert len(data) > 84
