"""Verifica end-to-end M9 su Blender reale (4.2+ / 5.x):
- animazione completa (Action nativi + keyframe per bielle, bilancieri e parti mobili);
- sblocco controlli, spostamento `exit_port` e `ground_pivot`, nuova parte decorativa;
- esportazione `automa.patch.json` (RFC 6902, D009/D018).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "blender"))

import digital_automata_bridge  # noqa: E402
from digital_automata_bridge.ops.exporter import export_patch_file  # noqa: E402
from digital_automata_bridge.ops.importer import (  # noqa: E402
    PROP_ATTACH_TARGET,
    PROP_ID,
    PROP_LOCKED,
    PROP_NEW_PART,
    PROP_PROJECT,
    PROP_ROLE,
    apply_blender_package,
    evaluate_sampled_objects_at_theta,
)


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    extra = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--pkg", required=True, type=Path)
    parser.add_argument("--patch-out", required=True, type=Path)
    parser.add_argument("--save-blend", type=Path, default=None)
    return parser.parse_args(extra)


def _find_by_automa_id(automa_id: str) -> bpy.types.Object | None:
    for obj in bpy.data.objects:
        if obj.get(PROP_ID) == automa_id:
            return obj
    return None


def main() -> None:
    args = _parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    digital_automata_bridge.register()

    impact = apply_blender_package(args.pkg)
    assert impact.is_initial_import

    scene = bpy.context.scene
    root_coll = bpy.data.collections.get(f"DA_{impact.project_name}")
    assert root_coll is not None

    # 1. Verifica animazione completa su bielle, bilancieri e parti mobili (non fermi a θ = 0!)
    coupler = _find_by_automa_id("leg_4bar_coupler")
    head = _find_by_automa_id("part_head")
    assert coupler is not None and head is not None
    assert coupler.animation_data is not None and coupler.animation_data.action is not None, (
        "leg_4bar_coupler deve avere un Action nativo!"
    )
    assert head.animation_data is not None and head.animation_data.action is not None, (
        "part_head deve avere un Action nativo!"
    )

    loc_coupler_0 = coupler.location.copy()
    loc_head_0 = head.location.copy()

    # Avanza la timeline a metà periodo (θ = 360° per pedestal_head_and_leg → cam_head al picco!)
    mid_frame = (scene.frame_start + scene.frame_end) // 2
    scene.frame_set(mid_frame)
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    loc_head_mid = head.evaluated_get(dg).matrix_world.translation.copy()
    delta_head = (loc_head_mid - loc_head_0).length
    assert delta_head > 4.0, (
        f"part_head deve sollevarsi a metà periodo (atteso ~6 mm, Δ={delta_head:.2f})"
    )

    # Verifica anche evaluate_sampled_objects_at_theta a θ = 90°
    scene.frame_set(1)
    n_eval = evaluate_sampled_objects_at_theta(root_coll, 90.0, 720.0)
    assert n_eval >= 4
    assert (coupler.location - loc_coupler_0).length > 1.0, (
        "leg_4bar_coupler deve muoversi a θ = 90°!"
    )

    # Ripristina a θ = 0 prima di modificare i controlli
    scene.frame_set(1)
    evaluate_sampled_objects_at_theta(root_coll, 0.0, 720.0)

    # 2. Sblocca controlli e sposta un exit_port + ground_pivot
    port_ctrl = _find_by_automa_id("ctrl_exit_port_port_follower_rod")
    pivot_ctrl = _find_by_automa_id("ctrl_pivot_leg_4bar")
    assert port_ctrl is not None and pivot_ctrl is not None

    for ctrl in (port_ctrl, pivot_ctrl):
        ctrl.lock_location = (False, False, False)
        ctrl.lock_rotation = (False, False, False)
        ctrl.lock_scale = (False, False, False)

    port_ctrl.scale = (1.25, 1.25, 1.0)
    pivot_ctrl.location.y += 1.0
    pivot_ctrl.location.z += 1.0
    bpy.context.view_layer.update()

    # 3. Aggiunge una nuova parte decorativa taggata su `cam_head.follower`
    mesh = bpy.data.meshes.new("DA_Mesh_part_crest")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=10.0)
    bm.to_mesh(mesh)
    bm.free()
    crest = bpy.data.objects.new("part_crest", mesh)
    crest.location = (0.0, 14.0, 123.25)
    crest[PROP_ID] = "part_crest"
    crest[PROP_ROLE] = "shell"
    crest[PROP_PROJECT] = impact.project_name
    crest[PROP_LOCKED] = True
    crest[PROP_NEW_PART] = True
    crest[PROP_ATTACH_TARGET] = json.dumps({"mechanism_id": "cam_head", "member": "follower"})
    crest["automa_attach_control_id"] = "ctrl_attach_part_head"
    shell_coll = bpy.data.collections.get(f"DA_{impact.project_name}_Shell") or root_coll
    shell_coll.objects.link(crest)
    bpy.context.view_layer.update()

    # 4. Sposta volutamente la timeline a metà periodo prima di esportare:
    # `export_patch_file` deve valutare a θ = 0 e poi ripristinare `mid_frame`.
    scene.frame_set(mid_frame)
    bpy.context.view_layer.update()
    patch = export_patch_file(root_coll, args.patch_out, scene=scene)
    assert scene.frame_current == mid_frame, (
        f"Il fotogramma corrente non è stato ripristinato ({scene.frame_current} != {mid_frame})"
    )
    paths = {op["path"] for op in patch["operations"]}
    assert "/mount/exit_ports/0/radius" in paths, f"Manca radius in {paths}"
    assert "/mechanisms/1/ground_pivot" in paths, f"Manca ground_pivot in {paths}"
    assert "/parts/-" in paths, f"Manca nuova parte in {paths}"

    if args.save_blend is not None:
        args.save_blend.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.save_blend))

    digital_automata_bridge.unregister()
    print(f"VERIFY_M9_OK ({len(patch['operations'])} operazioni esportate in {args.patch_out})")


if __name__ == "__main__":
    main()
