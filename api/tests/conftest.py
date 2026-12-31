import pytest

API_KEY = {"X-Meridian-Key": "test-secret"}


@pytest.fixture(autouse=True)
def api_shared_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("API_SHARED_SECRET", API_KEY["X-Meridian-Key"])
    monkeypatch.delenv("FRED_API_KEY", raising=False)
    monkeypatch.delenv("ALERTS_WEB", raising=False)
