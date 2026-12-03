from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health() -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["schema_version"] == "0.5.0"


def test_cors_solo_origine_pwa() -> None:
    ok = client.get("/api/health", headers={"Origin": "http://127.0.0.1:5173"})
    assert ok.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"
    other = client.get("/api/health", headers={"Origin": "https://example.com"})
    assert "access-control-allow-origin" not in other.headers
