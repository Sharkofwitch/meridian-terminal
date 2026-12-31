import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from threading import Event
from unittest.mock import Mock

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.alert_store import AlertStore, Check
from meridian.alerts import Alerts
from meridian.filings import FilingReader
from meridian.main import app
from meridian.market import Market
from meridian.models import (
    AlertReading,
    CreateAlert,
    Earnings,
    EarningsDate,
    Filing,
    FilingList,
    ManageAlert,
    MarketResponse,
    Quote,
    ScreenQuote,
)
from meridian.providers import SourceError

PRICE = {"symbol": "ALFA", "kind": "price", "direction": "atLeast", "threshold": 100}
CREATE = {"action": "create", "rule": PRICE}
NOW = datetime(2026, 12, 30, 12, tzinfo=UTC)
STEP = timedelta(minutes=5)


def create(**rule: object) -> CreateAlert:
    return CreateAlert.model_validate(
        {"action": "create", "rule": {"symbol": "ALFA", **rule}}
    )


def quote(now: datetime | date, value: float, change: float | None = None) -> Quote:
    return Quote(
        symbol="ALFA",
        source="Test prices",
        currency="USD",
        price=value,
        delay="15 min delayed",
        asOf=now,
        change=change,
        changePct=change,
    )


class Fixture:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.now = NOW
        self.market = Mock(spec=Market)
        self.filings = Mock(spec=FilingReader)

    def service(self) -> Alerts:
        return Alerts(self.path, self.market, self.filings, lambda: self.now)

    def prices(
        self, value: float, change: float | None = None
    ) -> MarketResponse[Quote]:
        data = quote(self.now - timedelta(minutes=15), value, change)
        result = MarketResponse[Quote](
            data=data,
            asOf=data.asOf,
            source=data.source,
            expiresAt=self.now + timedelta(minutes=1),
            stale=False,
        )
        self.market.quote.return_value = result
        return result

    def dates(self, *events: EarningsDate) -> MarketResponse[Earnings]:
        data = Earnings(
            events=list(events),
            symbol="ALFA",
            previous=None,
            source="Test calendar",
            asOf=self.now,
        )
        result = MarketResponse[Earnings](
            data=data,
            asOf=data.asOf,
            source=data.source,
            expiresAt=self.now + timedelta(hours=6),
            stale=False,
        )
        self.market.earnings.return_value = result
        return result

    def index(self, *ids: int, filed: date | None = None) -> MarketResponse[FilingList]:
        items = [
            Filing(
                accession=f"0000000007-26-{key:06}",
                form="8-K",
                filed=filed or self.now.date(),
                reportDate=None,
                readable=True,
                url=f"https://www.sec.gov/Archives/edgar/data/7/000000000726{key:06}/sample.htm",
            )
            for key in ids
        ]
        result = MarketResponse[FilingList](
            data=FilingList(
                name="Example", symbol="ALFA", items=items, limit=25, omitted=0
            ),
            source="Test filings",
            asOf=self.now,
            expiresAt=self.now + timedelta(days=1),
            stale=False,
        )
        self.filings.listing.return_value = result
        return result


@pytest.fixture
def feed(tmp_path: Path) -> Fixture:
    return Fixture(tmp_path / "alerts.sqlite")


@pytest.mark.parametrize("setting", ["", "true", "PRIVATE"])
def test_alerts_are_private_and_independent_of_portfolio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, setting: str
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PORTFOLIO_WEB", "private")
    monkeypatch.setenv("ALERTS_WEB", setting)
    with TestClient(app) as client:
        assert client.get("/alerts").status_code == 401
        assert client.post("/alerts", json=CREATE).status_code == 401
        headers = {**API_KEY, "ALERTS_WEB": "private"}
        for response in (
            client.get("/alerts?ALERTS_WEB=private", headers=headers),
            client.post("/alerts", json=CREATE, headers=headers),
        ):
            assert response.status_code == 503
            assert response.json()["error"]["code"] == "not_configured"
            assert "no-store" in response.headers["cache-control"]
            assert "ALFA" not in response.text
        assert not (tmp_path / "alerts.sqlite").exists()


