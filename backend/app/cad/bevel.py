"""Generatore B-Rep 3D per ingranaggi conici a denti diritti a 90° (`bevel_pair_90`, M7).

Usa l'approssimazione di Tredgold sul cono posteriore al tallone (coerente con
`packages/core/src/gears/bevel.ts`), applica il gioco circolare effettivo
(`backlash_circular_mm / 2` per ruota) e costruisce i denti conici con loft rigato
verso il vertice del cono primitivo, più corpo/mozzo posteriore e foro calibrato.
"""

from __future__ import annotations

import math

from build123d import Align, Cylinder, Pos, Shape, Solid, Vector, Wire

from app.cad.primitives import d_bore_contour_2d, extrude_profile
from app.models import BevelGearParamsIR

ADDENDUM_COEF = 1.0
DEDENDUM_COEF = 1.25


def _involute_angle(alpha_rad: float) -> float:
    return math.tan(alpha_rad) - alpha_rad


def _bevel_heel_profile_plane(
    params: BevelGearParamsIR,
    flank_steps: int = 5,
) -> list[tuple[float, float]]:
    """Calcola il contorno chiuso 2D (CCW) sul piano `z = 0` del tallone.

    Ogni punto `(r_k, theta_k)` della ruota cilindrica virtuale di Tredgold
    (`z_v = z / cos(delta)`) viene mappato sul cono posteriore e proiettato dal
    vertice del cono `(0, 0, heel_distance_mm)` sul piano `z = 0`, così il loft
    rigato verso il vertice produce fianchi conici esatti e facce di estremità
    perfettamente planari.
    """
    m = params.module
    z = params.teeth
    alpha = math.radians(params.pressure_angle_deg)
    delta = math.radians(params.pitch_angle_deg)
    cos_d = math.cos(delta)
    sin_d = math.sin(delta)

    r_pitch = 0.5 * m * z
    z_apex = params.heel_distance_mm  # R * cos(delta)

    # Ruota virtuale di Tredgold
    z_v = z / cos_d
    r_v = 0.5 * m * z_v
    r_bv = r_v * math.cos(alpha)
    r_av = r_v + ADDENDUM_COEF * m
    r_fv = max(0.2 * m, r_v - DEDENDUM_COEF * m)

    # Spessore circolare del dente al primitivo con gioco (metà per ciascuna ruota della coppia)
    tooth_thickness = 0.5 * math.pi * m - 0.5 * params.backlash_circular_mm
    half_tooth_v = max(1e-4, tooth_thickness / (2.0 * r_v))
    psi_v = half_tooth_v + _involute_angle(alpha)

    def project_to_heel_plane(r_k: float, theta_v: float) -> tuple[float, float]:
        ds = r_k - r_v
        rho = max(0.2, r_pitch + ds * cos_d)
        z_pt = -ds * sin_d
        # Proiezione omotetica dal vertice (0, 0, z_apex) sul piano z = 0
        denom = max(0.25 * z_apex, z_apex - z_pt)
        rho_plane = rho * (z_apex / denom)
        phi = theta_v / cos_d
        return (rho_plane, phi)

    # Costruisce un singolo dente simmetrico attorno a phi = 0 (dal vano destro al vano sinistro)
    r_start = max(r_bv, r_fv)
    flank_radii = [r_start + (r_av - r_start) * i / flank_steps for i in range(flank_steps + 1)]

    # Semi-angolo del dente al piede e in testa sulla ruota virtuale
    def inv_at_radius(r_k: float) -> float:
        if r_k <= r_bv:
            return 0.0
        return _involute_angle(math.acos(max(-1.0, min(1.0, r_bv / r_k))))

    half_pitch_angle = math.pi / z
    root_angle_v = half_tooth_v + (_involute_angle(alpha) - inv_at_radius(r_start))

    single_tooth_polar: list[tuple[float, float]] = []
    # 1. Metà vano destro al piede (-half_pitch_angle -> -root_angle)
    root_rho, root_phi_abs = project_to_heel_plane(r_fv, root_angle_v)
    root_phi_clamped = min(half_pitch_angle * 0.96, root_phi_abs)
    single_tooth_polar.append((root_rho, -half_pitch_angle))
    if r_fv < r_bv - 1e-6:
        single_tooth_polar.append((root_rho, -root_phi_clamped))

    # 2. Fianco destro (salita verso la testa, angolo negativo -> verso 0)
    for r_k in flank_radii:
        theta_v = max(1e-4, psi_v - inv_at_radius(r_k))
        rho_p, phi_p = project_to_heel_plane(r_k, theta_v)
        single_tooth_polar.append((rho_p, -min(half_pitch_angle * 0.95, phi_p)))

    # 3. Fianco sinistro (discesa dalla testa al piede, angolo positivo)
    for r_k in reversed(flank_radii):
        theta_v = max(1e-4, psi_v - inv_at_radius(r_k))
        rho_p, phi_p = project_to_heel_plane(r_k, theta_v)
        single_tooth_polar.append((rho_p, min(half_pitch_angle * 0.95, phi_p)))

    # 4. Raccordo al piede sinistro
    if r_fv < r_bv - 1e-6:
        single_tooth_polar.append((root_rho, root_phi_clamped))

    pts: list[tuple[float, float]] = []
    for k in range(z):
        base_phi = 2.0 * math.pi * k / z
        for rho_p, rel_phi in single_tooth_polar:
            phi = base_phi + rel_phi
            pts.append((rho_p * math.cos(phi), rho_p * math.sin(phi)))
    return pts


