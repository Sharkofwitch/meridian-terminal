from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock
from zoneinfo import ZoneInfo

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.macro import Macro
from meridian.main import app
from meridian.models import ReleaseCalendar
from meridian.providers import SourceError
from meridian.screener import UNIVERSE

NOW = datetime(2026, 12, 28, 16, tzinfo=UTC)
BERLIN = ZoneInfo("Europe/Berlin")


def test_published_schedules_work_without_fred(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app, headers=API_KEY) as client:
        response = client.get("/calendar")
        assert response.status_code == 200
        assert {"/calendar", "/earnings"} <= client.get("/openapi.json").json()[
            "paths"
        ].keys()
        assert client.get("/macro/dashboard").status_code == 503
    body = response.json()
    assert body["source"] and body["asOf"] and not body["stale"]
    assert body["data"]["universe"] == list(UNIVERSE)
    fed, ecb, cpi, jobs = body["data"]["schedules"]
    for row in (fed, ecb, cpi, jobs):
        assert row["source"] and row["asOf"] and row["title"]
        assert row["dates"] == sorted(set(row["dates"]))
        assert not row["staleSince"]
    assert fed["zone"] == cpi["zone"] == jobs["zone"] == "America/New_York"
    assert ecb["zone"] == "Europe/Berlin"
    assert "2027-01-27T14:00:00-05:00" in fed["dates"]
    assert "2027-03-17T14:00:00-04:00" in fed["dates"]
    assert not any(d.startswith("2027-10-") for d in fed["dates"])
    assert "2027-03-18T14:15:00+01:00" in ecb["dates"]
    assert "2027-04-29T14:15:00+02:00" in ecb["dates"]
    assert "2027-02-11T08:30:00-05:00" in cpi["dates"]
    assert "2027-10-08T08:30:00-04:00" in jobs["dates"]
    assert "2027-01-08T08:30:00-05:00" in jobs["dates"]
    assert len(cpi["dates"]) == len(jobs["dates"]) == 12


@pytest.mark.parametrize(
    ("local", "berlin"),
    [
        ("2027-03-05T08:30:00-05:00", "14:30"),
        ("2027-03-17T14:00:00-04:00", "19:00"),
        ("2027-04-02T08:30:00-04:00", "14:30"),
        ("2027-11-05T08:30:00-04:00", "13:30"),
        ("2027-11-10T08:30:00-05:00", "14:30"),
    ],
)
def test_scheduled_instants_follow_us_and_european_clock_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, local: str, berlin: str
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app, headers=API_KEY) as client:
        schedules = client.get("/calendar").json()["data"]["schedules"]
    assert local in [at for row in schedules for at in row["dates"]]
    assert datetime.fromisoformat(local).astimezone(BERLIN).strftime("%H:%M") == berlin


def test_fred_shares_release_cache_and_degrades_per_schedule(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    calls: Counter[int] = Counter()
    current = NOW

    def releases(release: int, now: datetime) -> ReleaseCalendar:
        calls[release] += 1
        if release == 50 or now > NOW:
            raise SourceError("FRED", "Calendar offline.", 502)
        return ReleaseCalendar(
            source="FRED", asOf=now, dates=[date(2027, 1, 13), date(2027, 2, 12)]
        )

    provider = Mock()
    provider.releases = releases
    with TestClient(app, headers=API_KEY) as client:
        service = Macro(tmp_path / "test.sqlite", provider, lambda: current)
        service.fred.spacing = 0
        app.state.macro = service
        body = client.get("/calendar").json()
        fed, ecb, cpi, jobs = body["data"]["schedules"]
        assert "FRED" in cpi["source"] and "BLS" in cpi["source"]
        assert cpi["dates"] == ["2027-01-13T08:30:00-05:00", "2027-02-12"]
        assert "BLS" in jobs["source"] and "FRED" in jobs["note"]
        assert jobs["dates"][0] == "2027-01-08T08:30:00-05:00"
        assert body["expiresAt"] == "2026-12-28T16:01:00Z"
        client.get("/calendar?wait=true")
        assert calls == {10: 1, 50: 1}
        assert service.calendars.read("macro:release:10") is not None
        provider.observations.assert_not_called()
        current += timedelta(hours=6)
        stale = client.get("/calendar?wait=true").json()
        assert stale["stale"] and not stale["refreshing"]
        other_fed, other_ecb, old, fallback = stale["data"]["schedules"]
        assert (fed, ecb) == (other_fed, other_ecb)
        assert old["dates"] == cpi["dates"] and old["asOf"] == cpi["asOf"]
        assert old["staleSince"] == "2026-12-28T22:00:00Z"
        assert old["note"] == "Calendar offline."
        assert fallback["dates"] == jobs["dates"]
        assert calls == {10: 2, 50: 2}

        current = datetime(2027, 3, 1, tzinfo=UTC)
        expired = client.get("/calendar?wait=true").json()["data"]["schedules"][2]
        assert expired["source"] == "BLS · curated"
        assert "2027-03-10T08:30:00-05:00" in expired["dates"]
        assert "FRED" in expired["note"]


def test_fred_exhaustion_uses_the_known_release_minute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    current = datetime(2027, 1, 13, 13, 30, 45, tzinfo=UTC)
    provider = Mock()
    provider.releases.return_value = ReleaseCalendar(
        source="FRED", asOf=current, dates=[current.date()]
    )
    with TestClient(app, headers=API_KEY) as client:
        service = Macro(tmp_path / "test.sqlite", provider, lambda: current)
        service.fred.spacing = 0
        app.state.macro = service
        during = client.get("/calendar").json()
        assert during["expiresAt"] == "2027-01-13T13:31:00Z"
        assert during["data"]["schedules"][2]["dates"] == ["2027-01-13T08:30:00-05:00"]
        current += timedelta(minutes=1)
        after = client.get("/calendar").json()["data"]["schedules"]
        assert after[2]["source"] == "BLS · curated"
        assert "2027-02-11T08:30:00-05:00" in after[2]["dates"]
        assert after[2]["note"] is None
        # A FRED-only date has no verified time, so remains all day.
        assert after[3]["dates"] == ["2027-01-13"]
        assert after[3]["source"] == "FRED"


def test_empty_fred_schedule_keeps_published_bls_dates_without_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    provider = Mock()
    provider.releases.return_value = ReleaseCalendar(source="FRED", asOf=NOW, dates=[])
    with TestClient(app, headers=API_KEY) as client:
        expected = client.get("/calendar").json()["data"]["schedules"][2:]
        service = Macro(tmp_path / "test.sqlite", provider, lambda: NOW)
        service.fred.spacing = 0
        app.state.macro = service
        response = client.get("/calendar").json()
        assert response["data"]["schedules"][2:] == expected
        assert not response["stale"]