def test_invalid_alerts_are_rejected_without_echoing_private_input(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ALERTS_WEB", "private")
    with TestClient(app, headers=API_KEY) as client:
        assert set(client.get("/openapi.json").json()["paths"]["/alerts"]) == {
            "get",
            "post",
        }
        for rule in [
            {**PRICE, "threshold": v} for v in [0, -1, True, "100", None, 1e15]
        ] + [
            {**PRICE, "kind": "rsi", "threshold": 101},
            {**PRICE, "kind": "change", "threshold": -101},
            {**PRICE, "direction": "other"},
            {**PRICE, "symbol": "ALFA?"},
            {**PRICE, "kind": "filing"},
            {"symbol": "ALFA", "kind": "earnings", "days": 0},
            {"symbol": "ALFA", "kind": "earnings", "days": 31},
            {"symbol": "ALFA", "kind": "earnings", "days": 2.5},
        ]:
            response = client.post("/alerts", json={"action": "create", "rule": rule})
            assert response.status_code == 422
            assert "no-store" in response.headers["cache-control"]
            assert "ALFA" not in response.text
        for change in [
            {"action": "delete", "id": True},
            {"action": "resume", "id": 0},
            {"action": "other", "id": 1},
            {**CREATE, "id": 1},
        ]:
            assert client.post("/alerts", json=change).status_code == 422
        result = client.get("/alerts")
        assert "private" in result.headers["cache-control"]
        assert result.json()["data"] == {
            "rules": [],
            "history": [],
            "limit": 10,
            "historyLimit": 50,
            "intervalMinutes": 5,
        }


def test_direct_writes_require_bounded_json_without_ambiguous_actions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ALERTS_WEB", "private")
    with TestClient(app) as client:
        for response in (
            client.get("/alerts"),
            client.post("/alerts", json=CREATE),
        ):
            assert response.status_code == 401
            assert "no-store" in response.headers["cache-control"]
        client.headers.update(API_KEY)
        json_type = {"Content-Type": "application/json"}
        repeated = b'{"action":"pause","id":1,"action":"delete"}'
        for response, code in (
            (client.post("/alerts?symbol=ALFA", json=CREATE), 422),
            (client.post("/alerts", content=repeated, headers=json_type), 422),
            (
                client.post(
                    "/alerts",
                    content=b'{"action":"pause","id":1}',
                    headers={**json_type, "Content-Length": "1"},
                ),
                413,
            ),
            (client.post("/alerts", content=b"", headers=json_type), 422),
            (client.post("/alerts", content=b" " * 4097, headers=json_type), 413),
            (client.post("/alerts", data={"action": "pause", "id": 1}), 415),
        ):
            assert response.status_code == code
            assert "no-store" in response.headers["cache-control"]
            assert "ALFA" not in response.text
        assert not client.get("/alerts").json()["data"]["rules"]


def test_scheduler_checks_without_a_view_and_uses_the_existing_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ALERTS_WEB", "private")
    saved = Event()
    record = AlertStore.record

    def observed(store: AlertStore, check: Check, events: list[AlertReading]) -> None:
        record(store, check, events)
        saved.set()

    monkeypatch.setattr(AlertStore, "record", observed)
    with TestClient(app, headers=API_KEY) as client:
        provider = Mock(return_value=quote(datetime.now(UTC), 100))
        monkeypatch.setattr(app.state.market.primary, "quote", provider)
        existing = client.get("/quote/ALFA").json()
        written = client.post("/alerts", json=CREATE)
        assert (
            written.status_code == 200
            and "no-store" in written.headers["cache-control"]
        )
        (row,) = written.json()["data"]["rules"]
        assert row["state"] == "pending" and saved.wait(3)
        for _ in range(3):
            body = client.get("/alerts").json()
            assert (
                body["source"] == "Local alerts" and body["asOf"] and not body["stale"]
            )
            (hit,) = body["data"]["history"]
            assert hit["rule"] == PRICE
            assert hit["reading"]["asOf"] == existing["asOf"]
            assert hit["reading"]["source"] == existing["source"]
        provider.assert_called_once_with("ALFA")
        assert client.post("/alerts", json=CREATE).status_code == 409
        for action in ("pause", "delete"):
            result = client.post(
                "/alerts", json={"id": row["id"], "action": action}
            ).json()
        assert not result["data"]["rules"] and not result["data"]["history"]
        assert (
            client.post(
                "/alerts", json={"id": row["id"], "action": "resume"}
            ).status_code
            == 404
        )
    assert (tmp_path / "alerts.sqlite").stat().st_mode & 0o077 == 0


def test_missing_key_and_damaged_storage_fail_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ALERTS_WEB", "private")
    monkeypatch.delenv("API_SHARED_SECRET")
    path = tmp_path / "alerts.sqlite"
    with TestClient(app, headers=API_KEY) as client:
        assert client.get("/alerts").status_code == 503
        assert app.state.alerts is None and not path.exists()
    monkeypatch.setenv("API_SHARED_SECRET", API_KEY["X-Meridian-Key"])
    path.write_text("invalid private data")
    with TestClient(app, headers=API_KEY) as client:
        for response in (client.get("/alerts"), client.post("/alerts", json=CREATE)):
            assert response.status_code == 503 and "private data" not in response.text
        assert client.get("/health").status_code == 200
    assert path.read_text() == "invalid private data"


def test_price_crossing_and_daily_change_are_distinct_events(feed: Fixture) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(**PRICE))
        await service.snapshot(create(kind="change", direction="atMost", threshold=-3))
        feed.prices(99, -2)
        assert await service.check_due() == 300
        assert not (await service.snapshot()).data.history
        feed.now += STEP
        feed.prices(100, -3)
        await asyncio.gather(service.check_due(), feed.service().check_due())
        hits = (await service.snapshot()).data.history
        assert {hit.rule.kind for hit in hits} == {"price", "change"} and len(hits) == 2
        assert {hit.reading.unit for hit in hits} == {"USD", "%"}
        assert all(
            hit.triggeredAt == feed.now and hit.reading.delay == "15 min delayed"
            for hit in hits
        )
        assert all(hit.reading.asOf == feed.now - timedelta(minutes=15) for hit in hits)
        service = feed.service()
        feed.market.quote.reset_mock()
        feed.now += STEP - timedelta(seconds=1)
        assert await service.check_due() == 1
        feed.market.quote.assert_not_awaited()
        feed.now += timedelta(seconds=1)
        for price, change in [(101, -4), (99, 0), (101, -5)]:
            feed.prices(price, change)
            await service.check_due()
            feed.now += STEP
        history = (await service.snapshot()).data.history
        assert len(history) == 3 and history[0].rule.kind == "price"
        feed.now += timedelta(days=1)
        feed.prices(105, -4)
        await service.check_due()
        history = (await service.snapshot()).data.history
        assert len(history) == 4 and history[0].rule.kind == "change"

    asyncio.run(exercise())


