"""Generatore B-Rep 3D per ingranaggi conici a denti diritti a 90° (`bevel_pair_90`, M7).

Il contorno dei denti al tallone sul cono posteriore (Tredgold, gioco compreso) arriva già
calcolato dal core TS nell'IR (`bevel_params.heel_profile_mm`, `bevelHeelProfile3D`, D008):
qui si costruisce solo il solido, con loft rigato verso il vertice del cono primitivo,
rifilatura con il grezzo di rivoluzione, corpo/mozzo posteriore e foro calibrato.

Convenzioni (sezione meridiana `(rho, z)`, asse della ruota `+Z`, come nel core):

* cerchio primitivo al tallone sul piano `z = 0`, vertice del cono primitivo in
  `(0, heel_distance_mm)`;
* il **cono posteriore** al tallone passa per `(r_pitch, 0)` con direzione
  `(cos(delta), sin(delta))`, perpendicolare alla generatrice del cono primitivo; lo spigolo
  di testa al tallone sta in `rho = tip_radius_mm` su quel cono;
* la punta (toe) è l'omotetia del tallone dal vertice con rapporto `(R - b) / R`.

Il solido dentato rigato verso il vertice viene poi intersecato con il **grezzo di
rivoluzione** (cono posteriore al tallone, cono di testa, cono frontale alla punta),
così testa e piede del dente hanno esattamente i raggi del contorno su entrambe le estremità.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from build123d import Align, Axis, Cylinder, Face, Pos, Shape, Solid, Vector, Wire

from app.cad.primitives import d_bore_contour_2d, extrude_profile
from app.models import BevelGearParamsIR


@dataclass(frozen=True)
class BevelConeGeometry:
    """Grandezze scalari della sezione meridiana di una ruota conica (mm, radianti)."""

    r_pitch: float
    z_apex: float
    cos_d: float
    sin_d: float
    tip_radius: float
    toe_ratio: float

    @property
    def tip_heel(self) -> tuple[float, float]:
        """Spigolo di testa al tallone `(rho, z)` sul cono posteriore."""
        ds = (self.tip_radius - self.r_pitch) / self.cos_d
        return (self.tip_radius, ds * self.sin_d)

    def to_toe(self, rho: float, z: float) -> tuple[float, float]:
        """Omotetia dal vertice del cono primitivo verso la punta (toe)."""
        k = self.toe_ratio
        return (k * rho, self.z_apex + k * (z - self.z_apex))

    def project_to_plane(self, rho: float, z: float, z_plane: float) -> float:
        """Raggio della retta vertice→`(rho, z)` sul piano `z = z_plane`."""
        return rho * (self.z_apex - z_plane) / (self.z_apex - z)


def bevel_cone_geometry(params: BevelGearParamsIR) -> BevelConeGeometry:
    delta = math.radians(params.pitch_angle_deg)
    return BevelConeGeometry(
        r_pitch=0.5 * params.module * params.teeth,
        z_apex=params.heel_distance_mm,
        cos_d=math.cos(delta),
        sin_d=math.sin(delta),
        tip_radius=params.tip_radius_mm,
        toe_ratio=(params.cone_distance_mm - params.face_width_mm) / params.cone_distance_mm,
    )


def heel_profile_polar(params: BevelGearParamsIR) -> list[tuple[float, float, float]]:
    """Contorno dei denti al tallone dall'IR, come punti `(rho, z, phi)`."""
    return [(math.hypot(x, y), z, math.atan2(y, x)) for x, y, z in params.heel_profile_mm]


def _plane_wire(
    geo: BevelConeGeometry,
    pts: list[tuple[float, float, float]],
    z_plane: float,
) -> Wire:
    """Sezione del solido rigato verso il vertice sul piano `z = z_plane`."""
    verts = []
    for rho, z, phi in pts:
        r = geo.project_to_plane(rho, z, z_plane)
        verts.append(Vector(r * math.cos(phi), r * math.sin(phi), z_plane))
    return Wire.make_polygon(verts)


