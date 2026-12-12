"""Importatore e reimportatore `bpy` per Blender 4.2+ / 5.x (M8, D009, D017)."""

from __future__ import annotations

import hashlib
import json
import math
import tempfile
from pathlib import Path
from typing import Any

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector

from ..core.impact import ImpactReport, compute_impact_report
from ..core.package import LoadedPackage, load_blender_package
from ..core.state import SceneObjectState, plan_reimport

PROP_ID = "automa_id"
PROP_HASH = "params_hash"
PROP_ROLE = "role"
PROP_PROJECT = "automa_project"
PROP_LOCKED = "automa_locked"
PROP_SPLIT_PARENT = "automa_split_parent"
PROP_IMPORTED_DIGEST = "automa_imported_mesh_digest"
PROP_LAST_MANIFEST = "da_last_manifest_json"
PROP_LAST_AUTOMA = "da_last_automa_json"
PROP_LAST_IMPACT = "da_last_impact_json"
PROP_LAST_IMPACT_MD = "da_last_impact_md"
PROP_ANIM_JSON = "da_sampled_anim_json"
PROP_NEW_PART = "automa_new_part"
PROP_ATTACH_TARGET = "automa_attach_target_json"


def _frame_to_matrix(frame: dict[str, Any]) -> Matrix:
    u = frame["u"]
    v = frame["v"]
    w = frame["w"]
    o = frame["origin"]
    return Matrix(
        (
            (float(u[0]), float(v[0]), float(w[0]), float(o[0])),
            (float(u[1]), float(v[1]), float(w[1]), float(o[1])),
            (float(u[2]), float(v[2]), float(w[2]), float(o[2])),
            (0.0, 0.0, 0.0, 1.0),
        )
    )


