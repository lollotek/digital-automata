import pytest
from fastapi.testclient import TestClient

from app.main import create_app

# Porta esplicita: i test non dipendono da un `WEB_PORT` esportato nella shell.
WEB_PORT = 5173


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app(web_port=WEB_PORT))


def _allow_origin(client: TestClient, origin: str) -> str | None:
    res = client.get("/api/health", headers={"Origin": origin})
    return res.headers.get("access-control-allow-origin")


def test_health(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["schema_version"] == "0.7.0"


@pytest.mark.parametrize(
    "origin",
    [
        f"http://127.0.0.1:{WEB_PORT}",
        f"http://localhost:{WEB_PORT}",
        f"http://127.0.0.1:{WEB_PORT + 1000}",  # build degli E2E
        f"http://localhost:{WEB_PORT + 1000}",
    ],
)
def test_cors_origini_pwa(client: TestClient, origin: str) -> None:
    assert _allow_origin(client, origin) == origin


@pytest.mark.parametrize(
    "origin",
    ["https://example.com", f"http://127.0.0.1:{WEB_PORT + 1}", "http://127.0.0.1:8765"],
)
def test_cors_altre_origini_rifiutate(client: TestClient, origin: str) -> None:
    assert _allow_origin(client, origin) is None


def test_web_port_da_ambiente(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WEB_PORT", "5183")
    env_client = TestClient(create_app())
    assert _allow_origin(env_client, "http://127.0.0.1:5183") == "http://127.0.0.1:5183"
    assert _allow_origin(env_client, "http://127.0.0.1:6183") == "http://127.0.0.1:6183"
    assert _allow_origin(env_client, f"http://127.0.0.1:{WEB_PORT}") is None


def test_web_port_vuoto_usa_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WEB_PORT", "")
    env_client = TestClient(create_app())
    origin = f"http://127.0.0.1:{WEB_PORT}"
    assert _allow_origin(env_client, origin) == origin