def _blank_solid(geo: BevelConeGeometry, z_bottom: float) -> Solid:
    """Grezzo di rivoluzione: cono posteriore, cono di testa e cono frontale alla punta."""
    tan_d = geo.sin_d / geo.cos_d
    tip_h = geo.tip_heel
    tip_t = geo.to_toe(*tip_h)

    # Cono posteriore al tallone: rho = r_pitch + z / tan(delta)
    meridian: list[tuple[float, float]] = []
    rho_bottom = geo.r_pitch + z_bottom / tan_d
    if rho_bottom > 1e-3:
        meridian += [(0.0, z_bottom), (rho_bottom, z_bottom)]
    else:
        meridian.append((0.0, -geo.r_pitch * tan_d))
    meridian += [tip_h, tip_t]
    # Cono frontale alla punta (parallelo al posteriore) verso l'asse. Con coni ripidi
    # (delta > 45° circa) incontrerebbe l'asse sotto il tallone: lì si ferma a z = 0 e il
    # centro resta un velo pieno tra il fondo e il piano primitivo del tallone.
    z_front_axis = tip_t[1] - tip_t[0] * tan_d
    if z_front_axis >= 0.0:
        meridian.append((0.0, z_front_axis))
    else:
        meridian += [(tip_t[0] - tip_t[1] / tan_d, 0.0), (0.0, 0.0)]

    face = Face(Wire.make_polygon([Vector(r, 0.0, z) for r, z in meridian]))
    return Solid.revolve(face, 360.0, Axis.Z)


def build_bevel_gear_solid(params: BevelGearParamsIR) -> Shape:
    """Solido B-Rep di una ruota conica a 90° (asse `+Z`, primitivo al tallone su `z = 0`)."""
    if params.face_width_mm >= params.cone_distance_mm * 0.95:
        raise ValueError(
            f"Larghezza di fascia ({params.face_width_mm} mm) troppo vicina o superiore "
            f"alla generatrice del cono ({params.cone_distance_mm} mm)."
        )
    geo = bevel_cone_geometry(params)
    if geo.tip_heel[1] >= geo.z_apex * 0.9:
        raise ValueError(
            "Angolo primitivo troppo vicino a 90°: la testa del dente supera il vertice del cono."
        )

    pts = heel_profile_polar(params)
    # Difesa per payload costruiti a mano: la proiezione verso il vertice divide per z_apex - z
    if max(z for _, z, _ in pts) >= geo.z_apex * 0.9:
        raise ValueError(
            "Il contorno dei denti al tallone arriva troppo vicino al vertice del cono."
        )

    # Piani di taglio del solido rigato: sotto il piede al tallone e oltre la testa alla punta
    z_heel_plane = min(z for _, z, _ in pts) - 0.5
    toe_top = max(geo.to_toe(rho, z)[1] for rho, z, _ in pts)
    z_toe_plane = toe_top + min(0.5, 0.5 * (geo.z_apex - toe_top))

    wire_heel = _plane_wire(geo, pts, z_heel_plane)
    wire_toe = _plane_wire(geo, pts, z_toe_plane)
    toothed: Shape = Solid.loft([wire_heel, wire_toe], ruled=True)

    # Rifilatura con il grezzo: testa e piede esatti su cono posteriore, di testa e frontale
    gear_body: Shape = toothed & _blank_solid(geo, z_heel_plane)

    # Dorso / mozzo posteriore per supporto strutturale e fissaggio all'albero
    bore_r = max(0.5, params.bore_diameter_mm / 2.0)
    root_rho, root_z = min(((rho, z) for rho, z, _ in pts), key=lambda p: p[0])
    root_r = geo.project_to_plane(root_rho, root_z, z_heel_plane)
    hub_r = max(bore_r + 1.5, min(root_r * 0.92, bore_r + 3.5))
    hub_h = max(2.0, min(5.0, params.face_width_mm * 0.6))
    hub_bottom = z_heel_plane - hub_h

    # Il mozzo risale fino a z = 0.1 per unirsi al corpo anche con coni posteriori ripidi
    hub = Pos(0, 0, hub_bottom) * Cylinder(
        hub_r,
        0.1 - hub_bottom,
        align=(Align.CENTER, Align.CENTER, Align.MIN),
    )
    solid: Shape = gear_body + hub

    # Sottrazione foro calibrato passante (circolare o a D)
    bore_2d = d_bore_contour_2d(params.bore_diameter_mm, params.d_flat_depth_mm, segments=48)
    bore_cut = extrude_profile(
        bore_2d,
        holes=(),
        depth_mm=z_toe_plane - hub_bottom + 4.0,
        from_z_mm=hub_bottom - 2.0,
    )
    solid = solid - bore_cut

    if not solid.is_valid or solid.volume <= 0:
        raise ValueError("Solido B-Rep della ruota conica non valido.")
    return solid
