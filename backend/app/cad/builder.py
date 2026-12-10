"""Traduzione di una `FabricationPartIR` in un solido B-Rep `build123d`."""

from __future__ import annotations

from dataclasses import dataclass

from build123d import Align, Box, Cylinder, Pos, Shape

from app.cad.bevel import build_bevel_gear_solid
from app.cad.primitives import (
    build_embossed_label_solids,
    extrude_profile,
    max_radius_2d,
)
from app.models import FabricationPartIR


@dataclass(frozen=True)
class BuildResult:
    shape: Shape
    volume_mm3: float
    bbox_mm: tuple[float, float, float]
    is_valid: bool


def build_part_solid(part: FabricationPartIR) -> BuildResult:
    """Costruisce il solido B-Rep 3D a partire da una `FabricationPartIR`."""
    if part.category == "bevel_gear" and part.bevel_params is not None:
        solid: Shape = build_bevel_gear_solid(part.bevel_params)
    else:
        solid = _build_extruded_part(part)

    solid.label = part.id
    bb = solid.bounding_box()
    size = bb.size
    volume = float(solid.volume)
    valid = bool(solid.is_valid) and volume > 0
    if not valid:
        raise ValueError(f"Solido B-Rep non valido per la parte '{part.id}' (volume={volume:.3f}).")

    return BuildResult(
        shape=solid,
        volume_mm3=round(volume, 2),
        bbox_mm=(round(float(size.X), 3), round(float(size.Y), 3), round(float(size.Z), 3)),
        is_valid=valid,
    )


def _build_extruded_part(part: FabricationPartIR) -> Shape:
    depth = max(0.2, float(part.thickness_mm))
    solid: Shape = extrude_profile(part.outer, part.holes, depth_mm=depth, from_z_mm=0.0)
    shaft_max_r = max_radius_2d(part.outer) if part.category == "shaft" else 0.0

    for op in part.operations:
        if op.kind == "extrude":
            continue

        if op.kind == "boss":
            z_start = max(0.0, op.from_z_mm - 0.05) if op.from_z_mm > 0 else 0.0
            extrude_h = op.height_mm + (op.from_z_mm - z_start)
            if extrude_h > 1e-3:
                boss = extrude_profile(op.outer, part.holes, depth_mm=extrude_h, from_z_mm=z_start)
                solid = solid + boss

        elif op.kind == "pocket":
            pocket_holes = [op.inner] if op.inner and len(op.inner) >= 3 else []
            pocket = extrude_profile(
                op.outer,
                pocket_holes,
                depth_mm=op.depth_mm + 0.5,
                from_z_mm=op.from_z_mm,
            )
            solid = solid - pocket

        elif op.kind == "d_flat" and part.category == "shaft":
            z0, z1 = op.span_offset_mm
            span_len = z1 - z0
            if span_len > 1e-3 and 0 < op.flat_depth_mm < shaft_max_r * 1.8:
                cut_x = shaft_max_r - op.flat_depth_mm
                box_w = op.flat_depth_mm + 2.0
                box_y = shaft_max_r * 2.4
                cutter = Pos(cut_x + box_w / 2.0, 0.0, (z0 + z1) / 2.0) * Box(
                    box_w,
                    box_y,
                    span_len + 0.02,
                    align=(Align.CENTER, Align.CENTER, Align.CENTER),
                )
                solid = solid - cutter

        elif op.kind == "groove" and part.category == "shaft":
            inner_r = max(0.5, shaft_max_r - op.depth_mm)
            outer_r = shaft_max_r + 1.0
            ring = Pos(0.0, 0.0, op.axial_offset_mm) * (
                Cylinder(outer_r, op.width_mm, align=(Align.CENTER, Align.CENTER, Align.CENTER))
                - Cylinder(
                    inner_r, op.width_mm + 1.0, align=(Align.CENTER, Align.CENTER, Align.CENTER)
                )
            )
            solid = solid - ring

        elif op.kind == "marker_emboss":
            pieces = build_embossed_label_solids(
                op.label,
                op.position,
                op.size_mm,
                op.depth_mm,
                depth,
            )
            if pieces:
                solid = solid + pieces

        elif op.kind == "marker_notch":
            notch = Pos(
                op.position[0],
                op.position[1],
                depth - op.depth_mm / 2.0 + 0.05,
            ) * Box(
                op.size_mm,
                op.size_mm * 1.4,
                op.depth_mm + 0.2,
                align=(Align.CENTER, Align.CENTER, Align.CENTER),
            )
            solid = solid - notch

    return solid
