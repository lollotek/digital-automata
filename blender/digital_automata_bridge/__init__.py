"""Digital Automata Bridge — addon Blender bidirezionale (M8/M9, D009, D018)."""

from __future__ import annotations

bl_info = {
    "name": "Digital Automata Bridge",
    "author": "Digital Automata",
    "version": (0, 9, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar (N) > Digital Automata",
    "description": (
        "Importa progetti Digital Automata (.zip) con animazione completa "
        "ed esporta proposte automa.patch.json."
    ),
    "category": "Import-Export",
}


def register() -> None:
    import bpy

    from .ops.panel import CLASSES

    for cls in CLASSES:
        bpy.utils.register_class(cls)


def unregister() -> None:
    import bpy

    from .ops.panel import CLASSES

    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
