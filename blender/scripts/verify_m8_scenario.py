"""Script di verifica end-to-end su Blender reale (4.2+ / 5.x) per il criterio "Fatto quando" M8.

Uso:
  blender --background --python blender/scripts/verify_m8_scenario.py -- \
    --pkg-v1 path/to/v1_blender.zip \
    --pkg-v2 path/to/v2_blender.zip \
    [--save-blend path/to/out.blend] \
    [--report-dir path/to/reports]
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "blender"))

import digital_automata_bridge  # noqa: E402
from digital_automata_bridge.ops.importer import (  # noqa: E402
    PROP_HASH,
    PROP_ID,
    PROP_ROLE,
    PROP_SPLIT_PARENT,
    apply_blender_package,
    compute_mesh_digest,
    export_impact_report_files,
)


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    extra = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--pkg-v1", required=True, type=Path)
    parser.add_argument("--pkg-v2", required=True, type=Path)
    parser.add_argument("--save-blend", type=Path, default=None)
    parser.add_argument("--report-dir", type=Path, default=None)
    return parser.parse_args(extra)


def _find_by_automa_id(automa_id: str) -> bpy.types.Object | None:
    for obj in bpy.data.objects:
        if obj.get(PROP_ID) == automa_id:
            return obj
    return None


def _sculpt_and_split_head(head_obj: bpy.types.Object) -> tuple[str, list[str]]:
    """Simula scultura (deformazione bmesh) e split in due pezzi su `part_head`."""
    mesh = head_obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.subdivide_edges(bm, edges=list(bm.edges), cuts=1, use_grid_fill=True)
    for v in bm.verts:
        # Deformazione organica deterministica
        v.co.z += 3.5 * math.sin(v.co.x * 0.15) * math.cos(v.co.y * 0.15)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    sculpted_digest = compute_mesh_digest(mesh)

    coll = head_obj.users_collection[0]
    split_ids: list[str] = []
    for suffix, dx in (("front", 12.0), ("back", -12.0)):
        child_mesh = mesh.copy()
        child_mesh.name = f"DA_Mesh_part_head_{suffix}"
        child_obj = bpy.data.objects.new(f"part_head_{suffix}", child_mesh)
        child_obj.matrix_world = head_obj.matrix_world.copy()
        child_obj.location.x += dx
        child_obj[PROP_ID] = f"part_head_{suffix}"
        child_obj[PROP_ROLE] = "shell"
        child_obj[PROP_SPLIT_PARENT] = "part_head"
        coll.objects.link(child_obj)
        split_ids.append(f"part_head_{suffix}")

    return sculpted_digest, split_ids


def main() -> None:
    args = _parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # 1. Verifica registrazione addon su Blender reale
    digital_automata_bridge.register()

    # 2. Import iniziale v1
    impact_v1 = apply_blender_package(args.pkg_v1)
    assert impact_v1.is_initial_import, "Il primo import deve risultare iniziale"
    assert len(impact_v1.added_objects) >= 5, f"Troppi pochi oggetti: {impact_v1.added_objects}"

    scene = bpy.context.scene
    assert abs(scene.unit_settings.scale_length - 0.001) < 1e-9, "Unità 1:1 mm non impostate"
    assert scene.unit_settings.length_unit == "MILLIMETERS", "length_unit deve essere MILLIMETERS"

    # Verifica oggetti di controllo bloccati
    ctrl_shaft = _find_by_automa_id("ctrl_shaft_shaft_cam")
    assert ctrl_shaft is not None, "ctrl_shaft_shaft_cam mancante"
    assert ctrl_shaft[PROP_ROLE] == "control"
    assert tuple(ctrl_shaft.lock_location) == (True, True, True)

    # Verifica driver angolare su theta_deg = 90°
    root_obj = _find_by_automa_id("automa_root")
    driven_v1 = _find_by_automa_id("gear_main_to_cam_driven")
    assert root_obj is not None and driven_v1 is not None
    old_driven_hash = str(driven_v1[PROP_HASH])
    root_obj["theta_deg"] = 90.0
    root_obj.update_tag()
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    angle_v1_deg = math.degrees(driven_v1.evaluated_get(dg).rotation_euler[2])
    assert abs(angle_v1_deg - 45.0) < 0.5, (
        f"Atteso +45° per rapporto +0.5 (18/36, ccw), ottenuto {angle_v1_deg}"
    )

    # 3. Scultura + split di part_head
    head_obj = _find_by_automa_id("part_head")
    assert head_obj is not None, "part_head mancante"
    sculpted_digest, split_ids = _sculpt_and_split_head(head_obj)

    # 4. Reimportazione v2 (rapporto ingranaggi cambiato)
    impact_v2 = apply_blender_package(args.pkg_v2)
    assert not impact_v2.is_initial_import, "Il secondo import deve essere una reimportazione"

    # Verifica meccanica aggiornata
    driven_v2 = _find_by_automa_id("gear_main_to_cam_driven")
    assert driven_v2 is not None
    assert str(driven_v2[PROP_HASH]) != old_driven_hash, "Ruota condotta non aggiornata"
    assert "gear_main_to_cam_driven" in impact_v2.updated_objects

    # Verifica nuovo rapporto nel driver (18/30 = 0.6 -> a 90° deve ruotare di 54°)
    root_obj["theta_deg"] = 90.0
    root_obj.update_tag()
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    angle_v2_deg = math.degrees(driven_v2.evaluated_get(dg).rotation_euler[2])
    assert abs(angle_v2_deg - 54.0) < 0.5, (
        f"Atteso +54° per rapporto +0.6 (18/30, ccw), ottenuto {angle_v2_deg}"
    )

    # Verifica scultura e split conservati
    head_after = _find_by_automa_id("part_head")
    assert head_after is not None
    assert compute_mesh_digest(head_after.data) == sculpted_digest, (
        "La scultura di part_head è stata alterata!"
    )
    for sid in split_ids:
        assert _find_by_automa_id(sid) is not None, (
            f"Pezzo split '{sid}' perso alla reimportazione!"
        )

    # Verifica report d'impatto
    assert any(t.transmission_id == "gear_main_to_cam" for t in impact_v2.changed_transmissions), (
        "Report d'impatto: cambio trasmissione gear_main_to_cam non segnalato"
    )
    assert any(s.shaft_id == "shaft_cam" for s in impact_v2.moved_shafts), (
        "Report d'impatto: spostamento shaft_cam non segnalato"
    )
    assert any(p.automa_id == "part_head" for p in impact_v2.preserved_objects), (
        "Report d'impatto: preservazione part_head non segnalata"
    )

    if args.report_dir is not None:
        export_impact_report_files(impact_v2, args.report_dir)

    if args.save_blend is not None:
        args.save_blend.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.save_blend))

    digital_automata_bridge.unregister()
    print("VERIFY_M8_OK")
    print(impact_v2.to_markdown())


if __name__ == "__main__":
    main()
