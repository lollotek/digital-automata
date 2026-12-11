"""Digital Automata Bridge — addon Blender unidirezionale (M8, D009)."""

from __future__ import annotations

bl_info = {
    "name": "Digital Automata Bridge",
    "author": "Digital Automata",
    "version": (0, 8, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar (N) > Digital Automata",
    "description": "Importa e aggiorna progetti Digital Automata (.zip) con report d'impatto.",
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