def test_unusable_quotes_never_fire_or_reset_the_threshold(feed: Fixture) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(**PRICE))
        for fault in ("expired", "stale", "refreshing", "previous day", "future"):
            result = feed.prices(120)
            if fault == "expired":
                result.expiresAt = feed.now
            elif fault in ("stale", "refreshing"):
                setattr(result, fault, True)
            else:
                delta = timedelta(days=1 if fault == "future" else -1)
                result.asOf = result.data.asOf = feed.now + delta
            await service.check_due()
            data = (await service.snapshot()).data
            assert data.rules[0].state == "unavailable" and data.rules[0].issue
            assert not data.history and data.rules[0].reading is None
            feed.now += STEP
        feed.prices(100)
        await service.check_due()
        (hit,) = (await service.snapshot()).data.history
        for problem in ("currency", "stale", "rate"):
            feed.now += STEP
            invalid = feed.prices(20)
            if problem == "currency":
                invalid.data.currency = "EUR"
            elif problem == "stale":
                invalid.stale = True
            else:
                feed.market.quote.side_effect = SourceError(
                    "Sample", "Rate limited.", 429, 600
                )
            await service.check_due()
            data = (await service.snapshot()).data
            assert (
                data.rules[0].state == "unavailable"
                and data.rules[0].reading == hit.reading
            )
        feed.market.quote.side_effect = None
        feed.now += STEP
        feed.prices(110)
        await service.check_due()
        assert (await service.snapshot()).data.history == [hit]

    asyncio.run(exercise())