def compute_mesh_digest(mesh: bpy.types.Mesh) -> str:
    """Calcola un digest stabile e veloce della geometria mesh per rilevare scultura/edit."""
    n_verts = len(mesh.vertices)
    n_polys = len(mesh.polygons)
    if n_verts == 0:
        return "empty"
    sx = sy = sz = 0.0
    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    for vert in mesh.vertices:
        x, y, z = vert.co.x, vert.co.y, vert.co.z
        sx += x
        sy += y
        sz += z
        if x < min_x:
            min_x = x
        if y < min_y:
            min_y = y
        if z < min_z:
            min_z = z
        if x > max_x:
            max_x = x
        if y > max_y:
            max_y = y
        if z > max_z:
            max_z = z
    payload = (
        f"{n_verts}:{n_polys}:"
        f"{sx:.3f},{sy:.3f},{sz:.3f}:"
        f"{min_x:.3f},{min_y:.3f},{min_z:.3f}:"
        f"{max_x:.3f},{max_y:.3f},{max_z:.3f}"
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _configure_scene_mm(scene: bpy.types.Scene) -> None:
    """Imposta la scena Blender in millimetri 1:1 (1 BU = 1 mm)."""
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 0.001
    scene.unit_settings.length_unit = "MILLIMETERS"
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.clip_start = 0.5
                        space.clip_end = 10000.0


def _ensure_collection(name: str, parent: bpy.types.Collection) -> bpy.types.Collection:
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(name)
        parent.children.link(coll)
    elif coll.name not in parent.children:
        parent.children.link(coll)
    return coll


def _link_only_to(obj: bpy.types.Object, target: bpy.types.Collection) -> None:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    target.objects.link(obj)


def _create_proxy_mesh(name: str, proxy: dict[str, Any]) -> bpy.types.Mesh:
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    shape = proxy.get("shape", "box")
    if shape == "box":
        sx, sy, sz = (float(x) for x in proxy["size"])
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=Vector((sx, sy, sz)), verts=bm.verts)
    elif shape == "cylinder":
        radius = float(proxy["radius"])
        height = float(proxy["height"])
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=32,
            radius1=radius,
            radius2=radius,
            depth=height,
        )
    else:
        sx, sy = (float(x) for x in proxy["size"])
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.5)
        bmesh.ops.scale(bm, vec=Vector((sx, sy, 1.0)), verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return mesh


def _view3d_override() -> dict[str, Any] | None:
    wm = bpy.context.window_manager
    if wm is None:
        return None
    for win in wm.windows:
        if win.screen is None:
            continue
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                region = next((r for r in area.regions if r.type == "WINDOW"), None)
                return {"window": win, "screen": win.screen, "area": area, "region": region}
    return None


def _import_stl_mesh(stl_path: Path, mesh_name: str) -> bpy.types.Mesh:
    before = set(bpy.data.objects)
    override = _view3d_override()
    if override is not None:
        with bpy.context.temp_override(**override):
            bpy.ops.wm.stl_import(filepath=str(stl_path), global_scale=1.0)
    else:
        bpy.ops.wm.stl_import(filepath=str(stl_path), global_scale=1.0)
    created = [obj for obj in bpy.data.objects if obj not in before]
    if not created:
        raise RuntimeError(f"Importazione STL non ha creato oggetti: {stl_path}")
    src_obj = created[0]
    mesh = src_obj.data.copy()
    mesh.name = mesh_name
    for obj in created:
        old_data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if old_data and old_data.users == 0:
            bpy.data.meshes.remove(old_data)
    return mesh


def _collect_scene_states(
    root_coll: bpy.types.Collection,
) -> tuple[
    list[SceneObjectState],
    dict[str, bpy.types.Object],
]:
    states: list[SceneObjectState] = []
    by_id: dict[str, bpy.types.Object] = {}
    for obj in root_coll.all_objects:
        if PROP_ID not in obj:
            continue
        aid = str(obj[PROP_ID])
        role = str(obj.get(PROP_ROLE, "mechanical"))
        mesh_digest = (
            compute_mesh_digest(obj.data)
            if obj.type == "MESH" and isinstance(obj.data, bpy.types.Mesh)
            else None
        )
        state = SceneObjectState(
            name=obj.name,
            automa_id=aid,
            params_hash=str(obj.get(PROP_HASH, "")),
            role=role,
            locked=bool(obj.get(PROP_LOCKED, False)),
            split_parent=str(obj[PROP_SPLIT_PARENT]) if PROP_SPLIT_PARENT in obj else None,
            mesh_digest=mesh_digest,
            imported_mesh_digest=(
                str(obj[PROP_IMPORTED_DIGEST]) if PROP_IMPORTED_DIGEST in obj else None
            ),
        )
        states.append(state)
        if aid not in by_id:
            by_id[aid] = obj
    return states, by_id


def _ensure_root_controller(
    project_name: str,
    machine_period_deg: float,
    controls_coll: bpy.types.Collection,
) -> bpy.types.Object:
    ctrl_name = f"DA_Root_{project_name}"
    root_obj = bpy.data.objects.get(ctrl_name)
    if root_obj is None:
        root_obj = bpy.data.objects.new(ctrl_name, None)
        root_obj.empty_display_type = "PLAIN_AXES"
        root_obj.empty_display_size = 15.0
        _link_only_to(root_obj, controls_coll)
    root_obj[PROP_ID] = "automa_root"
    root_obj[PROP_ROLE] = "control"
    root_obj[PROP_PROJECT] = project_name
    if "theta_deg" not in root_obj:
        root_obj["theta_deg"] = 0.0
    root_obj["machine_period_deg"] = float(machine_period_deg)
    ui = root_obj.id_properties_ui("theta_deg")
    ui.update(
        min=0.0,
        max=max(360.0, float(machine_period_deg)),
        soft_min=0.0,
        soft_max=float(machine_period_deg),
    )
    root_obj.lock_location = (True, True, True)
    root_obj.lock_rotation = (True, True, True)
    root_obj.lock_scale = (True, True, True)
    return root_obj


def _iter_action_fcurves(action: Any) -> list[Any]:
    """Compatibilità Blender 4.x (`action.fcurves`) e 5.x (Action a layer/channelbag)."""
    fcurves = getattr(action, "fcurves", None)
    if fcurves is not None:
        return list(fcurves)
    result: list[Any] = []
    for layer in getattr(action, "layers", []):
        for strip in getattr(layer, "strips", []):
            for bag in getattr(strip, "channelbags", []):
                result.extend(getattr(bag, "fcurves", []))
    return result


def _attach_sampled_animation(
    obj: bpy.types.Object,
    anim: dict[str, Any],
) -> None:
    """Crea un Action nativo Blender con keyframe (posizione + quaternione) sul periodo macchina."""
    samples = anim.get("samples")
    if not isinstance(samples, list) or len(samples) < 2:
        return
    step_deg = max(1e-6, float(anim.get("step_deg", 5.0)))

    # Rimuove eventuali animazioni/driver precedenti sull'oggetto
    if obj.animation_data is not None:
        obj.animation_data_clear()

    obj.rotation_mode = "QUATERNION"
    for sample in samples:
        theta = float(sample["theta_deg"])
        frame = 1.0 + theta / step_deg
        orig = sample["origin"]
        quat = sample["quat_wxyz"]
        obj.location = (float(orig[0]), float(orig[1]), float(orig[2]))
        obj.rotation_quaternion = (
            float(quat[0]),
            float(quat[1]),
            float(quat[2]),
            float(quat[3]),
        )
        obj.keyframe_insert(data_path="location", frame=frame)
        obj.keyframe_insert(data_path="rotation_quaternion", frame=frame)

    # Ripristina lo stato a θ = 0
    first = samples[0]
    obj.location = (float(first["origin"][0]), float(first["origin"][1]), float(first["origin"][2]))
    obj.rotation_quaternion = (
        float(first["quat_wxyz"][0]),
        float(first["quat_wxyz"][1]),
        float(first["quat_wxyz"][2]),
        float(first["quat_wxyz"][3]),
    )

    if obj.animation_data and obj.animation_data.action:
        obj.animation_data.action.name = f"DA_Anim_{obj.get(PROP_ID, obj.name)}"
        for fc in _iter_action_fcurves(obj.animation_data.action):
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR"
            if not any(m.type == "CYCLES" for m in fc.modifiers):
                fc.modifiers.new(type="CYCLES")

    obj[PROP_ANIM_JSON] = json.dumps(anim, separators=(",", ":"))


def _setup_root_timeline_action(
    root_obj: bpy.types.Object,
    scene: bpy.types.Scene,
    machine_period_deg: float,
    step_deg: float,
) -> None:
    """Collega `DA_Root["theta_deg"]` alla timeline di Blender così Play anima tutta la scena."""
    safe_step = max(1e-6, float(step_deg))
    end_frame = 1 + max(1, round(machine_period_deg / safe_step))
    scene.frame_start = 1
    scene.frame_end = end_frame
    scene.frame_set(1)

    if root_obj.animation_data is not None:
        root_obj.animation_data_clear()

    root_obj["theta_deg"] = 0.0
    root_obj.keyframe_insert(data_path='["theta_deg"]', frame=1)
    root_obj["theta_deg"] = float(machine_period_deg)
    root_obj.keyframe_insert(data_path='["theta_deg"]', frame=end_frame)
    root_obj["theta_deg"] = 0.0

    if root_obj.animation_data and root_obj.animation_data.action:
        root_obj.animation_data.action.name = f"DA_Timeline_{root_obj.get(PROP_PROJECT, 'automa')}"
        for fc in _iter_action_fcurves(root_obj.animation_data.action):
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR"
            if not any(m.type == "CYCLES" for m in fc.modifiers):
                fc.modifiers.new(type="CYCLES")


def evaluate_sampled_objects_at_theta(
    root_coll: bpy.types.Collection,
    theta_deg: float,
    machine_period_deg: float,
) -> int:
    """Aggiorna gli oggetti con animazione campionata alla posa interpolata per `theta_deg`."""
    period = max(1e-6, float(machine_period_deg))
    wrapped = float(theta_deg) % period
    updated = 0
    for obj in root_coll.all_objects:
        raw_anim = obj.get(PROP_ANIM_JSON)
        if not raw_anim:
            continue
        try:
            anim = json.loads(str(raw_anim))
        except json.JSONDecodeError:
            continue
        samples = anim.get("samples")
        if not isinstance(samples, list) or len(samples) < 2:
            continue
        # Trova l'intervallo [s0, s1] che racchiude `wrapped`
        s0 = samples[0]
        s1 = samples[-1]
        for idx in range(len(samples) - 1):
            a = samples[idx]
            b = samples[idx + 1]
            if float(a["theta_deg"]) <= wrapped <= float(b["theta_deg"]):
                s0, s1 = a, b
                break
        t0 = float(s0["theta_deg"])
        t1 = float(s1["theta_deg"])
        u = 0.0 if abs(t1 - t0) < 1e-9 else (wrapped - t0) / (t1 - t0)
        p0 = Vector(s0["origin"])
        p1 = Vector(s1["origin"])
        q0 = Quaternion(s0["quat_wxyz"])
        q1 = Quaternion(s1["quat_wxyz"])
        obj.rotation_mode = "QUATERNION"
        obj.location = p0.lerp(p1, u)
        obj.rotation_quaternion = q0.slerp(q1, u)
        updated += 1
    return updated


def _attach_rotation_driver(
    obj: bpy.types.Object,
    root_obj: bpy.types.Object,
    ratio: float,
    sense: int,
) -> None:
    obj.rotation_mode = "XYZ"
    obj.driver_remove("rotation_euler", 2)
    fcurve = obj.driver_add("rotation_euler", 2)
    drv = fcurve.driver
    drv.type = "SCRIPTED"
    for v in list(drv.variables):
        drv.variables.remove(v)
    var = drv.variables.new()
    var.name = "theta"
    var.type = "SINGLE_PROP"
    target = var.targets[0]
    target.id_type = "OBJECT"
    target.id = root_obj
    target.data_path = '["theta_deg"]'
    rad_per_deg = math.radians(ratio * int(sense))
    drv.expression = f"theta * ({rad_per_deg:.10f})"


def _sync_control_object(
    ctrl: dict[str, Any],
    project_name: str,
    controls_coll: bpy.types.Collection,
    existing_by_id: dict[str, bpy.types.Object],
) -> None:
    aid = str(ctrl["automa_id"])
    kind = str(ctrl.get("control_kind", "attach_frame"))
    meta = ctrl.get("metadata", {})
    obj = existing_by_id.get(aid)
    mat = _frame_to_matrix(ctrl["frame"])

    if kind in ("safe_zone", "forbidden_zone", "exit_port"):
        shape = meta.get("shape", "box")
        proxy = (
            {"shape": "cylinder", "radius": meta["radius"], "height": meta["length"]}
            if shape == "cylinder"
            else {"shape": "box", "size": meta.get("size", [10.0, 10.0, 10.0])}
        )
        mesh = _create_proxy_mesh(f"DA_Mesh_{aid}", proxy)
        if obj is None:
            obj = bpy.data.objects.new(aid, mesh)
            _link_only_to(obj, controls_coll)
        else:
            old_mesh = obj.data
            obj.data = mesh
            if old_mesh and old_mesh.users == 0:
                bpy.data.meshes.remove(old_mesh)
        obj.display_type = "WIRE"
        obj.hide_render = True
    else:
        if obj is None:
            obj = bpy.data.objects.new(aid, None)
            _link_only_to(obj, controls_coll)
        obj.empty_display_type = "SINGLE_ARROW" if kind == "shaft_axis" else "ARROWS"
        obj.empty_display_size = 12.0 if kind == "shaft_axis" else 8.0

    obj.matrix_world = mat
    obj[PROP_ID] = aid
    obj[PROP_HASH] = str(ctrl.get("params_hash", ""))
    obj[PROP_ROLE] = "control"
    obj[PROP_PROJECT] = project_name
    obj["control_kind"] = kind
    obj["target_id"] = str(ctrl.get("target_id", ""))
    # Oggetti di controllo bloccati di default (D009 — predisposti per fase bidirezionale)
    obj.lock_location = (True, True, True)
    obj.lock_rotation = (True, True, True)
    obj.lock_scale = (True, True, True)


def _ensure_pivot_parent(
    aid: str,
    frame_mat: Matrix,
    controls_coll: bpy.types.Collection,
    project_name: str,
) -> bpy.types.Object:
    pivot_name = f"DA_Pivot_{aid}"
    pivot = bpy.data.objects.get(pivot_name)
    if pivot is None:
        pivot = bpy.data.objects.new(pivot_name, None)
        pivot.empty_display_type = "PLAIN_AXES"
        pivot.empty_display_size = 4.0
        _link_only_to(pivot, controls_coll)
    pivot.matrix_world = frame_mat
    pivot[PROP_ROLE] = "control"
    pivot[PROP_PROJECT] = project_name
    pivot.lock_location = (True, True, True)
    pivot.lock_rotation = (True, True, True)
    pivot.lock_scale = (True, True, True)
    return pivot


def apply_blender_package(
    package_or_path: LoadedPackage | str | Path,
    scene: bpy.types.Scene | None = None,
) -> ImpactReport:
    """Importa o reimporta un pacchetto Blender nella scena attiva e restituisce l'ImpactReport."""
    pkg = (
        package_or_path
        if isinstance(package_or_path, LoadedPackage)
        else load_blender_package(package_or_path)
    )
    target_scene = scene or bpy.context.scene
    _configure_scene_mm(target_scene)

    manifest = pkg.manifest
    project_name = pkg.project_name

    root_coll = _ensure_collection(f"DA_{project_name}", target_scene.collection)
    mech_coll = _ensure_collection(f"DA_{project_name}_Mechanical", root_coll)
    shell_coll = _ensure_collection(f"DA_{project_name}_Shell", root_coll)
    ctrl_coll = _ensure_collection(f"DA_{project_name}_Controls", root_coll)

    old_manifest: dict[str, Any] | None = None
    if PROP_LAST_MANIFEST in root_coll:
        try:
            old_manifest = json.loads(str(root_coll[PROP_LAST_MANIFEST]))
        except json.JSONDecodeError:
            old_manifest = None

    scene_states, existing_by_id = _collect_scene_states(root_coll)
    decisions = plan_reimport(scene_states, manifest, old_manifest=old_manifest)
    impact = compute_impact_report(old_manifest, manifest, decisions)

    machine_period = float(manifest.get("machine_period_deg", 360.0))
    anim_step = float(manifest.get("animation_step_deg", 5.0))
    root_obj = _ensure_root_controller(
        project_name,
        machine_period,
        ctrl_coll,
    )
    if int(manifest.get("blender_manifest_version", 1)) >= 2:
        _setup_root_timeline_action(root_obj, target_scene, machine_period, anim_step)

    # 1. Aggiorna / crea tutti gli oggetti di controllo
    for ctrl in manifest.get("controls", []):
        if isinstance(ctrl, dict):
            _sync_control_object(ctrl, project_name, ctrl_coll, existing_by_id)

    # 2. Applica le decisioni sugli oggetti meccanici e shell
    with tempfile.TemporaryDirectory(prefix="da_bridge_") as tmp:
        tmp_dir = Path(tmp)
        for m_obj in manifest.get("objects", []):
            if not isinstance(m_obj, dict):
                continue
            aid = str(m_obj["automa_id"])
            dec = decisions.get(aid)
            if dec is None or dec.action in ("preserve", "unchanged"):
                continue

            role = str(m_obj.get("role", "mechanical"))
            dest_coll = shell_coll if role == "shell" else mech_coll
            frame_mat = _frame_to_matrix(m_obj["frame"])
            local_off = m_obj.get("local_mesh_offset", [0.0, 0.0, 0.0])
            off_vec = Vector((float(local_off[0]), float(local_off[1]), float(local_off[2])))

            mesh_file = m_obj.get("mesh_file")
            if isinstance(mesh_file, str) and mesh_file:
                stl_path = pkg.extract_mesh(mesh_file, tmp_dir)
                new_mesh = _import_stl_mesh(stl_path, f"DA_Mesh_{aid}")
            elif isinstance(m_obj.get("proxy"), dict):
                new_mesh = _create_proxy_mesh(f"DA_Mesh_{aid}", m_obj["proxy"])
            else:
                continue

            if off_vec.length > 1e-9:
                new_mesh.transform(Matrix.Translation(off_vec))
                new_mesh.update()

            digest = compute_mesh_digest(new_mesh)
            existing = existing_by_id.get(aid)
            if existing is not None and existing.type == "MESH":
                old_mesh = existing.data
                existing.data = new_mesh
                if old_mesh and old_mesh.users == 0:
                    bpy.data.meshes.remove(old_mesh)
                obj = existing
            else:
                obj = bpy.data.objects.new(aid, new_mesh)
                _link_only_to(obj, dest_coll)

            driver = m_obj.get("driver")
            animation = m_obj.get("animation")
            if isinstance(driver, dict) and driver.get("kind") == "shaft_rotation":
                pivot = _ensure_pivot_parent(aid, frame_mat, ctrl_coll, project_name)
                obj.parent = pivot
                obj.matrix_parent_inverse = Matrix.Identity(4)
                obj.location = (0.0, 0.0, 0.0)
                obj.rotation_euler = (0.0, 0.0, 0.0)
                obj.scale = (1.0, 1.0, 1.0)
                _attach_rotation_driver(
                    obj,
                    root_obj,
                    float(driver.get("ratio", 0.0)),
                    int(driver.get("sense", 1)),
                )
            elif isinstance(animation, dict) and animation.get("kind") == "sampled_frames":
                obj.parent = None
                obj.matrix_world = frame_mat
                _attach_sampled_animation(obj, animation)
            else:
                obj.parent = None
                obj.matrix_world = frame_mat

            blender_meta = m_obj.get("blender") if isinstance(m_obj.get("blender"), dict) else {}
            obj[PROP_ID] = aid
            obj[PROP_HASH] = str(m_obj.get("params_hash", ""))
            obj[PROP_ROLE] = role
            obj[PROP_PROJECT] = project_name
            obj[PROP_LOCKED] = bool(blender_meta.get("locked_manual_edits", False))
            obj[PROP_IMPORTED_DIGEST] = digest

    # 3. Rimuovi gli oggetti non protetti eliminati dal progetto (e i relativi pivot orfani)
    for aid, dec in decisions.items():
        if dec.action != "remove":
            continue
        obj = existing_by_id.get(aid)
        if obj is not None:
            old_mesh = obj.data if obj.type == "MESH" else None
            bpy.data.objects.remove(obj, do_unlink=True)
            if old_mesh and old_mesh.users == 0:
                bpy.data.meshes.remove(old_mesh)
        orphan_pivot = bpy.data.objects.get(f"DA_Pivot_{aid}")
        if orphan_pivot is not None and len(orphan_pivot.children) == 0:
            bpy.data.objects.remove(orphan_pivot, do_unlink=True)

    root_coll[PROP_LAST_MANIFEST] = json.dumps(manifest, ensure_ascii=False)
    root_coll[PROP_LAST_AUTOMA] = json.dumps(pkg.automa, ensure_ascii=False)
    root_coll[PROP_LAST_IMPACT] = json.dumps(impact.to_dict(), ensure_ascii=False)
    root_coll[PROP_LAST_IMPACT_MD] = impact.to_markdown()
    return impact


def export_impact_report_files(impact: ImpactReport, out_dir: str | Path) -> tuple[Path, Path]:
    """Salva il report d'impatto sia in JSON sia in Markdown nella cartella indicata."""
    dest = Path(out_dir)
    dest.mkdir(parents=True, exist_ok=True)
    json_path = dest / f"{impact.project_name}_impact_report.json"
    md_path = dest / f"{impact.project_name}_impact_report.md"
    json_path.write_text(
        json.dumps(impact.to_dict(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    md_path.write_text(impact.to_markdown() + "\n", encoding="utf-8")
    return json_path, md_path
