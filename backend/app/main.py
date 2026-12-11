"""Backend locale di Digital Automata (architecture.md §2.2, M7).

Servizio stateless via HTTP: riceve l'IR di fabbricazione nel corpo delle richieste
POST e restituisce solidi B-Rep in formato STEP, pacchetti ZIP di STEP e STL ad
alta qualità (inclusi gli ingranaggi conici a 90°).
"""

import os
from importlib.metadata import PackageNotFoundError, version

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from app.cad.export import (
    export_blender_bundle_zip,
    export_ir_step_zip,
    export_part_step,
    export_part_stl,
    safe_filename,
)
from app.models import BlenderBundleRequest, FabricationPartIR, StepBundleRequest
from app.schema import SCHEMA_VERSION


def _pkg_version(name: str, fallback: str) -> str:
    try:
        return version(name)
    except PackageNotFoundError:
        return fallback


def _app_version() -> str:
    return _pkg_version("digital-automata-backend", "0.5.0")


def _build123d_version() -> str:
    return _pkg_version("build123d", "unknown")


E2E_PORT_OFFSET = 1000
"""I test E2E servono la build di produzione su `WEB_PORT + 1000` (development.md §2)."""

EXPOSED_HEADERS = [
    "Content-Disposition",
    "X-DA-Volume-Mm3",
    "X-DA-BBox-Mm",
]


def allowed_origins(web_port: int) -> list[str]:
    """Solo le origini della PWA locale: dev (`WEB_PORT`) e build degli E2E (`WEB_PORT + 1000`)."""
    ports = (web_port, web_port + E2E_PORT_OFFSET)
    return [f"http://{host}:{port}" for port in ports for host in ("127.0.0.1", "localhost")]


def _cad_headers(
    filename: str, volume_mm3: float, bbox_mm: tuple[float, float, float]
) -> dict[str, str]:
    return {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-DA-Volume-Mm3": f"{volume_mm3:.2f}",
        "X-DA-BBox-Mm": f"{bbox_mm[0]:.2f}x{bbox_mm[1]:.2f}x{bbox_mm[2]:.2f}",
    }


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
        expose_headers=EXPOSED_HEADERS,
    )

    @application.get("/api/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "version": _app_version(),
            "schema_version": SCHEMA_VERSION,
            "build123d_version": _build123d_version(),
            "capabilities": ["step", "step_bundle", "stl", "blender_bundle"],
        }

    @application.post("/api/export/step")
    def export_step_endpoint(part: FabricationPartIR) -> Response:
        try:
            res = export_part_step(part)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        fname = f"{safe_filename(part.id)}.step"
        return Response(
            content=res.data,
            media_type="application/step",
            headers=_cad_headers(fname, res.build.volume_mm3, res.build.bbox_mm),
        )

    @application.post("/api/export/stl")
    def export_stl_endpoint(part: FabricationPartIR) -> Response:
        try:
            res = export_part_stl(part)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        fname = f"{safe_filename(part.id)}.stl"
        return Response(
            content=res.data,
            media_type="model/stl",
            headers=_cad_headers(fname, res.build.volume_mm3, res.build.bbox_mm),
        )

    @application.post("/api/export/step-bundle")
    def export_step_bundle_endpoint(req: StepBundleRequest) -> Response:
        try:
            data = export_ir_step_zip(req.ir, part_ids=req.part_ids)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        fname = f"{safe_filename(req.ir.project_name, 'automa')}_step.zip"
        return Response(
            content=data,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    @application.post("/api/export/blender-bundle")
    def export_blender_bundle_endpoint(req: BlenderBundleRequest) -> Response:
        try:
            data = export_blender_bundle_zip(
                req.ir,
                req.manifest,
                req.automa,
                include_step=req.include_step,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        fname = f"{safe_filename(req.ir.project_name, 'automa')}_blender.zip"
        return Response(
            content=data,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    return application


app = create_app()
