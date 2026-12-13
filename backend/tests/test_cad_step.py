"""Test del motore CAD B-Rep (`build123d`) e degli endpoint STEP/STL/ZIP (M7)."""

from __future__ import annotations

import io
import json
import math
import struct
import tempfile
import zipfile
from pathlib import Path

import pytest
from build123d import Pos, Rot, import_step
from fastapi.testclient import TestClient

from app.cad.bevel import build_bevel_gear_solid
from app.cad.builder import build_part_solid
from app.cad.export import export_part_step, export_part_stl
from app.main import create_app
from app.models import (
    BevelGearParamsIR,
    BossOpIR,
    DFlatOpIR,
    ExtrudeOpIR,
    FabricationIR,
    FabricationPartIR,
    GrooveOpIR,
    MarkerOpIR,
    PocketOpIR,
)


def _circle_2d(radius: float, segments: int = 48, ccw: bool = True) -> list[tuple[float, float]]:
    pts = [
        (
            radius * math.cos(2.0 * math.pi * i / segments),
            radius * math.sin(2.0 * math.pi * i / segments),
        )
        for i in range(segments)
    ]
    return pts if ccw else list(reversed(pts))


def _rect_2d(w: float, h: float, ccw: bool = True) -> list[tuple[float, float]]:
    hw, hh = w / 2.0, h / 2.0
    pts = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
    return pts if ccw else list(reversed(pts))


def _reimport_step_metrics(step_bytes: bytes) -> tuple[float, tuple[float, float, float]]:
    assert step_bytes.startswith(b"ISO-10303-21;")
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "reimport.step"
        p.write_bytes(step_bytes)
        shape = import_step(p)
    bb = shape.bounding_box()
    return (
        float(shape.volume),
        (float(bb.size.X), float(bb.size.Y), float(bb.size.Z)),
    )


def _sample_gear_with_hub() -> FabricationPartIR:
    # Ruota cilindrica semplificata con mozzo (`boss`) e foro calibrato
    return FabricationPartIR(
        id="gear_driver",
        label="Ruota motrice (z=18, m=1.25)",
        category="gear",
        process="fdm",
        exports=["stl", "svg", "dxf", "step"],
        params_hash="1111222233334444",
        thickness_mm=6.0,
        outer=_circle_2d(12.0, 64, ccw=True),
        holes=[_circle_2d(3.9, 48, ccw=False)],
        operations=[
            ExtrudeOpIR(kind="extrude", depth_mm=6.0),
            BossOpIR(
                kind="boss", outer=_circle_2d(7.0, 48, ccw=True), height_mm=3.6, from_z_mm=6.0
            ),
        ],
    )


def _sample_bushing() -> FabricationPartIR:
    return FabricationPartIR(
        id="bushing_shaft_main",
        label="Boccola shaft_main",
        category="bushing",
        process="fdm",
        exports=["stl", "step"],
        params_hash="2222333344445555",
        thickness_mm=5.0,
        outer=_circle_2d(6.2, 48, ccw=True),
        holes=[_circle_2d(4.2, 48, ccw=False)],
        operations=[
            ExtrudeOpIR(kind="extrude", depth_mm=5.0),
            BossOpIR(
                kind="boss", outer=_circle_2d(7.7, 48, ccw=True), height_mm=1.5, from_z_mm=0.0
            ),
        ],
    )


def _sample_shaft() -> FabricationPartIR:
    return FabricationPartIR(
        id="shaft_main",
        label="Albero stampato shaft_main",
        category="shaft",
        process="fdm",
        exports=["stl", "step"],
        params_hash="3333444455556666",
        thickness_mm=40.0,
        outer=_circle_2d(4.0, 48, ccw=True),
        holes=[],
        operations=[
            ExtrudeOpIR(kind="extrude", depth_mm=40.0),
            DFlatOpIR(kind="d_flat", flat_depth_mm=0.8, span_offset_mm=(5.0, 30.0)),
            GrooveOpIR(kind="groove", axial_offset_mm=35.0, width_mm=1.4, depth_mm=0.6),
        ],
    )


