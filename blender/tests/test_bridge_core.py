"""Test unitari e di scenario sulla logica pura di `digital_automata_bridge` (senza `bpy`)."""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

import pytest

BLENDER_DIR = Path(__file__).resolve().parents[1]
if str(BLENDER_DIR) not in sys.path:
    sys.path.insert(0, str(BLENDER_DIR))

from digital_automata_bridge.core.impact import compute_impact_report  # noqa: E402
from digital_automata_bridge.core.package import load_blender_package  # noqa: E402
from digital_automata_bridge.core.state import (  # noqa: E402
    SceneObjectState,
    plan_reimport,
)


def _sample_manifest(
    *,
    teeth_driven: int = 36,
    center_distance: float = 33.75,
    shaft_cam_pos: list[float] | None = None,
    head_attach_origin: list[float] | None = None,
    head_locked: bool = False,
    collisions: list[dict] | None = None,
) -> dict:
    cam_pos = shaft_cam_pos or [0.0, 12.0, 40.25]
    head_orig = head_attach_origin or [0.0, 14.0, 55.25]
    ratio = round(18 / teeth_driven, 6)
    return {
        "blender_manifest_version": 1,
        "schema_version": "0.6.0",
        "ir_version": 2,
        "project_name": "pedestal_head_and_leg",
        "units": "mm",
        "machine_period_deg": 720 if teeth_driven == 36 else 1800,
        "master_shaft_id": "shaft_main",
        "objects": [
            {
                "automa_id": "gear_main_to_cam_driver",
                "label": "Ruota motrice",
                "role": "mechanical",
                "category": "gear",
                "params_hash": f"hash_drv_{teeth_driven}",
                "ir_part_id": "gear_main_to_cam_driver",
                "mesh_file": "meshes/gear_main_to_cam_driver.stl",
                "frame": {
                    "origin": [-30.0, -15.0, 20.0],
                    "u": [0, 1, 0],
                    "v": [0, 0, 1],
                    "w": [1, 0, 0],
                },
                "local_mesh_offset": [0, 0, -3.0],
            },
            {
                "automa_id": "gear_main_to_cam_driven",
                "label": "Ruota condotta",
                "role": "mechanical",
                "category": "gear",
                "params_hash": f"hash_drvn_{teeth_driven}",
                "ir_part_id": "gear_main_to_cam_driven",
                "mesh_file": "meshes/gear_main_to_cam_driven.stl",
                "frame": {
                    "origin": [-30.0, cam_pos[1], cam_pos[2]],
                    "u": [0, 1, 0],
                    "v": [0, 0, 1],
                    "w": [1, 0, 0],
                },
                "local_mesh_offset": [0, 0, -3.0],
            },
            {
                "automa_id": "part_head",
                "label": "Parte part_head",
                "role": "shell",
                "category": "part",
                "params_hash": f"hash_head_{head_locked}",
                "ir_part_id": "part_head",
                "mesh_file": "meshes/part_head.stl",
                "frame": {"origin": head_orig, "u": [0, 1, 0], "v": [0, 0, 1], "w": [1, 0, 0]},
                "local_mesh_offset": [0, 0, -20.0],
                "blender": {"split": True, "locked_manual_edits": head_locked},
                "attach_control_id": "ctrl_attach_part_head",
            },
            {
                "automa_id": "leg_4bar_crank",
                "label": "Manovella gamba",
                "role": "mechanical",
                "category": "link",
                "params_hash": "hash_leg_constant",
                "ir_part_id": "leg_4bar_crank",
                "mesh_file": "meshes/leg_4bar_crank.stl",
                "frame": {
                    "origin": [96.0, -15.0, 20.0],
                    "u": [0, 1, 0],
                    "v": [0, 0, 1],
                    "w": [1, 0, 0],
                },
                "local_mesh_offset": [0, 0, -2.0],
            },
        ],
        "controls": [
            {
                "automa_id": "ctrl_shaft_shaft_cam",
                "label": "Asse shaft_cam",
                "role": "control",
                "control_kind": "shaft_axis",
                "target_id": "shaft_cam",
                "params_hash": f"hash_shaft_{teeth_driven}",
                "frame": {"origin": cam_pos, "u": [0, 1, 0], "v": [0, 0, 1], "w": [1, 0, 0]},
                "locked_by_default": True,
                "metadata": {
                    "position": cam_pos,
                    "axis": [1.0, 0.0, 0.0],
                    "span": [-40.0, 20.0],
                    "diameter": 4.0,
                    "ratio": ratio,
                },
            },
            {
                "automa_id": "ctrl_attach_part_head",
                "label": "Attacco part_head",
                "role": "control",
                "control_kind": "attach_frame",
                "target_id": "part_head",
                "params_hash": f"hash_attach_{head_orig}",
                "frame": {"origin": head_orig, "u": [0, 1, 0], "v": [0, 0, 1], "w": [1, 0, 0]},
                "locked_by_default": True,
                "metadata": {},
            },
        ],
        "transmissions": [
            {
                "id": "gear_main_to_cam",
                "kind": "spur_pair",
                "driver_shaft_id": "shaft_main",
                "driven_shaft_id": "shaft_cam",
                "teeth_driver": 18,
                "teeth_driven": teeth_driven,
                "ratio": ratio,
                "center_distance_mm": center_distance,
                "params_hash": f"tx_{teeth_driven}",
            }
        ],
        "collisions": {
            "total": len(collisions or []),
            "shell_collisions": len(collisions or []),
            "items": collisions or [],
        },
        "warnings": [],
    }


