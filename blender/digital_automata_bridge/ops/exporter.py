"""Operatori `bpy` per il round-trip bidirezionale verso `automa.patch.json` (M9, D009, D018)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, ClassVar

import bpy
from bpy.props import BoolProperty, StringProperty
from bpy_extras.io_utils import ExportHelper
from mathutils import Vector

from ..core.patch import (
    ControlTransformState,
    NewDecorativePartState,
    build_automa_patch,
)
from .importer import (
    PROP_ATTACH_TARGET,
    PROP_ID,
    PROP_LAST_AUTOMA,
    PROP_LAST_MANIFEST,
    PROP_LOCKED,
    PROP_NEW_PART,
    PROP_PROJECT,
    PROP_ROLE,
    _collect_scene_states,
    evaluate_sampled_objects_at_theta,
)


def _snake_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_]+", "_", raw.lower()).strip("_")
    if not cleaned or not cleaned[0].isalpha():
        cleaned = f"part_{cleaned or 'decor'}"
    return cleaned


def _collect_control_states(root_coll: bpy.types.Collection) -> list[ControlTransformState]:
    states: list[ControlTransformState] = []
    for obj in root_coll.all_objects:
        if obj.get(PROP_ROLE) != "control":
            continue
        aid = str(obj.get(PROP_ID, ""))
        kind = str(obj.get("control_kind", ""))
        if not aid or not kind:
            continue
        mat = obj.matrix_world
        loc, rot, scl = mat.decompose()
        rot_m = rot.to_matrix()
        u = rot_m @ Vector((1.0, 0.0, 0.0))
        v = rot_m @ Vector((0.0, 1.0, 0.0))
        w = rot_m @ Vector((0.0, 0.0, 1.0))
        states.append(
            ControlTransformState(
                automa_id=aid,
                control_kind=kind,
                target_id=str(obj.get("target_id", "")),
                origin=(float(loc.x), float(loc.y), float(loc.z)),
                u=(float(u.x), float(u.y), float(u.z)),
                v=(float(v.x), float(v.y), float(v.z)),
                w=(float(w.x), float(w.y), float(w.z)),
                scale=(float(scl.x), float(scl.y), float(scl.z)),
            )
        )
    return states


def _collect_new_decorative_parts(
    root_coll: bpy.types.Collection,
    manifest: dict[str, Any],
) -> list[NewDecorativePartState]:
    """Raccoglie le nuove mesh marcate con `automa_new_part = True` nella collezione progetto."""
    controls_by_id = {
        str(c["automa_id"]): c
        for c in manifest.get("controls", [])
        if isinstance(c, dict) and "automa_id" in c
    }
    parts: list[NewDecorativePartState] = []
    for obj in root_coll.all_objects:
        if not obj.get(PROP_NEW_PART):
            continue
        raw_attach = obj.get(PROP_ATTACH_TARGET)
        attach: dict[str, Any] = {"mount": True}
        ref_frame: dict[str, Any] = {
            "origin": [0.0, 0.0, 0.0],
            "u": [1.0, 0.0, 0.0],
            "v": [0.0, 1.0, 0.0],
            "w": [0.0, 0.0, 1.0],
        }
        if isinstance(raw_attach, str) and raw_attach:
            try:
                parsed = json.loads(raw_attach)
                if isinstance(parsed, dict):
                    attach = parsed
            except json.JSONDecodeError:
                pass
        ctrl_id = obj.get("automa_attach_control_id")
        if isinstance(ctrl_id, str) and ctrl_id in controls_by_id:
            ref_frame = controls_by_id[ctrl_id].get("frame", ref_frame)

        dims = obj.dimensions
        box_size = (
            max(1.0, float(dims.x)),
            max(1.0, float(dims.y)),
            max(1.0, float(dims.z)),
        )
        # Centro bbox in coordinate mondo proiettato nel frame di attacco
        if obj.type == "MESH" and len(obj.bound_box) == 8:
            world_corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
            center_world = sum(world_corners, Vector((0.0, 0.0, 0.0))) / 8.0
        else:
            center_world = obj.matrix_world.translation.copy()

        rel = center_world - Vector(ref_frame["origin"])
        off = (
            float(rel.dot(Vector(ref_frame["u"]))),
            float(rel.dot(Vector(ref_frame["v"]))),
            float(rel.dot(Vector(ref_frame["w"]))),
        )
        pid = _snake_id(str(obj.get(PROP_ID, obj.name)))
        parts.append(
            NewDecorativePartState(
                part_id=pid,
                attach=attach,
                box_size=box_size,
                offset_in_attach=off,
                placement="mount" if attach == {"mount": True} else "external",
                role=str(obj.get(PROP_ROLE, "shell"))
                if obj.get(PROP_ROLE) in ("mechanical", "shell")
                else "shell",
            )
        )
    return parts


def build_patch_from_collection(
    root_coll: bpy.types.Collection,
    scene: bpy.types.Scene | None = None,
) -> dict[str, Any]:
    """Costruisce `automa.patch.json` valutando la scena a `θ = 0` e ripristinando il fotogramma."""
    if PROP_LAST_MANIFEST not in root_coll:
        raise ValueError(f"Collezione '{root_coll.name}' priva di manifest importato.")
    manifest = json.loads(str(root_coll[PROP_LAST_MANIFEST]))
    automa = json.loads(str(root_coll[PROP_LAST_AUTOMA])) if PROP_LAST_AUTOMA in root_coll else {}
    target_scene = scene or bpy.context.scene
    root_obj = next(
        (o for o in root_coll.all_objects if o.get(PROP_ID) == "automa_root"),
        None,
    )
    period = float(manifest.get("machine_period_deg", 360.0))

    saved_frame = target_scene.frame_current if target_scene is not None else None
    saved_theta = float(root_obj.get("theta_deg", 0.0)) if root_obj is not None else None

    try:
        # Porta temporaneamente la scena a θ = 0 così le pose sono confrontate nello stesso frame
        # del manifest anche se la timeline era ferma su un fotogramma intermedio.
        if target_scene is not None and saved_frame != target_scene.frame_start:
            target_scene.frame_set(target_scene.frame_start)
        if root_obj is not None:
            root_obj["theta_deg"] = 0.0
            root_obj.update_tag()
        evaluate_sampled_objects_at_theta(root_coll, 0.0, period)
        if bpy.context.view_layer is not None:
            bpy.context.view_layer.update()
        bpy.context.evaluated_depsgraph_get().update()

        control_states = _collect_control_states(root_coll)
        scene_states, _ = _collect_scene_states(root_coll)
        new_parts = _collect_new_decorative_parts(root_coll, manifest)
        return build_automa_patch(manifest, automa, control_states, scene_states, new_parts)
    finally:
        if target_scene is not None and saved_frame is not None:
            target_scene.frame_set(saved_frame)
        if root_obj is not None and saved_theta is not None:
            root_obj["theta_deg"] = saved_theta
            root_obj.update_tag()
            evaluate_sampled_objects_at_theta(root_coll, saved_theta, period)
        if bpy.context.view_layer is not None:
            bpy.context.view_layer.update()


def export_patch_file(
    root_coll: bpy.types.Collection,
    filepath: str | Path,
    scene: bpy.types.Scene | None = None,
) -> dict[str, Any]:
    """Calcola e scrive `automa.patch.json` su disco, restituendo il dict esportato."""
    patch = build_patch_from_collection(root_coll, scene=scene)
    dest = Path(filepath)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(patch, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return patch


class DA_OT_ToggleControlsLock(bpy.types.Operator):
    """Sblocca o riblocca gli oggetti di controllo del progetto per preparare una proposta."""

    bl_idname = "digital_automata.toggle_controls_lock"
    bl_label = "Sblocca / Blocca controlli"
    bl_options: ClassVar[set[str]] = {"REGISTER", "UNDO"}

    unlock: BoolProperty(name="Sblocca", default=True)

    def execute(self, context: bpy.types.Context) -> set[str]:
        active = context.active_object
        # Se è selezionato un controllo specifico, opera solo su quello
        if active is not None and active.get(PROP_ROLE) == "control" and active.get("control_kind"):
            locked = not self.unlock
            active.lock_location = (locked, locked, locked)
            active.lock_rotation = (locked, locked, locked)
            active.lock_scale = (locked, locked, locked)
            state = "sbloccato" if self.unlock else "bloccato"
            self.report({"INFO"}, f"Controllo '{active.get(PROP_ID)}' {state}.")
            return {"FINISHED"}

        # Altrimenti opera su tutti i controlli modificabili della collezione attiva
        colls = [
            c for c in bpy.data.collections if c.name.startswith("DA_") and PROP_LAST_MANIFEST in c
        ]
        if not colls:
            self.report({"WARNING"}, "Nessun progetto Digital Automata importato.")
            return {"CANCELLED"}
        root_coll = colls[0]
        locked = not self.unlock
        count = 0
        for obj in root_coll.all_objects:
            if obj.get(PROP_ROLE) == "control" and obj.get("control_kind"):
                obj.lock_location = (locked, locked, locked)
                obj.lock_rotation = (locked, locked, locked)
                obj.lock_scale = (locked, locked, locked)
                count += 1
        state = "sbloccati" if self.unlock else "bloccati"
        self.report({"INFO"}, f"{count} oggetti di controllo {state}.")
        return {"FINISHED"}


class DA_OT_TagDecorativePart(bpy.types.Operator):
    """Marca la mesh attiva come nuova parte decorativa per `automa.patch.json`."""

    bl_idname = "digital_automata.tag_decorative_part"
    bl_label = "Marca come nuova parte decorativa"
    bl_options: ClassVar[set[str]] = {"REGISTER", "UNDO"}

    part_id: StringProperty(name="ID parte (snake_case)", default="")
    attach_control_id: StringProperty(name="ID controllo attacco (opzionale)", default="")

    def execute(self, context: bpy.types.Context) -> set[str]:
        obj = context.active_object
        if obj is None or obj.type != "MESH":
            self.report({"WARNING"}, "Seleziona una mesh da proporre come nuova parte decorativa.")
            return {"CANCELLED"}
        colls = [
            c for c in bpy.data.collections if c.name.startswith("DA_") and PROP_LAST_MANIFEST in c
        ]
        if not colls:
            self.report({"WARNING"}, "Nessun progetto Digital Automata importato.")
            return {"CANCELLED"}
        root_coll = colls[0]
        manifest = json.loads(str(root_coll[PROP_LAST_MANIFEST]))
        project_name = str(manifest.get("project_name", "automa"))
        shell_coll = bpy.data.collections.get(f"DA_{project_name}_Shell") or root_coll

        attach: dict[str, Any] = {"mount": True}
        ctrl_id = self.attach_control_id
        if not ctrl_id:
            # Se un altro oggetto selezionato è un controllo `attach_frame`, usa il suo `attach`
            for sel in context.selected_objects:
                if sel != obj and sel.get("control_kind") == "attach_frame":
                    ctrl_id = str(sel.get(PROP_ID, ""))
                    break
        if ctrl_id:
            for c in manifest.get("controls", []):
                if isinstance(c, dict) and c.get("automa_id") == ctrl_id:
                    meta = c.get("metadata", {})
                    if isinstance(meta, dict) and isinstance(meta.get("attach"), dict):
                        attach = meta["attach"]
                    break

        pid = _snake_id(self.part_id or obj.name)
        obj[PROP_ID] = pid
        obj[PROP_ROLE] = "shell"
        obj[PROP_PROJECT] = project_name
        obj[PROP_LOCKED] = True
        obj[PROP_NEW_PART] = True
        obj[PROP_ATTACH_TARGET] = json.dumps(attach, ensure_ascii=False)
        if ctrl_id:
            obj["automa_attach_control_id"] = ctrl_id
        if obj.name not in shell_coll.objects:
            shell_coll.objects.link(obj)
        self.report({"INFO"}, f"'{pid}' marcata come nuova parte decorativa (attach={attach}).")
        return {"FINISHED"}


class DA_OT_ExportPatch(bpy.types.Operator, ExportHelper):
    """Esporta le modifiche ai controlli e nuove parti come proposta `automa.patch.json` (D009)."""

    bl_idname = "digital_automata.export_patch"
    bl_label = "Esporta proposta (automa.patch.json)"

    filename_ext = ".json"
    filter_glob: StringProperty(default="*.patch.json;*.json", options={"HIDDEN"})

    def execute(self, context: bpy.types.Context) -> set[str]:
        colls = [
            c for c in bpy.data.collections if c.name.startswith("DA_") and PROP_LAST_MANIFEST in c
        ]
        if not colls:
            self.report({"WARNING"}, "Nessun progetto Digital Automata importato.")
            return {"CANCELLED"}
        root_coll = colls[0]
        try:
            patch = export_patch_file(root_coll, self.filepath, scene=context.scene)
        except Exception as exc:
            self.report({"ERROR"}, f"Errore export patch: {exc}")
            return {"CANCELLED"}
        n_ops = len(patch.get("operations", []))
        self.report({"INFO"}, f"Esportata proposta con {n_ops} operazioni in {self.filepath}")
        return {"FINISHED"}


class DA_OT_ApplyTheta(bpy.types.Operator):
    """Sincronizza gli oggetti animati (driver + campionati) a `theta_deg`."""

    bl_idname = "digital_automata.apply_theta"
    bl_label = "Sincronizza pose a θ"

    def execute(self, context: bpy.types.Context) -> set[str]:
        colls = [
            c for c in bpy.data.collections if c.name.startswith("DA_") and PROP_LAST_MANIFEST in c
        ]
        if not colls:
            return {"CANCELLED"}
        root_coll = colls[0]
        root_obj = next(
            (o for o in root_coll.all_objects if o.get(PROP_ID) == "automa_root"),
            None,
        )
        if root_obj is None:
            return {"CANCELLED"}
        theta = float(root_obj.get("theta_deg", 0.0))
        period = float(root_obj.get("machine_period_deg", 360.0))
        n = evaluate_sampled_objects_at_theta(root_coll, theta, period)
        root_obj.update_tag()
        self.report({"INFO"}, f"Pose sincronizzate a θ={theta:.1f}° ({n} oggetti campionati).")
        return {"FINISHED"}


EXPORT_CLASSES = (
    DA_OT_ToggleControlsLock,
    DA_OT_TagDecorativePart,
    DA_OT_ExportPatch,
    DA_OT_ApplyTheta,
)

__all__ = [
    "EXPORT_CLASSES",
    "DA_OT_ApplyTheta",
    "DA_OT_ExportPatch",
    "DA_OT_TagDecorativePart",
    "DA_OT_ToggleControlsLock",
    "build_patch_from_collection",
    "export_patch_file",
]
