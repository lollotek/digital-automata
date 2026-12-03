"""Backend locale di Digital Automata (architecture.md §2.2).

In M0 espone solo lo stato del servizio. È senza stato: la PWA invierà l'IR di
fabbricazione nel corpo delle richieste e riceverà i file generati (STEP in M7).
"""

import os
from importlib.metadata import PackageNotFoundError, version

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.schema import SCHEMA_VERSION


def _app_version() -> str:
    try:
        return version("digital-automata-backend")
    except PackageNotFoundError:
        return "0.5.0"


def _allowed_origins() -> list[str]:
    """Solo l'origine della PWA locale (porta da `.env.local`, vedi scripts/dev.mjs)."""
    web_port = os.environ.get("WEB_PORT", "5173")
    return [f"http://127.0.0.1:{web_port}", f"http://localhost:{web_port}"]


app = FastAPI(title="Digital Automata backend", version=_app_version())
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "version": _app_version(), "schema_version": SCHEMA_VERSION}
