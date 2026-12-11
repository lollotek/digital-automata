"""Test di contratto IR TS ↔ Pydantic sui golden generati dai fixture.

I golden in `tests/golden/ir/` sono prodotti da `packages/fabrication/test/ir-golden.test.ts`
(core + `@da/fabrication`) per tutti i fixture validi: i modelli Pydantic con
`extra="forbid"` devono accettarli senza perdite e il backend deve costruire i conici dal
contorno dei denti calcolato dal core (D008).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.cad.bevel import build_bevel_gear_solid
from app.models import BevelGearParamsIR, FabricationIR

GOLDEN_IR_DIR = Path(__file__).parent / "golden" / "ir"
GOLDEN_IR_FILES = sorted(GOLDEN_IR_DIR.glob("*.ir.json"))
FIXTURES_DIR = Path(__file__).parents[2] / "fixtures"


def test_golden_ir_covers_every_fixture() -> None:
    fixtures = {p.name.removesuffix(".automa.json") for p in FIXTURES_DIR.glob("*.automa.json")}
    golden = {p.name.removesuffix(".ir.json") for p in GOLDEN_IR_FILES}
    assert fixtures == golden


@pytest.mark.parametrize("path", GOLDEN_IR_FILES, ids=lambda p: p.name)
def test_pydantic_accepts_golden_ir(path: Path) -> None:
    raw = json.loads(path.read_text("utf-8"))
    ir = FabricationIR.model_validate(raw)
    assert ir.ir_version == 2
    assert len(ir.parts) == len(raw["parts"])
    # Nessun campo perso o aggiunto nel passaggio TS → Pydantic
    dumped = ir.model_dump(mode="json", exclude_unset=True)
    assert json.loads(json.dumps(dumped)) == json.loads(json.dumps(raw))
    for part in ir.parts:
        assert (part.category == "bevel_gear") == (part.bevel_params is not None)


def test_backend_builds_fixture_bevels_from_core_profile() -> None:
    ir = FabricationIR.model_validate_json(
        (GOLDEN_IR_DIR / "wall_bevel_and_linkages.ir.json").read_text("utf-8")
    )
    bevels = [p for p in ir.parts if p.bevel_params is not None]
    assert len(bevels) == 2
    for part in bevels:
        params = part.bevel_params
        assert params is not None
        solid = build_bevel_gear_solid(params)
        assert solid.is_valid
        assert len(solid.solids()) == 1
        rho_max = max((v.X**2 + v.Y**2) ** 0.5 for v in solid.vertices())
        assert rho_max == pytest.approx(params.tip_radius_mm, abs=0.01)


def _wall_bevel_params() -> dict:
    raw = json.loads((GOLDEN_IR_DIR / "wall_bevel_and_linkages.ir.json").read_text("utf-8"))
    return next(p["bevel_params"] for p in raw["parts"] if p.get("bevel_params"))


def test_heel_profile_rejects_too_few_points_per_tooth() -> None:
    params = _wall_bevel_params()
    teeth = params["teeth"]
    one_per_tooth = [params["heel_profile_mm"][0]] * (teeth * 3)
    with pytest.raises(ValidationError, match="per dente"):
        BevelGearParamsIR.model_validate({**params, "heel_profile_mm": one_per_tooth})


def test_heel_profile_rejects_points_beyond_apex() -> None:
    params = _wall_bevel_params()
    profile = [list(p) for p in params["heel_profile_mm"]]
    profile[0][2] = params["heel_distance_mm"] + 1.0
    with pytest.raises(ValidationError, match="vertice"):
        BevelGearParamsIR.model_validate({**params, "heel_profile_mm": profile})
