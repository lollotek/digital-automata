"""Test unitari puri (senza Blender) per il generatore `automa.patch.json` (M9, D009, D018)."""

from __future__ import annotations

import sys
from pathlib import Path

BLENDER_DIR = Path(__file__).resolve().parents[1]
if str(BLENDER_DIR) not in sys.path:
    sys.path.insert(0, str(BLENDER_DIR))

from digital_automata_bridge.core.patch import (  # noqa: E402
    PATCH_VERSION,
    ControlTransformState,
    NewDecorativePartState,
    build_automa_patch,
)
from digital_automata_bridge.core.state import SceneObjectState  # noqa: E402


def _sample_manifest() -> dict:
    return {
        "blender_manifest_version": 2,
        "schema_version": "0.7.0",
        "project_name": "pedestal_head_and_leg",
        "controls": [
            {
                "automa_id": "ctrl_safe_zone",
                "control_kind": "safe_zone",
                "target_id": "mount",
                "json_pointer_base": "/mount/safe_zone",
                "frame": {
                    "origin": [0.0, 0.0, 35.0],
                    "u": [1.0, 0.0, 0.0],
                    "v": [0.0, 1.0, 0.0],
                    "w": [0.0, 0.0, 1.0],
                },
                "metadata": {
                    "shape": "box",
                    "size": [160.0, 96.0, 60.0],
                    "min": [-80.0, -48.0, 5.0],
                    "max": [80.0, 48.0, 65.0],
                },
            },
            {
                "automa_id": "ctrl_exit_port_port_follower_rod",
                "control_kind": "exit_port",
                "target_id": "port_follower_rod",
                "json_pointer_base": "/mount/exit_ports/0",
                "frame": {
                    "origin": [0.0, 14.0, 70.0],
                    "u": [1.0, 0.0, 0.0],
                    "v": [0.0, 1.0, 0.0],
                    "w": [0.0, 0.0, 1.0],
                },
                "metadata": {
                    "shape": "cylinder",
                    "radius": 4.0,
                    "length": 12.0,
                },
            },
            {
                "automa_id": "ctrl_pivot_leg_4bar",
                "control_kind": "ground_pivot",
                "target_id": "leg_4bar",
                "json_pointer_base": "/mechanisms/1",
                "frame": {
                    "origin": [96.0, 23.0, 20.0],
                    "u": [0.0, 1.0, 0.0],
                    "v": [0.0, 0.0, 1.0],
                    "w": [1.0, 0.0, 0.0],
                },
                "metadata": {
                    "pivot_field": "ground_pivot",
                    "ground_pivot_2d": [38.0, 0.0],
                    "plane": {
                        "origin": [96.0, -15.0, 20.0],
                        "u": [0.0, 1.0, 0.0],
                        "v": [0.0, 0.0, 1.0],
                        "w": [1.0, 0.0, 0.0],
                    },
                },
            },
            {
                "automa_id": "ctrl_attach_part_head",
                "control_kind": "attach_frame",
                "target_id": "part_head",
                "json_pointer_base": "/parts/0",
                "frame": {
                    "origin": [0.0, 14.0, 55.25],
                    "u": [0.0, 0.0, 1.0],
                    "v": [0.0, -1.0, 0.0],
                    "w": [1.0, 0.0, 0.0],
                },
                "metadata": {
                    "proxy_offset": [45.0, 0.0, 0.0],
                },
            },
        ],
    }


def _sample_automa() -> dict:
    return {
        "schema_version": "0.7.0",
        "meta": {"name": "pedestal_head_and_leg"},
        "parts": [
            {
                "id": "part_head",
                "blender": {"split": False, "locked_manual_edits": False, "role": "shell"},
            }
        ],
    }


def test_patch_vuota_se_controlli_invariati() -> None:
    manifest = _sample_manifest()
    states = [
        ControlTransformState(
            automa_id=c["automa_id"],
            control_kind=c["control_kind"],
            target_id=c["target_id"],
            origin=tuple(c["frame"]["origin"]),
            u=tuple(c["frame"]["u"]),
            v=tuple(c["frame"]["v"]),
            w=tuple(c["frame"]["w"]),
        )
        for c in manifest["controls"]
    ]
    patch = build_automa_patch(manifest, _sample_automa(), states)
    assert patch["patch_version"] == PATCH_VERSION
    assert patch["operations"] == []


def test_patch_genera_operazioni_rfc6902_per_exit_port_pivot_attach_e_nuova_parte() -> None:
    manifest = _sample_manifest()
    states = [
        # Sposta +5 mm in X e scala raggio 1.25x (4 → 5 mm)
        ControlTransformState(
            automa_id="ctrl_exit_port_port_follower_rod",
            control_kind="exit_port",
            target_id="port_follower_rod",
            origin=(5.0, 14.0, 70.0),
            u=(1.0, 0.0, 0.0),
            v=(0.0, 1.0, 0.0),
            w=(0.0, 0.0, 1.0),
            scale=(1.25, 1.25, 1.0),
        ),
        # Sposta ground_pivot di (+2, +1) nel piano (u=+Y, v=+Z) + 1 mm fuori piano (warning)
        ControlTransformState(
            automa_id="ctrl_pivot_leg_4bar",
            control_kind="ground_pivot",
            target_id="leg_4bar",
            origin=(97.0, 25.0, 21.0),
            u=(0.0, 1.0, 0.0),
            v=(0.0, 0.0, 1.0),
            w=(1.0, 0.0, 0.0),
        ),
        # Sposta attach_frame di +2 mm lungo u (= +Z mondo) → proxy.offset [45,0,0] → [47,0,0]
        ControlTransformState(
            automa_id="ctrl_attach_part_head",
            control_kind="attach_frame",
            target_id="part_head",
            origin=(0.0, 14.0, 57.25),
            u=(0.0, 0.0, 1.0),
            v=(0.0, -1.0, 0.0),
            w=(1.0, 0.0, 0.0),
        ),
    ]
    scene_states = [
        SceneObjectState(
            name="part_head",
            automa_id="part_head",
            params_hash="h1",
            role="shell",
            locked=True,
        ),
        SceneObjectState(
            name="part_head_front",
            automa_id="part_head_front",
            params_hash="h1",
            role="shell",
            locked=True,
            split_parent="part_head",
        ),
    ]
    new_parts = [
        NewDecorativePartState(
            part_id="part_crest",
            attach={"mechanism_id": "cam_head", "member": "follower"},
            box_size=(14.0, 10.0, 12.0),
            offset_in_attach=(68.0, 0.0, 0.0),
        )
    ]

    patch = build_automa_patch(
        manifest,
        _sample_automa(),
        states,
        scene_object_states=scene_states,
        new_decorative_parts=new_parts,
    )
    ops_by_path = {op["path"]: op for op in patch["operations"]}

    assert ops_by_path["/mount/exit_ports/0/position"]["value"] == [5.0, 14.0, 70.0]
    assert ops_by_path["/mount/exit_ports/0/radius"]["value"] == 5.0
    assert ops_by_path["/mechanisms/1/ground_pivot"]["value"] == [40.0, 1.0]
    assert ops_by_path["/parts/0/proxy/offset"]["value"] == [47.0, 0.0, 0.0]
    assert ops_by_path["/parts/0/blender/locked_manual_edits"]["value"] is True
    assert ops_by_path["/parts/0/blender/split"]["value"] is True
    assert ops_by_path["/parts/-"]["op"] == "add"
    assert ops_by_path["/parts/-"]["value"]["id"] == "part_crest"
    assert len(patch["warnings"]) == 1
