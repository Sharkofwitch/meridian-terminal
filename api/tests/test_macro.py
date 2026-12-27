import asyncio
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from meridian.macro import SERIES, Macro
from meridian.main import app
from meridian.models import (
    MacroPoint,
    MarketResponse,
    Observations,
    ReleaseCalendar,
    TreasuryRates,
)
from meridian.providers import SourceError
from meridian.providers.macro import MacroSources

KEY = {"X-Meridian-Key": "test-secret"}
NOW = datetime(2026, 12, 26, 19, tzinfo=UTC)
FIXTURES = Path(__file__).parent / "fixtures" / "macro"


def test_macro_routes_require_auth_and_explain_missing_configuration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("FRED_API_KEY", raising=False)
    with TestClient(app) as client:
        for path in ("/macro/dashboard", "/macro/DGS2"):
            assert client.get(path).status_code == 401
            result = client.get(path, headers=KEY)
            assert result.status_code == 503
            body = result.json()
            assert body["error"]["code"] == "not_configured"
            assert "FRED_API_KEY" in body["error"]["message"]
            assert body["source"] == "FRED" and body["asOf"]
        assert client.get("/macro/OTHER", headers=KEY).status_code == 404
        assert client.get("/health").is_success
        paths = client.get("/openapi.json", headers=KEY).json()["paths"]
        for name in ("/macro/dashboard", "/macro/{series_id}"):
            assert {"200", "404", "429", "503"} <= paths[name]["get"][
                "responses"
            ].keys()


class FixtureSources:
    def __init__(self) -> None:
        self.calls: Counter[str | int] = Counter()
        self.missing: set[str | int] = set()
        self.end = date(2024, 12, 31)

    def observations(self, series_id: str, today: date) -> Observations:
        self.calls[series_id] += 1
        if series_id in self.missing:
            raise SourceError("FRED", "Series unavailable.", 502)
        if series_id == "ECBDFR":
            return MacroSources("fixture").observations(series_id, today)
        a, b = {"DGS2": (4.24, 4.25), "DGS10": (4.55, 4.58)}.get(series_id, (1, 2))
        end = self.end if series_id == "DGS10" else date(2024, 12, 31)
        return Observations(
            source="FRED",
            asOf=end,
            points=[
                MacroPoint(t=end - timedelta(days=3), v=None),
                MacroPoint(t=end - timedelta(days=1), v=a),
                MacroPoint(t=end, v=b),
            ],
        )

    def releases(self, release_id: int, now: datetime) -> ReleaseCalendar:
        self.calls[release_id] += 1
        if release_id in self.missing:
            raise SourceError("FRED", "No calendar.", 502)
        return ReleaseCalendar(
            source="FRED",
            asOf=now,
            dates=[now.date() - timedelta(days=1), date(2027, 1, 8), date(2027, 2, 5)],
        )

    def treasury(self, today: date) -> TreasuryRates:
        self.calls["curve"] += 1
        if "curve" in self.missing:
            raise SourceError("U.S. Treasury", "Curve unavailable.", 502)
        return MacroSources("fixture").treasury(today)


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> FixtureSources:
    def read(source: str, url: str) -> str:
        return (
            FIXTURES / ("ecb.csv" if source == "ECB" else "treasury.csv")
        ).read_text()

    monkeypatch.setattr("meridian.providers.macro._read", read)
    return FixtureSources()


def test_dashboard_contract_curve_and_release_provenance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sources: FixtureSources
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        service = Macro(tmp_path / "test.sqlite", sources, lambda: NOW)
        service.fred.spacing = 0
        app.state.macro = service
        response = client.get("/macro/dashboard", headers=KEY)
        assert response.status_code == 200
        result = response.json()
        assert result["source"] and result["asOf"] and not result["stale"]
        rows = {r["data"]["id"]: r for r in result["data"]["series"]}
        assert set(rows) == {
            "DFEDTARU",
            "ECBDFR",
            "DFF",
            "DGS2",
            "DGS10",
            "T10Y2Y",
            "CPIAUCNS",
            "UNRATE",
            "PAYEMS",
            "GDP",
            "VIXCLS",
            "DEXUSEU",
        }
        assert all(
            r["source"] and r["asOf"] == r["data"]["asOf"] for r in rows.values()
        )
        assert rows["DFEDTARU"]["data"]["nextRelease"] == "2027-01-27"
        assert rows["ECBDFR"]["data"]["nextRelease"] == "2027-02-04"
        assert rows["UNRATE"]["data"]["nextRelease"] == "2027-01-08"
        assert rows["GDP"]["data"]["frequency"] == "quarterly"
        assert rows["GDP"]["data"]["unit"] == "bn USD"
        curve = result["data"]["curve"]
        assert curve["source"] == "U.S. Treasury" and curve["asOf"] == "2024-12-31"
        assert [p["v"] for p in curve["data"]["points"]] == [
            4.37,
            4.16,
            4.25,
            4.38,
            4.58,
            4.78,
        ]
        spread = client.get("/macro/T10Y2Y", headers=KEY).json()
        assert spread == rows["T10Y2Y"]
        assert spread["data"]["unit"] == "pp"
        assert spread["data"]["value"] == pytest.approx(0.33)
        assert spread["data"]["change"] == pytest.approx(0.02)
        assert spread["data"]["previousAsOf"] == "2024-12-30"
        assert spread["data"]["points"][0]["v"] is None
        assert set(sources.calls) == (set(rows) - {"T10Y2Y"}) | {
            10,
            17,
            18,
            50,
            53,
            200,
            "curve",
        }
        assert set(sources.calls.values()) == {1}
        assert client.get("/macro/arbitrary", headers=KEY).status_code == 404


