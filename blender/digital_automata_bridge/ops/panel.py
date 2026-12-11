"""Pannello UI sidebar e operatori Blender per Digital Automata Bridge."""

from __future__ import annotations

import json
from pathlib import Path
from typing import ClassVar

import bpy
from bpy.props import StringProperty
from bpy_extras.io_utils import ImportHelper

from .importer import (
    PROP_ID,
    PROP_LAST_IMPACT,
    PROP_LOCKED,
    PROP_SPLIT_PARENT,
    apply_blender_package,
    export_impact_report_files,
)


def _find_da_collections() -> list[bpy.types.Collection]:
    return [c for c in bpy.data.collections if c.name.startswith("DA_") and PROP_LAST_IMPACT in c]


def _find_da_root(scene: bpy.types.Scene) -> bpy.types.Object | None:
    for obj in scene.objects:
        if obj.get(PROP_ID) == "automa_root":
            return obj
    return None


class DA_OT_ImportPackage(bpy.types.Operator, ImportHelper):
    """Importa o reimporta un pacchetto Digital Automata (.zip o manifest.json)."""

    bl_idname = "digital_automata.import_package"
    bl_label = "Importa / Reimporta pacchetto"
    bl_options: ClassVar[set[str]] = {"REGISTER", "UNDO"}

    filter_glob: StringProperty(default="*.zip;manifest.json", options={"HIDDEN"})

    def execute(self, context: bpy.types.Context) -> set[str]:
        try:
            impact = apply_blender_package(self.filepath, scene=context.scene)
        except Exception as exc:
            self.report({"ERROR"}, f"Errore importazione: {exc}")
            return {"CANCELLED"}

        if impact.is_initial_import:
            self.report(
                {"INFO"},
                f"Importato '{impact.project_name}': {len(impact.added_objects)} oggetti creati.",
            )
        else:
            self.report(
                {"INFO"},
                f"Reimportato '{impact.project_name}': {len(impact.updated_objects)} aggiornati, "
                f"{len(impact.preserved_objects)} conservati.",
            )
        return {"FINISHED"}


class DA_OT_ToggleLock(bpy.types.Operator):
    """Attiva/disattiva il blocco modifiche manuali (`locked_manual_edits`) sull'oggetto attivo."""

    bl_idname = "digital_automata.toggle_lock"
    bl_label = "Blocca / Sblocca modifiche manuali"
    bl_options: ClassVar[set[str]] = {"REGISTER", "UNDO"}

    def execute(self, context: bpy.types.Context) -> set[str]:
        obj = context.active_object
        if obj is None or PROP_ID not in obj:
            self.report({"WARNING"}, "Seleziona un oggetto Digital Automata.")
            return {"CANCELLED"}
        current = bool(obj.get(PROP_LOCKED, False))
        obj[PROP_LOCKED] = not current
        state = "bloccato" if obj[PROP_LOCKED] else "sbloccato"
        self.report({"INFO"}, f"{obj[PROP_ID]}: {state}.")
        return {"FINISHED"}


class DA_OT_MarkSplitChild(bpy.types.Operator):
    """Marca gli oggetti selezionati come pezzi derivati dallo split dell'oggetto attivo."""

    bl_idname = "digital_automata.mark_split_child"
    bl_label = "Marca come pezzo sezionato (split)"
    bl_options: ClassVar[set[str]] = {"REGISTER", "UNDO"}

    parent_id: StringProperty(name="ID padre", default="")

    def execute(self, context: bpy.types.Context) -> set[str]:
        obj = context.active_object
        if obj is None:
            self.report({"WARNING"}, "Nessun oggetto attivo.")
            return {"CANCELLED"}
        parent = self.parent_id or str(obj.get(PROP_SPLIT_PARENT, "") or obj.get(PROP_ID, ""))
        if not parent:
            self.report({"WARNING"}, "Specifica un automa_id padre.")
            return {"CANCELLED"}
        for sel in context.selected_objects:
            sel[PROP_SPLIT_PARENT] = parent
            sel[PROP_LOCKED] = True
            if PROP_ID not in sel:
                sel[PROP_ID] = f"{parent}_{sel.name}"
        self.report({"INFO"}, f"Oggetti selezionati marcati come split di '{parent}'.")
        return {"FINISHED"}