def _sample_cam_positive() -> FabricationPartIR:
    return FabricationPartIR(
        id="cam_pos",
        label="Camma a canale",
        category="cam_positive",
        process="fdm",
        exports=["stl", "step"],
        params_hash="4444555566667777",
        thickness_mm=8.0,
        outer=_circle_2d(22.0, 64, ccw=True),
        holes=[_circle_2d(3.0, 36, ccw=False)],
        operations=[
            ExtrudeOpIR(kind="extrude", depth_mm=8.0),
            PocketOpIR(
                kind="pocket",
                outer=_circle_2d(17.0, 48, ccw=True),
                inner=_circle_2d(11.0, 48, ccw=True),
                depth_mm=5.0,
                from_z_mm=3.0,
            ),
        ],
    )


def _sample_bevel(backlash: float = 0.15, d_flat: float | None = 0.6) -> FabricationPartIR:
    # Coppia conica 16/24 denti, m=1.5, alpha=20°, b=5 mm (identica a wall_bevel_and_linkages)
    params = _bevel_params(16, 24, backlash=backlash).model_copy(update={"d_flat_depth_mm": d_flat})
    return FabricationPartIR(
        id="bevel_in_to_vert_driver",
        label="Conica motrice (z=16, m=1.5)",
        category="bevel_gear",
        process="fdm",
        exports=["step"],
        params_hash="5555666677778888",
        thickness_mm=5.0,
        outer=_circle_2d(params.tip_radius_mm, 48, ccw=True),
        holes=[_circle_2d(2.9, 36, ccw=False)],
        operations=[ExtrudeOpIR(kind="extrude", depth_mm=5.0)],
        bevel_params=params,
    )


def test_gear_with_hub_volume_and_step_roundtrip() -> None:
    part = _sample_gear_with_hub()
    res = export_part_step(part)
    expected_vol = math.pi * (12.0**2 - 3.9**2) * 6.0 + math.pi * (7.0**2 - 3.9**2) * 3.6
    assert res.build.volume_mm3 == pytest.approx(expected_vol, rel=0.02)
    assert res.build.bbox_mm[2] == pytest.approx(9.6, abs=0.05)

    re_vol, re_bbox = _reimport_step_metrics(res.data)
    assert re_vol == pytest.approx(res.build.volume_mm3, rel=0.005)
    assert re_bbox[2] == pytest.approx(9.6, abs=0.05)


def test_bushing_flange_volume_and_step_roundtrip() -> None:
    part = _sample_bushing()
    res = export_part_step(part)
    expected_vol = math.pi * (6.2**2 - 4.2**2) * 5.0 + math.pi * (7.7**2 - 6.2**2) * 1.5
    assert res.build.volume_mm3 == pytest.approx(expected_vol, rel=0.02)
    assert res.build.bbox_mm[0] == pytest.approx(15.4, abs=0.1)
    assert res.build.bbox_mm[2] == pytest.approx(5.0, abs=0.05)

    re_vol, re_bbox = _reimport_step_metrics(res.data)
    assert re_vol == pytest.approx(res.build.volume_mm3, rel=0.005)
    assert re_bbox[2] == pytest.approx(5.0, abs=0.05)


def test_shaft_d_flat_and_circlip_groove() -> None:
    part = _sample_shaft()
    res = export_part_step(part)
    full_cyl = math.pi * (4.0**2) * 40.0
    # Volume deve essere strettamente minore del cilindro pieno (d_flat + groove rimossi)
    assert 0 < res.build.volume_mm3 < full_cyl * 0.96
    assert res.build.bbox_mm[2] == pytest.approx(40.0, abs=0.05)
    # Sul lato +X il piatto a D non intacca l'intera lunghezza, quindi X resta ~8 mm
    assert res.build.bbox_mm[0] == pytest.approx(8.0, abs=0.1)

    re_vol, _ = _reimport_step_metrics(res.data)
    assert re_vol == pytest.approx(res.build.volume_mm3, rel=0.005)


def test_cam_positive_pocket_reduces_volume() -> None:
    part = _sample_cam_positive()
    built = build_part_solid(part)
    full_disk = math.pi * (22.0**2 - 3.0**2) * 8.0
    pocket_vol = math.pi * (17.0**2 - 11.0**2) * 5.0
    assert built.volume_mm3 == pytest.approx(full_disk - pocket_vol, rel=0.02)
    assert built.bbox_mm[2] == pytest.approx(8.0, abs=0.05)


