"""Accesso ai JSON Schema generati da `packages/schema` (unica definizione dello schema)."""

import json
from functools import cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

REPO_ROOT = Path(__file__).resolve().parents[2]
GENERATED_DIR = REPO_ROOT / "packages" / "schema" / "generated"


@cache
def load_schema(name: str = "automa.schema.json") -> dict[str, Any]:
    with (GENERATED_DIR / name).open(encoding="utf-8") as f:
        return json.load(f)


def validator(name: str = "automa.schema.json") -> Draft202012Validator:
    checker = Draft202012Validator.FORMAT_CHECKER
    return Draft202012Validator(load_schema(name), format_checker=checker)


SCHEMA_VERSION: str = load_schema()["properties"]["schema_version"]["const"]