class DA_OT_ExportImpactReport(bpy.types.Operator):
    """Salva l'ultimo report d'impatto in JSON e Markdown nella cartella del file .blend."""

    bl_idname = "digital_automata.export_impact_report"
    bl_label = "Salva report d'impatto"

    def execute(self, context: bpy.types.Context) -> set[str]:
        colls = _find_da_collections()
        if not colls:
            self.report({"WARNING"}, "Nessun progetto Digital Automata importato.")
            return {"CANCELLED"}
        raw = json.loads(str(colls[0][PROP_LAST_IMPACT]))
        out_dir = Path(bpy.path.abspath("//")) if bpy.data.filepath else Path.home()
        json_path = out_dir / f"{raw.get('project_name', 'automa')}_impact_report.json"
        json_path.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.report({"INFO"}, f"Report salvato in {json_path}")
        return {"FINISHED"}


class VIEW3D_PT_DigitalAutomataBridge(bpy.types.Panel):
    """Pannello Digital Automata nella sidebar della 3D View (`N`)."""

    bl_label = "Digital Automata"
    bl_idname = "VIEW3D_PT_digital_automata_bridge"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Digital Automata"

    def draw(self, context: bpy.types.Context) -> None:
        layout = self.layout
        layout.operator(DA_OT_ImportPackage.bl_idname, icon="IMPORT")

        root_obj = _find_da_root(context.scene)
        if root_obj is not None:
            box = layout.box()
            box.label(text="Timeline meccanismo", icon="TIME")
            box.prop(root_obj, '["theta_deg"]', text="θ (gradi)")

        active = context.active_object
        if active is not None and PROP_ID in active:
            box = layout.box()
            box.label(text=f"Selezione: {active[PROP_ID]}", icon="OBJECT_DATA")
            box.label(text=f"Ruolo: {active.get('role', '?')}")
            locked = bool(active.get(PROP_LOCKED, False))
            box.operator(
                DA_OT_ToggleLock.bl_idname,
                text="Sblocca modifiche" if locked else "Blocca modifiche manuali",
                icon="LOCKED" if locked else "UNLOCKED",
            )

        colls = _find_da_collections()
        if colls:
            raw = json.loads(str(colls[0][PROP_LAST_IMPACT]))
            box = layout.box()
            box.label(text="Ultimo report d'impatto", icon="INFO")
            box.label(
                text=f"Aggiornati: {len(raw.get('updated_objects', []))} | "
                f"Conservati: {len(raw.get('preserved_objects', []))}"
            )
            if raw.get("changed_transmissions"):
                box.label(
                    text=f"Trasmissioni modificate: {len(raw['changed_transmissions'])}",
                    icon="MODIFIER",
                )
            if raw.get("moved_shafts"):
                box.label(text=f"Assi spostati: {len(raw['moved_shafts'])}", icon="EMPTY_AXIS")
            if raw.get("moved_attachments"):
                box.label(
                    text=f"Attacchi spostati: {len(raw['moved_attachments'])}",
                    icon="CON_CHILDOF",
                )
            if raw.get("new_shell_collisions"):
                box.label(
                    text=f"Nuove collisioni: {len(raw['new_shell_collisions'])}",
                    icon="ERROR",
                )
            box.operator(DA_OT_ExportImpactReport.bl_idname, icon="EXPORT")


CLASSES = (
    DA_OT_ImportPackage,
    DA_OT_ToggleLock,
    DA_OT_MarkSplitChild,
    DA_OT_ExportImpactReport,
    VIEW3D_PT_DigitalAutomataBridge,
)

# Re-export utile per uso da script
__all__ = ["CLASSES", "export_impact_report_files"]
