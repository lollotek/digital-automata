"""Primitive 2D/3D `build123d` condivise dal builder IR e dal generatore conici."""

from __future__ import annotations

import math
from collections.abc import Sequence

from build123d import Align, Box, Face, Pos, Shape, Solid, Vector, Wire

Vec2 = tuple[float, float]

# Font vettoriale a 7 segmenti identica a `packages/fabrication/src/stl.ts`.
_SEG_MAP: dict[str, tuple[str, ...]] = {
    "0": ("a", "b", "c", "d", "e", "f"),
    "1": ("b", "c"),
    "2": ("a", "b", "g", "e", "d"),
    "3": ("a", "b", "g", "c", "d"),
    "4": ("f", "g", "b", "c"),
    "5": ("a", "f", "g", "c", "d"),
    "6": ("a", "f", "e", "d", "c", "g"),
    "7": ("a", "b", "c"),
    "8": ("a", "b", "c", "d", "e", "f", "g"),
    "9": ("a", "b", "c", "d", "f", "g"),
    "-": ("g",),
}
_MIN_EMBOSS_STROKE_MM = 0.8


def clean_polygon_2d(pts: Sequence[Vec2], eps: float = 1e-5) -> list[Vec2]:
    """Rimuove vertici consecutivi duplicati e garantisce almeno 3 vertici validi."""
    out: list[Vec2] = []
    for x, y in pts:
        if not out or math.hypot(x - out[-1][0], y - out[-1][1]) > eps:
            out.append((float(x), float(y)))
    while len(out) > 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= eps:
        out.pop()
    return out


def signed_area_2d(pts: Sequence[Vec2]) -> float:
    """Area con segno di un poligono chiuso (> 0 = antiorario / CCW)."""
    area = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        area += x0 * y1 - x1 * y0
    return 0.5 * area


def orient_polygon_2d(pts: Sequence[Vec2], ccw: bool) -> list[Vec2]:
    """Orienta un poligono in senso antiorario (`ccw=True`) o orario (`ccw=False`)."""
    cleaned = clean_polygon_2d(pts)
    area = signed_area_2d(cleaned)
    if (ccw and area < 0) or (not ccw and area > 0):
        return list(reversed(cleaned))
    return cleaned


def max_radius_2d(pts: Sequence[Vec2]) -> float:
    """Raggio massimo dall'origine dei vertici 2D."""
    return max((math.hypot(x, y) for x, y in pts), default=1.0)


def make_face_with_holes(
    outer: Sequence[Vec2],
    holes: Sequence[Sequence[Vec2]] = (),
    z: float = 0.0,
) -> Face:
    """Costruisce una `Face` planare a quota `z` da contorno esterno CCW e fori CW."""
    outer_pts = orient_polygon_2d(outer, ccw=True)
    if len(outer_pts) < 3:
        raise ValueError("Contorno esterno con meno di 3 vertici distinti.")
    outer_wire = Wire.make_polygon([Vector(x, y, z) for x, y in outer_pts])

    inner_wires: list[Wire] = []
    for hole in holes:
        hole_pts = orient_polygon_2d(hole, ccw=False)
        if len(hole_pts) >= 3:
            inner_wires.append(Wire.make_polygon([Vector(x, y, z) for x, y in hole_pts]))

    face = Face(outer_wire, inner_wires) if inner_wires else Face(outer_wire)
    if not face.is_valid:
        raise ValueError("Faccia 2D non valida (possibile auto-intersezione del contorno).")
    return face


def extrude_profile(
    outer: Sequence[Vec2],
    holes: Sequence[Sequence[Vec2]],
    depth_mm: float,
    from_z_mm: float = 0.0,
) -> Solid:
    """Estrude una faccia 2D (con fori) lungo `+Z` per `depth_mm` da `from_z_mm`."""
    if depth_mm <= 0:
        raise ValueError(f"Profondità di estrusione non positiva: {depth_mm}")
    face = make_face_with_holes(outer, holes, z=from_z_mm)
    return Solid.extrude(face, Vector(0, 0, depth_mm))