def test_rsi_and_missing_close_have_separate_coverage(feed: Fixture) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(kind="change", direction="atLeast", threshold=0))
        await service.snapshot(create(kind="rsi", direction="atMost", threshold=40))
        for rsi, change in [(None, None), (40, None), (41, 0), (30, 0)]:
            price = feed.prices(90, change)
            data = ScreenQuote(
                **price.data.model_dump(),
                rsi=rsi,
                lastSplit=None,
                splitsFrom=None,
                fromLow=None,
                fromHigh=None,
                dividendYield=None,
            )
            feed.market.screen.return_value = MarketResponse[ScreenQuote](
                data=data,
                source=data.source,
                asOf=data.asOf,
                stale=False,
                expiresAt=price.expiresAt,
            )
            await service.check_due()
            result = (await service.snapshot()).data
            if rsi is None:
                assert not result.history
                assert all(row.state == "unavailable" for row in result.rules)
            elif rsi == 40:
                assert result.rules[0].state == "unavailable"
                assert result.rules[1].state == "met"
            feed.now += STEP
        assert [hit.reading.value for hit in result.history] == [30, 0, 40]

    asyncio.run(exercise())


def test_daily_fallback_keeps_the_date_and_does_not_replace_a_newer_trade(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(**PRICE))
        daily = feed.prices(100)
        daily.asOf = daily.data.asOf = feed.now.date()
        daily.data.delay = "End of day"
        await service.check_due()
        (hit,) = (await service.snapshot()).data.history
        assert hit.reading.delay == "End of day" and hit.reading.asOf == feed.now.date()
        feed.now += STEP
        feed.prices(101)
        await service.check_due()
        feed.now += STEP
        older = feed.prices(90)
        older.asOf = older.data.asOf = feed.now.date()
        await service.check_due()
        row = (await service.snapshot()).data.rules[0]
        assert row.state == "unavailable" and row.reading and row.reading.value == 101
        feed.now += STEP
        feed.prices(102)
        await feed.service().check_due()
        assert (await service.snapshot()).data.history == [hit]

    asyncio.run(exercise())


def test_earnings_window_uses_berlin_dates_and_expires_precise_times(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(kind="earnings", days=1))
        feed.now = datetime(2026, 3, 28, 22, 56, tzinfo=UTC)
        future = EarningsDate(
            at=datetime(2026, 3, 29, 22, 30, tzinfo=UTC),
            zone="UTC",
            estimated=True,
            session=None,
        )
        feed.dates(future)
        await service.check_due()
        assert not (await service.snapshot()).data.history
        feed.now += STEP
        feed.dates(future).stale = True
        await service.check_due()
        assert not (await service.snapshot()).data.history
        feed.now += STEP
        feed.dates(future, future)
        await service.check_due()
        (hit,) = (await service.snapshot()).data.history
        assert hit.reading.value == "2026-03-30 · Estimated"
        feed.now += STEP
        feed.dates(future.model_copy(update={"estimated": False}))
        await service.check_due()
        assert (await service.snapshot()).data.history == [hit]
        feed.now += STEP
        past = EarningsDate(
            at=feed.now - STEP, zone="UTC", estimated=None, session=None
        )
        feed.dates(past)
        await service.check_due()
        assert (await service.snapshot()).data.rules[0].state == "unavailable"
        feed.now += STEP
        feed.dates(past.model_copy(update={"session": "AMC"}))
        await service.check_due()
        feed.now += STEP
        feed.dates(
            EarningsDate(at=date(2026, 3, 29), zone="UTC", estimated=None, session=None)
        )
        await service.check_due()
        data = (await service.snapshot()).data
        assert (
            len(data.history) == 2
            and data.history[0].reading.value == "2026-03-29 · Estimate status unknown"
        )

    asyncio.run(exercise())


