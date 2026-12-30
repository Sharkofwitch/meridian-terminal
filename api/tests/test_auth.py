import socket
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
    [
        "/openapi.json",
        "/quote/AAPL",
        "/quotes?symbols=AAPL",
        "/screener",
        "/compare?symbols=AAPL,MSFT",
        "/filings/AAPL",
        "/filing/AAPL/0000000007-26-000001",
        "/export/compare.csv?symbols=AAPL,MSFT",
        "/export/watchlist.csv?symbols=AAPL",
        "/export/screener.csv",
        "/export/portfolio.csv",
        "/portfolio",
        "/calendar",
        "/earnings?symbols=AAPL",
        "/absent",
    ],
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
    monkeypatch.setenv("TRUST_CF_CONNECTING_IP", "true")
    with TestClient(app) as client:
        ip = {"CF-Connecting-IP": "203.0.113.10"}
        for _ in range(60):
            assert client.get("/openapi.json", headers={**KEY, **ip}).status_code == 200
        blocked = client.get("/openapi.json", headers={**KEY, **ip})
        assert blocked.status_code == 429
        assert 0 < int(blocked.headers["Retry-After"]) <= 60
        body = blocked.json()
        assert body["error"]["code"] == "too_many_requests"
        assert body["error"]["message"] == "Too many requests."
        assert body["error"]["retryAfter"] == int(blocked.headers["Retry-After"])
        assert body["source"] == "Meridian API"
        assert datetime.fromisoformat(body["asOf"]).tzinfo is not None
        assert "203.0.113.10" not in blocked.text

        other = {"CF-Connecting-IP": "203.0.113.11"}
        assert client.get("/openapi.json", headers={**KEY, **other}).status_code == 200
        assert client.get("/openapi.json", headers=ip).status_code == 401
        assert client.get("/health").status_code == 200


def test_proxy_client_ip_header_gets_separate_rate_limit_buckets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("TRUST_CF_CONNECTING_IP", raising=False)
    with TestClient(app) as client:
        first = {"X-Meridian-Client-IP": "203.0.113.20"}
        for _ in range(60):
            assert (
                client.get("/openapi.json", headers={**KEY, **first}).status_code == 200
            )
        blocked = client.get("/openapi.json", headers={**KEY, **first})
        assert blocked.status_code == 429
        assert "203.0.113.20" not in blocked.text

        second = {"X-Meridian-Client-IP": "203.0.113.21"}
        assert client.get("/openapi.json", headers={**KEY, **second}).status_code == 200


def test_cf_connecting_ip_is_ignored_by_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("TRUST_CF_CONNECTING_IP", raising=False)
    with TestClient(app) as client:
        first = {"CF-Connecting-IP": "203.0.113.30"}
        for _ in range(60):
            assert (
                client.get("/openapi.json", headers={**KEY, **first}).status_code == 200
            )
        spoofed = {"CF-Connecting-IP": "203.0.113.31"}
        blocked = client.get("/openapi.json", headers={**KEY, **spoofed})
        assert blocked.status_code == 429
        assert "203.0.113.31" not in blocked.text


def test_cf_connecting_ip_is_trusted_for_a_cloudflared_peer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("TRUST_CF_CONNECTING_IP", raising=False)
    monkeypatch.setattr(
        "meridian.security.socket.getaddrinfo",
        lambda *_args, **_kwargs: [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                6,
                "",
                ("172.18.0.9", 0),
            )
        ],
    )
    with TestClient(app, client=("172.18.0.9", 50000)) as client:
        first = {"CF-Connecting-IP": "203.0.113.40"}
        for _ in range(60):
            assert (
                client.get("/openapi.json", headers={**KEY, **first}).status_code == 200
            )
        assert (
            client.get(
                "/openapi.json",
                headers={**KEY, "CF-Connecting-IP": "203.0.113.40"},
            ).status_code
            == 429
        )
        other = {"CF-Connecting-IP": "203.0.113.41"}
        assert client.get("/openapi.json", headers={**KEY, **other}).status_code == 200


def test_coarse_limit_runs_before_auth_and_covers_health(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr("meridian.main.COARSE_RATE_LIMIT", 5)
    with TestClient(app) as client:
        for _ in range(3):
            assert client.get("/health").status_code == 200
        for _ in range(2):
            assert client.get("/openapi.json").status_code == 401
        for path, headers in (("/health", {}), ("/openapi.json", KEY)):
            blocked = client.get(path, headers=headers)
            assert_error(blocked, 429, "too_many_requests", "Too many requests.")
            assert 0 < int(blocked.headers["Retry-After"]) <= 60
            assert blocked.json()["error"]["retryAfter"] == int(
                blocked.headers["Retry-After"]
            )


def test_coarse_limit_is_per_client_ip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr("meridian.main.COARSE_RATE_LIMIT", 2)
    with TestClient(app) as client:
        first = {**KEY, "X-Meridian-Client-IP": "203.0.113.50"}
        assert client.get("/health", headers=first).status_code == 200
        assert client.get("/health", headers=first).status_code == 200
        assert client.get("/health", headers=first).status_code == 429
        second = {**KEY, "X-Meridian-Client-IP": "203.0.113.51"}
        assert client.get("/health", headers=second).status_code == 200


def test_unauthenticated_callers_cannot_spoof_client_ip_headers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("TRUST_CF_CONNECTING_IP", raising=False)
    monkeypatch.setattr("meridian.main.COARSE_RATE_LIMIT", 2)
    with TestClient(app) as client:
        first = {
            "X-Meridian-Client-IP": "203.0.113.60",
            "CF-Connecting-IP": "203.0.113.61",
        }
        assert client.get("/health", headers=first).status_code == 200
        assert client.get("/health", headers=first).status_code == 200
        rotated = {
            "X-Meridian-Client-IP": "203.0.113.62",
            "CF-Connecting-IP": "203.0.113.63",
        }
        assert client.get("/health", headers=rotated).status_code == 429