def test_load_blender_package_zip_and_dir(tmp_path: Path) -> None:
    manifest = _sample_manifest()
    zip_path = tmp_path / "pkg.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("manifest.json", json.dumps(manifest))
        zf.writestr("automa.json", json.dumps({"schema_version": "0.6.0"}))
        zf.writestr("meshes/gear_main_to_cam_driver.stl", b"solid test")

    loaded = load_blender_package(zip_path)
    assert loaded.project_name == "pedestal_head_and_leg"
    assert "meshes/gear_main_to_cam_driver.stl" in loaded.meshes

    out_dir = tmp_path / "extracted"
    out_dir.mkdir()
    extracted = loaded.extract_mesh("meshes/gear_main_to_cam_driver.stl", out_dir)
    assert extracted.read_bytes() == b"solid test"

    # Caricamento da cartella estratta
    pkg_dir = tmp_path / "folder_pkg"
    (pkg_dir / "meshes").mkdir(parents=True)
    (pkg_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (pkg_dir / "meshes" / "part_head.stl").write_bytes(b"head stl")
    loaded_dir = load_blender_package(pkg_dir)
    assert loaded_dir.meshes["meshes/part_head.stl"] == b"head stl"


def test_load_package_rejects_path_traversal(tmp_path: Path) -> None:
    manifest = _sample_manifest()
    manifest["objects"][0]["mesh_file"] = "../evil.stl"
    zip_path = tmp_path / "bad.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("manifest.json", json.dumps(manifest))
    with pytest.raises(ValueError, match="Percorso non sicuro"):
        load_blender_package(zip_path)


def test_reimport_preserves_split_and_sculpt_updates_gears_and_reports_impact() -> None:
    m1 = _sample_manifest(
        teeth_driven=36,
        center_distance=33.75,
        shaft_cam_pos=[0.0, 12.0, 40.25],
        head_attach_origin=[0.0, 14.0, 55.25],
    )
    m2 = _sample_manifest(
        teeth_driven=30,
        center_distance=30.0,
        shaft_cam_pos=[0.0, 9.0, 38.0],
        head_attach_origin=[0.0, 11.0, 53.0],
        collisions=[
            {
                "code": "mount_collision",
                "target_id": "part_head",
                "other_id": "mount",
                "theta_deg": 120.0,
                "max_penetration_mm": 1.25,
            }
        ],
    )

    # Stato scena dopo import v1 + scultura & split su part_head
    scene_state = [
        SceneObjectState(
            name="gear_main_to_cam_driver",
            automa_id="gear_main_to_cam_driver",
            params_hash="hash_drv_36",
            role="mechanical",
            mesh_digest="d1",
            imported_mesh_digest="d1",
        ),
        SceneObjectState(
            name="gear_main_to_cam_driven",
            automa_id="gear_main_to_cam_driven",
            params_hash="hash_drvn_36",
            role="mechanical",
            mesh_digest="d2",
            imported_mesh_digest="d2",
        ),
        SceneObjectState(
            name="leg_4bar_crank",
            automa_id="leg_4bar_crank",
            params_hash="hash_leg_constant",
            role="mechanical",
            mesh_digest="d3",
            imported_mesh_digest="d3",
        ),
        SceneObjectState(
            name="part_head",
            automa_id="part_head",
            params_hash="hash_head_False",
            role="shell",
            mesh_digest="sculpted_digest",
            imported_mesh_digest="orig_head_digest",
        ),
        SceneObjectState(
            name="part_head_front",
            automa_id="part_head_front",
            params_hash="hash_head_False",
            role="shell",
            split_parent="part_head",
        ),
        SceneObjectState(
            name="part_head_back",
            automa_id="part_head_back",
            params_hash="hash_head_False",
            role="shell",
            split_parent="part_head",
        ),
    ]

    decisions = plan_reimport(scene_state, m2, old_manifest=m1)
    assert decisions["gear_main_to_cam_driver"].action == "update"
    assert decisions["gear_main_to_cam_driven"].action == "update"
    assert decisions["leg_4bar_crank"].action == "unchanged"
    assert decisions["part_head"].action == "preserve"
    assert decisions["part_head"].preserve_reason == "split_in_blender"
    assert set(decisions["part_head"].split_children) == {"part_head_front", "part_head_back"}

    report = compute_impact_report(m1, m2, decisions)
    assert not report.is_initial_import
    assert report.has_impacts
    assert len(report.changed_transmissions) == 1
    assert report.changed_transmissions[0].old_teeth == (18, 36)
    assert report.changed_transmissions[0].new_teeth == (18, 30)
    assert len(report.moved_shafts) == 1
    assert report.moved_shafts[0].shaft_id == "shaft_cam"
    assert report.moved_shafts[0].position_delta_mm > 3.0
    assert len(report.moved_attachments) == 1
    assert report.moved_attachments[0].part_id == "part_head"
    assert report.moved_attachments[0].preserved is True
    assert len(report.new_shell_collisions) == 1
    assert report.new_shell_collisions[0].code == "mount_collision"

    md = report.to_markdown()
    assert "gear_main_to_cam" in md
    assert "part_head" in md
    assert "mount_collision" in md


def test_reimport_respects_locked_manual_edits() -> None:
    m1 = _sample_manifest(head_locked=True)
    m2 = _sample_manifest(head_locked=True, head_attach_origin=[0.0, 20.0, 60.0])
    scene = [
        SceneObjectState(
            name="part_head",
            automa_id="part_head",
            params_hash="old_hash",
            role="shell",
            locked=False,
            mesh_digest="same",
            imported_mesh_digest="same",
        )
    ]
    decisions = plan_reimport(scene, m2, old_manifest=m1)
    assert decisions["part_head"].action == "preserve"
    assert decisions["part_head"].preserve_reason == "locked_manual_edits"


def test_reimport_updates_when_only_driver_ratio_changes() -> None:
    """Regressione PR #33 #1: cambio rapporto a parità di interasse/frame/params_hash."""
    m1 = _sample_manifest(teeth_driven=36, center_distance=33.75)
    m2 = _sample_manifest(teeth_driven=36, center_distance=33.75)
    m1["objects"][0]["driver"] = {
        "kind": "shaft_rotation",
        "shaft_id": "shaft_cam",
        "ratio": -0.5,
        "sense": 1,
    }
    m2["objects"][0]["driver"] = {
        "kind": "shaft_rotation",
        "shaft_id": "shaft_cam",
        "ratio": -0.8,
        "sense": 1,
    }
    scene = [
        SceneObjectState(
            name="gear_main_to_cam_driver",
            automa_id="gear_main_to_cam_driver",
            params_hash=m1["objects"][0]["params_hash"],
            role="mechanical",
            mesh_digest="d1",
            imported_mesh_digest="d1",
        )
    ]
    decisions = plan_reimport(scene, m2, old_manifest=m1)
    assert decisions["gear_main_to_cam_driver"].action == "update"


def test_removed_object_with_shared_prefix_is_not_treated_as_split() -> None:
    """Regressione PR #33 #2: `shaft_cam_crank` rimosso non è uno split di `shaft_cam`."""
    m1 = _sample_manifest()
    m2 = _sample_manifest()
    m1["objects"].append(
        {
            "automa_id": "shaft_cam",
            "label": "Albero camma",
            "role": "mechanical",
            "category": "shaft",
            "params_hash": "hash_shaft_v1",
            "ir_part_id": None,
            "mesh_file": None,
            "frame": {"origin": [0, 0, 0], "u": [1, 0, 0], "v": [0, 1, 0], "w": [0, 0, 1]},
            "local_mesh_offset": [0, 0, 0],
        }
    )
    m2["objects"].append(
        {
            "automa_id": "shaft_cam",
            "label": "Albero camma",
            "role": "mechanical",
            "category": "shaft",
            "params_hash": "hash_shaft_v2",
            "ir_part_id": None,
            "mesh_file": None,
            "frame": {"origin": [0, 0, 0], "u": [1, 0, 0], "v": [0, 1, 0], "w": [0, 0, 1]},
            "local_mesh_offset": [0, 0, 0],
        }
    )
    scene = [
        SceneObjectState(
            name="shaft_cam",
            automa_id="shaft_cam",
            params_hash="hash_shaft_v1",
            role="mechanical",
            mesh_digest="s1",
            imported_mesh_digest="s1",
        ),
        SceneObjectState(
            name="shaft_cam_crank",
            automa_id="shaft_cam_crank",
            params_hash="hash_crank_old",
            role="mechanical",
            split_parent=None,
            mesh_digest="c1",
            imported_mesh_digest="c1",
        ),
    ]
    decisions = plan_reimport(scene, m2, old_manifest=m1)
    assert decisions["shaft_cam"].action == "update"
    assert decisions["shaft_cam_crank"].action == "remove"


def test_new_shell_collisions_excludes_part_to_part_collisions() -> None:
    m1 = _sample_manifest(collisions=[])
    m2 = _sample_manifest(
        collisions=[
            {
                "code": "part_collision",
                "target_id": "part_a",
                "other_id": "part_b",
                "theta_deg": 40.0,
                "max_penetration_mm": 0.5,
            },
            {
                "code": "exit_port_violation",
                "target_id": "part_head",
                "other_id": None,
                "theta_deg": 120.0,
                "max_penetration_mm": 1.0,
            },
        ]
    )
    report = compute_impact_report(m1, m2, {})
    assert len(report.new_shell_collisions) == 1
    assert report.new_shell_collisions[0].code == "exit_port_violation"