def test_earnings_date_can_move_back_without_repeating_an_event(feed: Fixture) -> None:
    async def exercise() -> None:
        feed.now = datetime(2026, 12, 30, 0, tzinfo=UTC)
        service = feed.service()
        await service.snapshot(create(kind="earnings", days=7))
        dates = [feed.now.date() + timedelta(days=n) for n in (0, 7, 0, 8, 7)]
        for day in dates:
            feed.dates(EarningsDate(at=day, zone="UTC", estimated=True, session=None))
            await feed.service().check_due()
            feed.now += STEP
        data = (await service.snapshot()).data
        assert data.rules[0].state == "met"
        assert [hit.reading.value for hit in data.history] == [
            "2027-01-06 · Estimated",
            "2026-12-30 · Estimated",
        ]

    asyncio.run(exercise())


def test_filings_establish_a_baseline_and_report_new_accessions_once(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(kind="filing", form="8-K"))
        feed.index(3, 2, 1)
        await service.check_due()
        feed.filings.listing.assert_awaited_once_with("ALFA", "8-K", True)
        assert not (await service.snapshot()).data.history
        feed.now += STEP
        feed.index(5, 4, 3).stale = True
        await service.check_due()
        feed.now += STEP
        feed.index(5, 4, 3).data.omitted = 1
        await service.check_due()
        data = (await service.snapshot()).data
        assert data.rules[0].state == "unavailable" and not data.history
        for ids in ((5, 4, 3, 3), (4,), (5, 4, 3, 2, 1)):
            feed.now += STEP
            feed.index(*ids)
            await feed.service().check_due()
        history = (await service.snapshot()).data.history
        assert len(history) == 2
        assert str(history[0].reading.value).endswith("000005")
        assert str(history[1].reading.value).endswith("000004")
        assert history[0].reading.source == "Test filings"
        await service.snapshot(ManageAlert(id=1, action="pause"))
        feed.now += STEP
        feed.index(6, 5)
        await service.check_due()
        feed.filings.listing.reset_mock()
        await service.snapshot(ManageAlert(id=1, action="resume"))
        await service.check_due()
        feed.filings.listing.assert_awaited_once()
        assert (await service.snapshot()).data.history == history
        # A previous event temporarily absent from the resume baseline is old.
        feed.now += STEP
        feed.index(6, 5, 4)
        await service.check_due()
        assert (await service.snapshot()).data.history == history
        feed.now += STEP
        feed.index(7, 6, 5, 4)
        await service.check_due()
        newer = (await service.snapshot()).data.history
        assert newer[1:] == history and str(newer[0].reading.value).endswith("000007")

    asyncio.run(exercise())


def test_first_filing_after_an_empty_index_is_new(feed: Fixture) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(kind="filing"))
        feed.index()
        await service.check_due()
        initial = (await service.snapshot()).data
        assert not initial.history and initial.rules[0].issue
        feed.now += STEP
        feed.index(1)
        await service.check_due()
        assert len((await service.snapshot()).data.history) == 1

    asyncio.run(exercise())


@pytest.mark.parametrize("operation", ["pause", "delete"])
def test_an_inflight_check_cannot_survive_pause_or_delete(
    feed: Fixture, operation: str
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(**PRICE))
        started, finish = asyncio.Event(), asyncio.Event()
        price = feed.prices(101)

        async def late(symbol: str, wait: bool) -> MarketResponse[Quote]:
            started.set()
            await finish.wait()
            return price

        feed.market.quote.side_effect = late
        running = asyncio.create_task(service.check_due())
        await asyncio.wait_for(started.wait(), 2)
        if operation == "pause":
            await service.snapshot(ManageAlert(id=1, action="pause"))
            await service.snapshot(ManageAlert(id=1, action="resume"))
        else:
            await service.snapshot(ManageAlert(id=1, action="delete"))
            await service.snapshot(create(**PRICE))
        finish.set()
        await running
        data = (await service.snapshot()).data
        assert not data.history and data.rules[0].state == "pending"
        feed.market.quote.side_effect = None
        await service.check_due()
        history = (await service.snapshot()).data.history
        assert len(history) == 1
        key = data.rules[0].id
        await service.snapshot(ManageAlert(id=key, action="pause"))
        feed.now += STEP
        feed.market.quote.reset_mock()
        await service.check_due()
        feed.market.quote.assert_not_awaited()
        await service.snapshot(ManageAlert(id=key, action="resume"))
        feed.prices(105)
        await service.check_due()
        assert (await service.snapshot()).data.history == history

    asyncio.run(exercise())


