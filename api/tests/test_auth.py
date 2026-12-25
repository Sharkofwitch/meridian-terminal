from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from meridian.main import app

KEY = {"X-Meridian-Key": "test-secret"}


def assert_error(response: Response, status: int, code: str, message: str) -> None:
    assert response.status_code == status
    body = response.json()
    assert body["error"]["code"] == code
    assert body["error"]["message"] == message
    assert body["source"] == "Meridian API"
    assert datetime.fromisoformat(body["asOf"]).tzinfo is not None


@pytest.mark.parametrize(
    "path",
    ["/openapi.json", "/quote/AAPL", "/quotes?symbols=AAPL", "/absent"],
)
@pytest.mark.parametrize(
    "headers",
    [{}, {"X-Meridian-Key": "wrong"}, {"X-Meridian-Key": "test-secret "}],
)
def test_data_routes_require_the_shared_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    headers: dict[str, str],
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        response = client.get(path, headers=headers)
        assert_error(
            response,
            401,
            "unauthorized",
            "Missing or invalid X-Meridian-Key.",
        )
        assert "wrong" not in response.text
        assert "test-secret" not in response.text


def test_health_is_open_and_returns_only_status(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        response = client.get("/health")
        assert response.status_code == 200
        body = response.json()
        assert set(body) == {"data", "asOf", "source", "stale"}
        assert body["data"] == {"status": "ok"}
        assert body["source"] == "Meridian API" and body["stale"] is False
        assert datetime.fromisoformat(body["asOf"]).tzinfo is not None


def test_valid_key_reaches_api_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        spec = client.get("/openapi.json", headers=KEY)
        assert spec.status_code == 200
        assert "/health" in spec.json()["paths"]
        assert client.get("/quote/!bad", headers=KEY).status_code == 422
        assert client.get("/absent", headers=KEY).status_code == 404


def test_missing_configured_secret_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("API_SHARED_SECRET")
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        response = client.get("/openapi.json", headers=KEY)
        assert_error(
            response,
            503,
            "service_unavailable",
            "API_SHARED_SECRET is not configured.",
        )


def test_edge_rate_limit_is_per_ip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        ip = {"CF-Connecting-IP": "203.0.113.10"}
        for _ in range(60):
            assert client.get("/openapi.json", headers={**KEY, **ip}).status_code == 200
        blocked = client.get("/openapi.json", headers={**KEY, **ip})
        assert blocked.status_code == 429
        assert 0 < int(blocked.headers["Retry-After"]) <= 60
        body = blocked.json()
        assert body["error"]["code"] == "too_many_requests"
        assert body["error"]["retryAfter"] == int(blocked.headers["Retry-After"])
        assert body["source"] == "Meridian API"
        assert datetime.fromisoformat(body["asOf"]).tzinfo is not None
        assert "203.0.113.10" not in blocked.text

        other = {"CF-Connecting-IP": "203.0.113.11"}
        assert client.get("/openapi.json", headers={**KEY, **other}).status_code == 200
        assert client.get("/openapi.json", headers=ip).status_code == 401
        assert client.get("/health").status_code == 200