def test_calibration_markers_emboss_and_notch() -> None:
    base = FabricationPartIR(
        id="cal_base",
        label="Provino base",
        category="calibration_test",
        process="fdm",
        exports=["stl", "step"],
        params_hash="aaaa",
        thickness_mm=4.0,
        outer=_rect_2d(30.0, 16.0, ccw=True),
        holes=[],
        operations=[ExtrudeOpIR(kind="extrude", depth_mm=4.0)],
    )
    embossed = base.model_copy(
        update={
            "id": "cal_emboss",
            "operations": [
                ExtrudeOpIR(kind="extrude", depth_mm=4.0),
                MarkerOpIR(
                    kind="marker_emboss",
                    label="0.20",
                    position=(0.0, 0.0),
                    size_mm=4.0,
                    depth_mm=0.8,
                ),
            ],
        }
    )
    notched = base.model_copy(
        update={
            "id": "cal_notch",
            "operations": [
                ExtrudeOpIR(kind="extrude", depth_mm=4.0),
                MarkerOpIR(
                    kind="marker_notch",
                    label="1",
                    position=(0.0, 0.0),
                    size_mm=1.6,
                    depth_mm=0.8,
                ),
            ],
        }
    )
    v_base = build_part_solid(base).volume_mm3
    v_emb = build_part_solid(embossed).volume_mm3
    v_not = build_part_solid(notched).volume_mm3
    assert v_emb > v_base
    assert v_not < v_base


def test_bevel_gear_backlash_step_and_stl() -> None:
    bevel_tight = _sample_bevel(backlash=0.0, d_flat=0.6)
    bevel_loose = _sample_bevel(backlash=0.25, d_flat=0.6)

    res_tight = export_part_step(bevel_tight)
    res_loose = export_part_step(bevel_loose)
    # Il gioco circolare assottiglia i denti: volume strettamente minore
    assert res_loose.build.volume_mm3 < res_tight.build.volume_mm3

    re_vol, re_bbox = _reimport_step_metrics(res_loose.data)
    assert re_vol == pytest.approx(res_loose.build.volume_mm3, rel=0.005)
    # Diametro esterno compatibile con 2 * tip_radius_mm (~26.5 mm)
    assert 22.0 < re_bbox[0] < 32.0
    assert 22.0 < re_bbox[1] < 32.0

    # Export STL binario ad alta qualità per la ruota conica
    stl_res = export_part_stl(bevel_loose)
    assert len(stl_res.data) > 84
    tri_count = struct.unpack_from("<I", stl_res.data, 80)[0]
    assert tri_count > 100
    assert len(stl_res.data) == 84 + tri_count * 50


GOLDEN_DIR = Path(__file__).parent / "golden"
# Parametri conici con il contorno dei denti calcolato dal core TS (D008), generati da
# `packages/fabrication/test/ir-golden.test.ts`.
BEVEL_GOLDEN: dict[str, dict] = json.loads((GOLDEN_DIR / "bevel_params.json").read_text("utf-8"))


def _bevel_params(z: int, z_mate: int, backlash: float = 0.1) -> BevelGearParamsIR:
    return BevelGearParamsIR.model_validate(BEVEL_GOLDEN[f"z{z}_{z_mate}_b{backlash:g}"])


@pytest.mark.parametrize(
    ("z", "z_mate"),
    [(10, 40), (16, 24), (20, 20), (24, 16), (40, 10)],
    ids=["delta14", "delta34", "delta45", "delta56", "delta76"],
)
def test_bevel_gear_tip_and_root_radii_at_heel(z: int, z_mate: int) -> None:
    """Testa e piede al tallone sul cono posteriore, per angoli primitivi sotto, a e sopra 45°."""
    params = _bevel_params(z, z_mate)
    solid = build_bevel_gear_solid(params)
    assert solid.is_valid
    assert len(solid.solids()) == 1

    delta = math.radians(params.pitch_angle_deg)
    r_pitch = 0.5 * params.module * z
    h_f = 1.25 * params.module
    root_rho = r_pitch - h_f * math.cos(delta)
    root_z = -h_f * math.sin(delta)
    tip_z = params.module * math.sin(delta)

    verts = [(math.hypot(v.X, v.Y), v.Z) for v in solid.vertices()]
    rho_max = max(r for r, _ in verts)
    assert rho_max == pytest.approx(params.tip_radius_mm, abs=0.01)
    # Lo spigolo di testa più esterno sta sul cono posteriore al tallone
    assert any(abs(r - params.tip_radius_mm) < 0.01 and abs(zz - tip_z) < 0.01 for r, zz in verts)
    # Il piede del dente al tallone è a r_pitch - h_f·cos(delta), quindi i denti esistono
    assert any(abs(r - root_rho) < 0.02 and abs(zz - root_z) < 0.02 for r, zz in verts)