def test_concurrent_rule_limit_and_bounded_history_independent_of_dedupe(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        results = await asyncio.gather(
            *(
                service.snapshot(create(**{**PRICE, "threshold": i}))
                for i in range(1, 13)
            ),
            return_exceptions=True,
        )
        assert [r.status for r in results if isinstance(r, SourceError)] == [409, 409]
        assert len((await service.snapshot()).data.rules) == 10
        for _ in range(6):
            for value in (0.5, 200):
                feed.prices(value)
                await service.check_due()
                feed.now += STEP
        data = (await service.snapshot()).data
        assert len(data.history) == data.historyLimit == 50
        assert [e.id for e in data.history] == list(range(60, 10, -1))
        feed.prices(210)
        await feed.service().check_due()
        assert (await service.snapshot()).data.history == data.history

    asyncio.run(exercise())


def test_opening_the_view_marks_overdue_reads_without_calling_the_provider(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(**PRICE))
        feed.now += timedelta(seconds=31)
        first = (await service.snapshot()).data
        assert first.rules[0].state == "unavailable" and not first.history
        feed.market.quote.assert_not_awaited()
        feed.prices(100)
        await service.check_due()
        good = (await service.snapshot()).data
        assert good.rules[0].state == "met"
        feed.now += STEP + timedelta(seconds=31)
        late = (await service.snapshot()).data
        assert late.rules[0].state == "unavailable"
        assert late.rules[0].reading == good.rules[0].reading
        assert late.history == good.history
        feed.market.quote.assert_awaited_once()

    asyncio.run(exercise())


def test_stale_retrieval_dates_and_new_rules_do_not_force_an_early_retry(
    feed: Fixture,
) -> None:
    async def exercise() -> None:
        service = feed.service()
        await service.snapshot(create(kind="filing"))
        await service.snapshot(create(kind="earnings", days=3))
        feed.index(1)
        event = EarningsDate(
            at=feed.now.date(), zone="UTC", estimated=True, session=None
        )
        first = feed.dates(event)
        first.asOf = first.data.asOf = feed.now - timedelta(hours=7)
        await service.check_due()
        feed.now += STEP
        feed.index(2).asOf = feed.now - timedelta(days=2)
        await service.snapshot(create(**PRICE))
        feed.market.quote.side_effect = SourceError("Sample", "Rate limited.", 429, 600)
        await service.check_due()
        missed = (await service.snapshot()).data
        assert all(r.state == "unavailable" for r in missed.rules)
        assert not missed.history
        await service.snapshot(create(kind="rsi", direction="atMost", threshold=20))
        feed.market.screen.side_effect = SourceError("Sample", "No history.", 404)
        await service.check_due()
        feed.market.quote.assert_awaited_once()
        assert all(
            r.state == "unavailable" for r in (await service.snapshot()).data.rules
        )

    asyncio.run(exercise())


def test_alerts_share_the_interactive_market_budget_and_refresh(feed: Fixture) -> None:
    async def exercise() -> None:
        primary, fallback = Mock(), Mock()
        primary.name, fallback.name = "Test prices", "Test daily"

        def now() -> datetime:
            return feed.now

        market = Market(feed.path.with_name("market.sqlite"), primary, fallback, now)
        service = Alerts(feed.path, market, feed.filings, now)
        primary.earnings.side_effect = SourceError(
            primary.name, "Rate limited.", 429, 600
        )
        with pytest.raises(SourceError):
            await market.earnings("BETA", True)
        primary.quote.return_value = quote(feed.now, 120, 10)
        fallback.prices.side_effect = SourceError(fallback.name, "No daily data.", 404)
        await service.snapshot(create(**PRICE))
        await service.snapshot(create(kind="change", threshold=5, direction="atLeast"))
        await service.check_due()
        primary.quote.assert_not_called()
        fallback.prices.assert_called_once()
        assert not (await service.snapshot()).data.history
        feed.now += 2 * STEP
        await asyncio.gather(market.quote("ALFA", True), service.check_due())
        primary.quote.assert_called_once_with("ALFA")
        assert len((await service.snapshot()).data.history) == 2

    asyncio.run(exercise())