def test_failures_stay_local_and_fallback_uses_treasury(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: NOW)
        service.fred.spacing = 0
        sources.missing.update({"DGS2", "PAYEMS", 10})
        result = await service.dashboard(True)
        rows = {
            r.data.id: r.data
            for r in result.data.series
            if isinstance(r, MarketResponse)
        }
        failures = [r for r in result.data.series if not isinstance(r, MarketResponse)]
        assert [r.id for r in failures] == ["PAYEMS"]
        assert failures[0].error.message == "Series unavailable."
        assert rows["CPIAUCNS"].nextRelease is None and rows["CPIAUCNS"].releaseNote
        assert rows["DGS2"].source == "U.S. Treasury" and rows["DGS2"].note
        assert rows["T10Y2Y"].value == pytest.approx(0.33)
        assert rows["UNRATE"].nextRelease and rows["ECBDFR"].source == "ECB"
        assert sources.calls["curve"] == 1

    asyncio.run(exercise())


def test_fresh_treasury_can_confirm_but_never_roll_back_a_stale_yield(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        now = NOW
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: now)
        service.fred.spacing = service.treasury.spacing = 0
        sources.end = date(2025, 1, 2)
        await service.dashboard(True)
        now += timedelta(hours=6)
        sources.missing.update({"DGS2", "DGS10"})
        two, ten = await asyncio.gather(
            service.series("DGS2", True), service.series("DGS10", True)
        )
        assert not two.stale and two.source == "U.S. Treasury"
        assert two.asOf == date(2024, 12, 31) and two.data.note
        assert ten.stale and ten.source == "FRED" and ten.asOf == sources.end
        assert ten.reason == "Series unavailable."
        assert sources.calls["curve"] == 2

    asyncio.run(exercise())


def test_mismatched_days_never_produce_a_spread(
    tmp_path: Path, sources: FixtureSources
) -> None:
    sources.end = date(2024, 12, 30)
    service = Macro(tmp_path / "cache.sqlite", sources, lambda: NOW)
    service.fred.spacing = 0
    with pytest.raises(SourceError, match="same date"):
        asyncio.run(service.series("T10Y2Y", True))


def test_spread_uses_the_two_readings_displayed_during_refresh(
    tmp_path: Path, sources: FixtureSources, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: NOW)
        service.fred.spacing = 0
        read = service.data.read
        reads: Counter[str] = Counter()

        def refreshing(key: str) -> MarketResponse[Observations] | None:
            reads[key] += 1
            result = read(key)
            if result and key == "macro:DGS10" and reads[key] > 1:
                # Model a refresh completing between the row and spread reads.
                result.data.points[-1].v = 5
            return result

        await service.dashboard(True)
        monkeypatch.setattr(service.data, "read", refreshing)
        dashboard = await service.dashboard()
        rows = {
            r.data.id: r.data
            for r in dashboard.data.series
            if isinstance(r, MarketResponse)
        }
        assert rows["T10Y2Y"].value == pytest.approx(
            rows["DGS10"].value - rows["DGS2"].value
        )

    asyncio.run(exercise())


