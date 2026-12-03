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


E2E_PORT_OFFSET = 1000
"""I test E2E servono la build di produzione su `WEB_PORT + 1000` (development.md §2)."""


def allowed_origins(web_port: int) -> list[str]:
    """Solo le origini della PWA locale: dev (`WEB_PORT`) e build degli E2E (`WEB_PORT + 1000`)."""
    ports = (web_port, web_port + E2E_PORT_OFFSET)
    return [f"http://{host}:{port}" for port in ports for host in ("127.0.0.1", "localhost")]


def create_app(web_port: int | None = None) -> FastAPI:
    """Crea l'app; senza `web_port` usa `WEB_PORT` (da `.env.local`, vedi scripts/dev.mjs)."""
    if web_port is None:
        web_port = int(os.environ.get("WEB_PORT") or "5173")
    application = FastAPI(title="Digital Automata backend", version=_app_version())
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins(web_port),
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )

    @application.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": _app_version(), "schema_version": SCHEMA_VERSION}

    return application


app = create_app()