def d_bore_contour_2d(
    diameter_mm: float,
    d_flat_depth_mm: float | None = None,
    segments: int = 48,
) -> list[Vec2]:
    """Contorno 2D (CCW) del foro calibrato circolare o a D (coerente con `fasteners.ts`)."""
    radius = max(0.5, diameter_mm / 2.0)
    if d_flat_depth_mm is None or d_flat_depth_mm <= 0 or d_flat_depth_mm >= radius * 1.8:
        return [
            (
                radius * math.cos(2.0 * math.pi * i / segments),
                radius * math.sin(2.0 * math.pi * i / segments),
            )
            for i in range(segments)
        ]

    x_cut = radius - d_flat_depth_mm
    alpha = math.acos(max(-1.0, min(1.0, x_cut / radius)))
    y_cut = radius * math.sin(alpha)
    arc_steps = max(12, round(segments * (2.0 * math.pi - 2.0 * alpha) / (2.0 * math.pi)))
    pts: list[Vec2] = []
    for i in range(arc_steps + 1):
        angle = alpha + (2.0 * math.pi - 2.0 * alpha) * i / arc_steps
        pts.append((radius * math.cos(angle), radius * math.sin(angle)))
    pts.append((x_cut, -y_cut))
    pts.append((x_cut, y_cut))
    return orient_polygon_2d(pts, ccw=True)


def build_embossed_label_solids(
    label: str,
    center: Vec2,
    char_height: float,
    depth: float,
    base_z: float,
) -> list[Shape]:
    """Costruisce i solidi dei segmenti 3D per `marker_emboss` (identici a `stl.ts`)."""
    stroke = max(_MIN_EMBOSS_STROKE_MM, char_height * 0.18)
    ch_w = max(char_height * 0.6, 3.0 * stroke)
    pitch = ch_w + stroke * 1.4
    chars = [c for c in label if c == "." or c in _SEG_MAP]
    if not chars:
        return []

    total_w = sum(stroke * 2.2 if c == "." else pitch for c in chars) - stroke * 1.4
    cursor_x = center[0] - total_w / 2.0
    cy = center[1]
    half_h = char_height / 2.0
    z_mid = base_z + depth / 2.0 - 0.05
    pieces: list[Shape] = []

    def push_box(cx: float, y: float, w: float, h: float) -> None:
        pieces.append(
            Pos(cx, y, z_mid)
            * Box(w, h, depth + 0.1, align=(Align.CENTER, Align.CENTER, Align.CENTER))
        )

    for ch in chars:
        if ch == ".":
            push_box(
                cursor_x + stroke * 0.6,
                cy - half_h + stroke * 0.6,
                stroke * 1.2,
                stroke * 1.2,
            )
            cursor_x += stroke * 2.2
            continue
        segs = _SEG_MAP.get(ch, ())
        x_l = cursor_x + stroke / 2.0
        x_r = cursor_x + ch_w - stroke / 2.0
        x_m = cursor_x + ch_w / 2.0
        v_len = half_h + stroke * 0.5
        for s in segs:
            if s == "a":
                push_box(x_m, cy + half_h - stroke / 2.0, ch_w, stroke)
            elif s == "d":
                push_box(x_m, cy - half_h + stroke / 2.0, ch_w, stroke)
            elif s == "g":
                push_box(x_m, cy, ch_w, stroke)
            elif s == "b":
                push_box(x_r, cy + half_h / 2.0, stroke, v_len)
            elif s == "c":
                push_box(x_r, cy - half_h / 2.0, stroke, v_len)
            elif s == "f":
                push_box(x_l, cy + half_h / 2.0, stroke, v_len)
            elif s == "e":
                push_box(x_l, cy - half_h / 2.0, stroke, v_len)
        cursor_x += pitch

    return pieces