def test_series_calendar_coalesce_persist_expire_and_retain_last_good(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        now = NOW
        path = tmp_path / "cache.sqlite"
        service = Macro(path, sources, lambda: now)
        service.fred.spacing = 0
        results = await asyncio.gather(*(service.series("UNRATE") for _ in range(6)))
        assert sources.calls == {"UNRATE": 1, 50: 1}
        assert all(r.expiresAt == NOW + timedelta(hours=6) for r in results)
        service = Macro(path, sources, lambda: now)
        service.fred.spacing = 0
        now += timedelta(hours=6) - timedelta(seconds=1)
        assert not (await service.series("UNRATE")).stale
        assert sources.calls == {"UNRATE": 1, 50: 1}
        sources.missing.add("UNRATE")
        now += timedelta(seconds=1)
        stale = await service.series("UNRATE")
        assert stale.stale and stale.refreshing and stale.expiresAt == now
        failed = await service.series("UNRATE", True)
        assert failed.stale and not failed.refreshing and failed.reason
        assert failed.asOf == results[0].asOf and failed.data.nextRelease
        assert not (await service.series("PAYEMS", True)).stale
        assert sources.calls == {"UNRATE": 2, "PAYEMS": 1, 50: 2}

    asyncio.run(exercise())


def test_policy_calendar_skips_strategy_only_meeting_and_expires(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        now = datetime(2027, 10, 1, tzinfo=UTC)
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: now)
        service.fred.spacing = 0
        result = await service.series("DFEDTARU")
        assert result.data.nextRelease == date(2027, 11, 17)
        now = datetime(2029, 1, 1, tzinfo=UTC)
        expired = await service.series("DFEDTARU", True)
        assert expired.data.nextRelease is None and expired.data.releaseNote

    asyncio.run(exercise())


def test_release_day_follows_the_publisher_clock_even_with_cached_values(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        now = datetime(2027, 2, 3, 22, 59, tzinfo=UTC)
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: now)
        before = await service.series("ECBDFR")
        assert before.data.nextRelease == date(2027, 2, 4)
        assert before.expiresAt == now + timedelta(minutes=1)
        now += timedelta(minutes=1)
        today = await service.series("ECBDFR")
        assert today.data.nextRelease == date(2027, 3, 18)
        assert "today" in (today.data.releaseNote or "")
        assert sources.calls == {"ECBDFR": 1}

    asyncio.run(exercise())


def test_no_fast_retry_loop_when_every_source_is_down(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: NOW)
        service.fred.spacing = 0
        sources.missing.update([*SERIES, "curve"])
        snapshot = await service.dashboard(True)
        assert all(not isinstance(row, MarketResponse) for row in snapshot.data.series)
        assert not isinstance(snapshot.data.curve, MarketResponse)
        assert snapshot.expiresAt >= NOW + timedelta(minutes=1)
        calls = sources.calls.copy()
        await service.dashboard()
        assert sources.calls == calls

    asyncio.run(exercise())


def test_fred_limit_pauses_all_series_and_calendars_but_not_public_sources(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: Counter[str] = Counter()

    def limited(source: str, url: str) -> str:
        calls[source] += 1
        if source == "FRED":
            raise SourceError(source, "Rate limited.", 429, 120)
        return (
            FIXTURES / ("ecb.csv" if source == "ECB" else "treasury.csv")
        ).read_text()

    monkeypatch.setattr("meridian.providers.macro._read", limited)
    service = Macro(tmp_path / "cache.sqlite", MacroSources("fixture"), lambda: NOW)

    async def exercise() -> None:
        result = await service.dashboard(True)
        assert calls == {"FRED": 1, "ECB": 1, "U.S. Treasury": 1}
        readings = {
            r.data.id: r.data
            for r in result.data.series
            if isinstance(r, MarketResponse)
        }
        assert set(readings) == {"ECBDFR", "DGS2", "DGS10", "T10Y2Y"}
        assert readings["T10Y2Y"].value == 0.33
        failures = [r for r in result.data.series if not isinstance(r, MarketResponse)]
        assert all(r.error.retryAfter == 120 for r in failures)
        assert "fixture" not in result.model_dump_json()

    asyncio.run(exercise())


def test_schedule_starts_only_with_a_key_and_stops_with_the_api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from threading import Event

    started, stopped = Event(), Event()

    async def schedule(self: Macro) -> None:
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(Macro, "schedule", schedule)
    with TestClient(app):
        assert not started.is_set()
    monkeypatch.setenv("FRED_API_KEY", "fixture")
    with TestClient(app) as client:
        assert started.wait(1)
        assert client.get("/health").is_success
        assert not stopped.is_set()
    assert stopped.is_set()


def test_failed_refresh_does_not_end_the_schedule_or_log_source_details(
    tmp_path: Path,
    sources: FixtureSources,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    service = Macro(tmp_path / "cache.sqlite", sources, lambda: NOW)
    calls = 0

    async def refresh(wait: bool) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise ValueError("private upstream body")
        raise asyncio.CancelledError

    monkeypatch.setattr(service, "dashboard", refresh)
    monkeypatch.setattr("meridian.macro.TTL", 0)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(service.schedule())
    assert calls == 2
    assert "ValueError" in caplog.text and "private upstream body" not in caplog.text


def test_curve_and_calendar_retain_last_good_independently(
    tmp_path: Path, sources: FixtureSources
) -> None:
    async def exercise() -> None:
        now = NOW
        service = Macro(tmp_path / "cache.sqlite", sources, lambda: now)
        service.fred.spacing = service.ecb.spacing = service.treasury.spacing = 0
        await service.dashboard(True)
        now += timedelta(hours=6)
        sources.missing.update({"curve", 50})
        snapshot = await service.dashboard(True)
        assert snapshot.stale and not snapshot.refreshing
        curve = snapshot.data.curve
        assert isinstance(curve, MarketResponse)
        assert curve.stale and curve.asOf == date(2024, 12, 31)
        assert curve.reason == "Curve unavailable."
        rows = {
            r.data.id: r for r in snapshot.data.series if isinstance(r, MarketResponse)
        }
        assert not rows["UNRATE"].stale
        assert "stale" in (rows["UNRATE"].data.releaseNote or "")
        assert rows["UNRATE"].data.nextRelease == date(2027, 1, 8)
        # The fixture includes Dec 26; UTC has rolled over but Chicago has not.
        assert rows["GDP"].data.releaseNote == "Scheduled today (26 Dec, CST)."

    asyncio.run(exercise())
