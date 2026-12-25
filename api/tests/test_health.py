from datetime import UTC, datetime

from fastapi.testclient import TestClient

from meridian.main import app

KEY = {"X-Meridian-Key": "test-secret"}


def test_health_matches_contract() -> None:
    with TestClient(app) as client:
        before = datetime.now(UTC)
        response = client.get("/health")
        assert response.status_code == 200
        body = response.json()
        assert before <= datetime.fromisoformat(body["asOf"]) <= datetime.now(UTC)
        assert body["source"] == "Meridian API"
        assert body["data"] == {"status": "ok"}
        assert body["stale"] is False
        spec = client.get("/openapi.json", headers=KEY).json()
        health = spec["paths"]["/health"]["get"]["responses"]["200"]
        ref = health["content"]["application/json"]["schema"]["$ref"]
        schema = spec["components"]["schemas"][ref.split("/")[-1]]
        assert set(schema["required"]) == set(body)


def test_missing_resource_is_a_dated_error() -> None:
    with TestClient(app) as client:
        response = client.get("/absent", headers=KEY)
        assert response.status_code == 404
        error = response.json()
        assert error["error"] == {"code": "not_found", "message": "Not Found"}
        assert error["source"] == "Meridian API"
        assert datetime.fromisoformat(error["asOf"]).tzinfo
