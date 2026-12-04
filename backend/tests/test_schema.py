"""I fixture devono essere validi anche per il JSON Schema letto da Python.

Garantisce che TypeScript (Zod) e Python usino la stessa definizione dello schema.
"""

import json
from pathlib import Path

import pytest

from app.schema import REPO_ROOT, SCHEMA_VERSION, validator

FIXTURES = sorted((REPO_ROOT / "fixtures").glob("*.automa.json"))


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_ci_sono_fixture() -> None:
    assert FIXTURES, "nessun fixture in fixtures/"


@pytest.mark.parametrize("path", FIXTURES, ids=lambda p: p.name)
def test_fixture_valido(path: Path) -> None:
    errors = list(validator().iter_errors(_load(path)))
    assert errors == [], [e.message for e in errors]


def test_versione_schema() -> None:
    assert SCHEMA_VERSION == "0.6.0"


def test_campo_sconosciuto_rifiutato() -> None:
    doc = _load(FIXTURES[0])
    doc["meta"]["colour"] = "red"
    assert not validator().is_valid(doc)


def test_enum_non_valido_rifiutato() -> None:
    doc = _load(FIXTURES[0])
    doc["drives"][0]["direction"] = "clockwise"
    assert not validator().is_valid(doc)


def test_impostazioni_schema_presente() -> None:
    assert validator("settings.schema.json") is not None
