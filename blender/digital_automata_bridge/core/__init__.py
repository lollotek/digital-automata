"""Logica pura (senza dipendenze da `bpy`) dell'addon Digital Automata Bridge."""

from .impact import ImpactReport, compute_impact_report
from .package import LoadedPackage, load_blender_package
from .patch import (
    PATCH_VERSION,
    ControlTransformState,
    NewDecorativePartState,
    build_automa_patch,
)
from .state import (
    ObjectDecision,
    SceneObjectState,
    find_split_children,
    plan_reimport,
)

__all__ = [
    "PATCH_VERSION",
    "ControlTransformState",
    "ImpactReport",
    "LoadedPackage",
    "NewDecorativePartState",
    "ObjectDecision",
    "SceneObjectState",
    "build_automa_patch",
    "compute_impact_report",
    "find_split_children",
    "load_blender_package",
    "plan_reimport",
]