def test_bevel_pair_meshes_without_interference() -> None:
    """Coppia 16/24 montata a 90° con vertici coincidenti: fasata ingrana, sfasata interferisce."""
    p1 = _bevel_params(16, 24)
    p2 = _bevel_params(24, 16)
    pinion = build_bevel_gear_solid(p1)
    gear = build_bevel_gear_solid(p2)

    def mounted(phase_deg: float):
        # Asse della ruota (tallone → vertice) lungo -X, vertice nel vertice del pignone
        return (
            Pos(0, 0, p1.heel_distance_mm)
            * Rot(0, -90, 0)
            * Pos(0, 0, -p2.heel_distance_mm)
            * Rot(0, 0, phase_deg)
            * gear
        )

    half_pitch = 180.0 / p2.teeth
    in_mesh = pinion & mounted(180.0 + half_pitch)
    tooth_on_tooth = pinion & mounted(180.0)
    assert in_mesh.volume == pytest.approx(0.0, abs=0.05)
    assert tooth_on_tooth.volume > 10.0


def test_api_export_endpoints() -> None:
    client = TestClient(create_app(web_port=5173))

    health = client.get("/api/health")
    assert health.status_code == 200
    body = health.json()
    assert body["status"] == "ok"
    assert "step" in body["capabilities"]
    assert body["build123d_version"] != "unknown"

    bushing = _sample_bushing()
    res_step = client.post("/api/export/step", json=bushing.model_dump())
    assert res_step.status_code == 200
    assert res_step.content.startswith(b"ISO-10303-21;")
    assert float(res_step.headers["x-da-volume-mm3"]) > 0
    assert "x" in res_step.headers["x-da-bbox-mm"]

    bevel = _sample_bevel()
    res_stl = client.post("/api/export/stl", json=bevel.model_dump())
    assert res_stl.status_code == 200
    tri_count = struct.unpack_from("<I", res_stl.content, 80)[0]
    assert len(res_stl.content) == 84 + tri_count * 50

    ir = FabricationIR(
        ir_version=2,
        project_name="test_bundle",
        schema_version="0.6.0",
        parts=[bushing, _sample_gear_with_hub()],
        warnings=[],
    )
    res_zip = client.post("/api/export/step-bundle", json={"ir": ir.model_dump()})
    assert res_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res_zip.content)) as zf:
        names = set(zf.namelist())
        assert "bushing_shaft_main.step" in names
        assert "gear_driver.step" in names
        assert "manifest.json" in names
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["project_name"] == "test_bundle"
        assert len(manifest["parts"]) == 2
        assert zf.read("bushing_shaft_main.step").startswith(b"ISO-10303-21;")


def test_crankshaft_step_roundtrip() -> None:
    from app.models import CrankshaftParamsIR, CrankshaftThrowIR

    crank = FabricationPartIR(
        id="shaft_crank",
        label="Albero a gomiti test",
        category="shaft",
        process="fdm",
        exports=["stl", "step"],
        params_hash="crank1",
        thickness_mm=100.0,
        outer=_circle_2d(3.0, ccw=True),
        holes=[],
        operations=[ExtrudeOpIR(kind="extrude", depth_mm=100.0)],
        crank_params=CrankshaftParamsIR(
            diameter_mm=6.0,
            length_mm=100.0,
            throws=[
                CrankshaftThrowIR(
                    id="throw_1",
                    span_offset_mm=(25.0, 45.0),
                    radius_mm=12.0,
                    phase_deg=0.0,
                    pin_diameter_mm=5.0,
                    web_thickness_mm=3.6,
                ),
                CrankshaftThrowIR(
                    id="throw_2",
                    span_offset_mm=(55.0, 75.0),
                    radius_mm=12.0,
                    phase_deg=180.0,
                    pin_diameter_mm=5.0,
                    web_thickness_mm=3.6,
                ),
            ],
        ),
    )
    res = export_part_step(crank)
    assert res.build.is_valid
    assert res.build.volume_mm3 > 2500.0
    assert res.build.bbox_mm[2] == pytest.approx(100.0, abs=0.2)
    re_vol, _ = _reimport_step_metrics(res.data)
    assert re_vol == pytest.approx(res.build.volume_mm3, rel=0.005)