def build_bevel_gear_solid(params: BevelGearParamsIR) -> Shape:
    """Costruisce il solido B-Rep 3D di una ruota conica a 90° (asse `+Z`, tallone a `z = 0`)."""
    if params.face_width_mm >= params.cone_distance_mm * 0.95:
        raise ValueError(
            f"Larghezza di fascia ({params.face_width_mm} mm) troppo vicina o superiore "
            f"alla generatrice del cono ({params.cone_distance_mm} mm)."
        )

    heel_2d = _bevel_heel_profile_plane(params)
    shrink = (params.cone_distance_mm - params.face_width_mm) / params.cone_distance_mm
    z_toe = params.face_width_mm * math.cos(math.radians(params.pitch_angle_deg))

    wire_heel = Wire.make_polygon([Vector(x, y, 0.0) for x, y in heel_2d])
    wire_toe = Wire.make_polygon([Vector(x * shrink, y * shrink, z_toe) for x, y in heel_2d])

    # Corona dentata troncoconica con fianchi rigati verso il vertice del cono
    gear_body: Shape = Solid.loft([wire_heel, wire_toe], ruled=True)

    # Dorso / mozzo posteriore (sotto z = 0) per supporto strutturale e fissaggio all'albero
    bore_r = max(0.5, params.bore_diameter_mm / 2.0)
    min_root_r = min(math.hypot(x, y) for x, y in heel_2d)
    hub_r = max(bore_r + 1.5, min(min_root_r * 0.92, bore_r + 3.5))
    hub_h = max(2.0, min(5.0, params.face_width_mm * 0.6))

    # Leggera compenetrazione (+0.1 mm) per unione B-Rep pulita senza facce coplanari
    hub = Pos(0, 0, -hub_h) * Cylinder(
        hub_r,
        hub_h + 0.1,
        align=(Align.CENTER, Align.CENTER, Align.MIN),
    )
    solid: Shape = gear_body + hub

    # Sottrazione foro calibrato passante (circolare o a D)
    bore_2d = d_bore_contour_2d(params.bore_diameter_mm, params.d_flat_depth_mm, segments=48)
    bore_cut = extrude_profile(
        bore_2d,
        holes=(),
        depth_mm=hub_h + z_toe + 4.0,
        from_z_mm=-hub_h - 2.0,
    )
    solid = solid - bore_cut

    if not solid.is_valid or solid.volume <= 0:
        raise ValueError("Solido B-Rep della ruota conica non valido.")
    return solid
