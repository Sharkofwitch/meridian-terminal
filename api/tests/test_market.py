import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from threading import Event

import pytest
from fastapi.testclient import TestClient

from meridian.main import app
from meridian.market import Market
from meridian.models import (
    Bar,
    Earnings,
    History,
    MarketResponse,
    Quote,
    Range,
    ScreenQuote,
    SearchResults,
    Security,
    Window,
)
from meridian.providers import SourceError
from meridian.providers.limits import Limit

KEY = {"X-Meridian-Key": "test-secret"}

NOW = datetime(2026, 5, 28, 20, tzinfo=UTC)


class FixtureSource:
    def __init__(self, name: str) -> None:
        self.name = name
        self.calls: list[tuple[str, str]] = []
        self.error: SourceError | None = None
        self.end = NOW
        self.block = Event()
        self.block.set()

    def quote(self, symbol: str) -> Quote:
        self.calls.append((symbol, "quote"))
        assert self.block.wait(2)
        if self.error:
            raise self.error
        return Quote(
            source=self.name,
            symbol=symbol,
            currency="USD",
            asOf=self.end,
            delay="Delayed",
            price=12,
            change=2,
            changePct=20,
        )

    def screen(self, symbol: str) -> ScreenQuote:
        raise AssertionError("Ordinary market lookups must not start a screen.")

    def earnings(self, symbol: str, now: datetime) -> Earnings:
        raise AssertionError("Ordinary market lookups must not fetch earnings.")

    def prices(self, symbol: str, window: Window) -> History:
        self.calls.append((symbol, window))
        assert self.block.wait(2)
        if self.error:
            raise self.error
        intraday = window == "intraday"
        sessions = (self.end - timedelta(days=i) for i in reversed(range(400)))
        bars = [
            Bar(
                symbol=symbol,
                t=t if intraday else t.date(),
                o=10,
                h=13,
                l=9,
                c=12 if t == self.end else 10,
                v=20,
            )
            for t in sessions
        ]
        return History(
            source=self.name,
            symbol=symbol,
            currency="USD",
            bars=bars,
            asOf=self.end if self.name == "Yahoo" else self.end.date(),
            interval="5m" if intraday else "1d",
            delay="Delayed" if self.name == "Yahoo" else "End of day",
            adjustment="Intraday" if intraday else "Split and dividend adjusted",
        )

    def search(self, query: str) -> SearchResults:
        items = [Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")]
        return SearchResults(
            source=self.name,
            asOf=NOW,
            results=items if query.lower() == "apple" else [],
        )


def test_routes_and_generated_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    yahoo, stooq = FixtureSource("Yahoo"), FixtureSource("Stooq")
    with TestClient(app) as client:
        app.state.market = Market(tmp_path / "test.sqlite", yahoo, stooq)
        paths = client.get("/openapi.json", headers=KEY).json()["paths"]
        for endpoint in [
            "/quote/{symbol}",
            "/bars/{symbol}",
            "/quotes",
            "/bars",
            "/search",
        ]:
            responses = paths[endpoint]["get"]["responses"]
            assert "200" in responses and "503" in responses
        result = client.get("/quote/aapl", headers=KEY)
        assert result.status_code == 200
        quote = result.json()
        assert quote["source"] == quote["data"]["source"] == "Yahoo"
        assert quote["asOf"] == quote["data"]["asOf"] == "2026-05-28T20:00:00Z"
        assert quote["stale"] is False
        assert quote["data"]["price"] == 12
        assert quote["data"]["change"] == 2 and quote["data"]["changePct"] == 20
        batch = client.get("/quotes?symbols=AAPL,MSFT,AAPL", headers=KEY).json()
        assert [r["data"]["symbol"] for r in batch["data"]] == ["AAPL", "MSFT"]
        assert yahoo.calls.count(("AAPL", "quote")) == 1
        # Bars batch the same way, in request order, deduped, capped.
        bars_batch = client.get(
            "/bars?symbols=MSFT,AAPL,MSFT&range=1m", headers=KEY
        ).json()
        assert [r["data"]["symbol"] for r in bars_batch["data"]] == ["MSFT", "AAPL"]
        assert all(len(r["data"]["bars"]) == 31 for r in bars_batch["data"])
        assert (
            client.get("/bars?symbols=A,B,C,D,E,F,G,H,I,J,K", headers=KEY).status_code
            == 422
        )
        assert client.get("/bars?symbols=,", headers=KEY).status_code == 422
        daily = client.get("/bars/SAP.DE?range=1m&interval=1d", headers=KEY).json()[
            "data"
        ]
        assert len(daily["bars"]) == 31 and len(daily["priorCloses"]) >= 200
        assert daily["bars"][0]["t"] == "2026-04-28"
        assert daily["bars"][-1]["symbol"] == "SAP.DE"
        for period, count in (("1d", 1), ("1w", 5)):
            history = client.get(f"/bars/%5EGSPC?range={period}", headers=KEY).json()[
                "data"
            ]
            assert history["interval"] == "5m" and len(history["bars"]) == count
        assert yahoo.calls.count(("^GSPC", "intraday")) == 1
        assert (
            client.get("/search?q=apple", headers=KEY).json()["data"]["results"][0][
                "symbol"
            ]
            == "AAPL"
        )
        assert (
            client.get("/search?q=xyzzy", headers=KEY).json()["data"]["results"] == []
        )
        for url in (
            "/quote/!bad",
            "/bars/AAPL?range=b",
            "/bars/MSFT?range=1d&interval=1d",
            "/search?q=%20",
            "/quotes?symbols=,",
        ):
            error = client.get(url, headers=KEY)
            assert error.status_code == 422
            assert error.json()["error"]["message"] and error.json()["asOf"]
            assert error.json()["source"] == "Meridian API"
        yahoo.error = SourceError("Yahoo", "No such symbol", 404)
        stooq.error = SourceError("Stooq", "No such symbol", 404)
        missing = client.get("/quote/ZZNOTREAL9876", headers=KEY)
        assert (
            missing.status_code == 404
            and missing.json()["error"]["code"] == "not_found"
        )


@pytest.mark.parametrize(("period", "ttl"), [(None, 60), ("1d", 300), ("1y", 43200)])
def test_coalescing_expiry_and_last_good(
    tmp_path: Path, period: Range | None, ttl: int
) -> None:
    async def exercise() -> None:
        now = NOW
        yahoo, stooq = FixtureSource("Yahoo"), FixtureSource("Stooq")
        path = tmp_path / "cache.sqlite"
        market = Market(path, yahoo, stooq, now=lambda: now)

        async def read(
            wait: bool = False,
        ) -> MarketResponse[History] | MarketResponse[Quote]:
            return (
                await market.bars("AAPL", period, wait)
                if period
                else await market.quote("AAPL", wait)
            )

        results = await asyncio.gather(*(read() for _ in range(8)))
        assert all(not result.stale for result in results)
        assert len(yahoo.calls) == 1
        now += timedelta(seconds=ttl - 1)
        market = Market(path, yahoo, stooq, now=lambda: now)
        await read()
        assert len(yahoo.calls) == 1
        now += timedelta(seconds=1)
        yahoo.block.clear()
        stale = await asyncio.wait_for(read(), 0.5)
        assert stale.stale and stale.refreshing and stale.expiresAt == now
        assert stale.asOf == NOW
        yahoo.error = SourceError("Yahoo", "Rate limited", 429, 60)
        stooq.end -= timedelta(days=1)
        yahoo.block.set()
        failed = await read(True)
        assert failed.stale and not failed.refreshing and failed.reason
        assert failed.asOf == NOW and failed.source == "Yahoo"
        assert len(yahoo.calls) == 2
        assert bool(stooq.calls) == (period != "1d")
        again = await read(True)
        assert again.reason and len(yahoo.calls) == 2
        now += timedelta(seconds=61)
        yahoo.error = None
        yahoo.end = now
        fresh = await read(True)
        assert not fresh.stale and fresh.asOf == now

    asyncio.run(exercise())


def test_fallback_is_shared_across_quotes_and_daily_history(tmp_path: Path) -> None:
    async def exercise() -> None:
        yahoo, stooq = FixtureSource("Yahoo"), FixtureSource("Stooq")
        yahoo.error = SourceError("Yahoo", "Rate limited", 429, 60)
        market = Market(tmp_path / "cache.sqlite", yahoo, stooq, now=lambda: NOW)
        quote, bars = await asyncio.gather(
            market.quote("AAPL"), market.bars("AAPL", "1y")
        )
        assert quote.data.delay == "End of day"
        assert quote.data.price == 12 and quote.data.changePct == 20
        assert quote.source == bars.source == "Stooq"
        assert quote.asOf == bars.asOf == date(2026, 5, 28)
        assert stooq.calls == [("AAPL", "max")]
        with pytest.raises(SourceError) as error:
            await market.bars("AAPL", "1d")
        assert error.value.status == 429

    asyncio.run(exercise())


def test_rate_limit_is_dated_and_batches_can_partially_succeed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    yahoo, stooq = FixtureSource("Yahoo"), FixtureSource("Stooq")
    with TestClient(app) as client:
        app.state.market = Market(
            tmp_path / "test.sqlite", yahoo, stooq, now=lambda: NOW
        )
        assert client.get("/quote/AAPL", headers=KEY).is_success
        yahoo.error = SourceError("Yahoo", "Rate limited.", 429, 60)
        stooq.error = SourceError("Stooq", "No mapping.", 404)
        limited = client.get("/quote/MSFT", headers=KEY)
        body = limited.json()
        assert limited.status_code == 429 and limited.headers["Retry-After"] == "60"
        assert body["error"]["retryAfter"] == 60 and body["source"] == "Yahoo"
        assert datetime.fromisoformat(body["asOf"]).tzinfo
        batch = client.get("/quotes?symbols=MSFT,AAPL", headers=KEY).json()
        assert batch["data"][0]["error"]["code"] == "too_many_requests"
        assert batch["data"][1]["data"]["symbol"] == "AAPL"
        assert len(yahoo.calls) == 2 and len(stooq.calls) == 1
        assert (
            client.get("/quotes?symbols=A,B,C,D,E,F,G,H,I,J,K", headers=KEY).status_code
            == 422
        )


def test_older_refresh_is_not_published_or_persisted(tmp_path: Path) -> None:
    async def exercise() -> None:
        now = NOW
        primary, fallback = FixtureSource("Yahoo"), FixtureSource("Stooq")
        path = tmp_path / "cache.sqlite"
        market = Market(path, primary, fallback, now=lambda: now)
        first = await market.quote("MSFT")
        now += timedelta(minutes=5)
        primary.end -= timedelta(hours=1)
        fallback.end -= timedelta(days=1)
        second = await market.quote("MSFT", True)
        assert second.stale and second.asOf == first.asOf
        restarted = Market(path, primary, fallback, now=lambda: now)
        third = await restarted.quote("MSFT", True)
        assert third.stale and third.asOf == first.asOf

    asyncio.run(exercise())


def test_source_retry_and_breaker_recovery() -> None:
    async def exercise() -> None:
        now = NOW
        limit = Limit("Fixture", 0, lambda: now)
        calls = 0

        def failing() -> int:
            nonlocal calls
            calls += 1
            raise OSError("private upstream URL")

        for _ in range(3):
            with pytest.raises(SourceError) as error:
                await limit.call(failing)
            assert "private" not in error.value.message
        assert calls == 6
        now += timedelta(seconds=59.5)
        with pytest.raises(SourceError) as open_circuit:
            await limit.call(failing)
        assert open_circuit.value.retry_after == 1 and calls == 6
        now += timedelta(seconds=0.5)
        assert await limit.call(lambda: 42) == 42

    asyncio.run(exercise())


def test_queued_requests_observe_rate_limit_before_taking_a_freed_slot() -> None:
    async def exercise() -> None:
        loop = asyncio.get_running_loop()
        limit = Limit("Fixture", 0, lambda: NOW)
        busy = asyncio.Event()
        release = Event()
        calls: list[int] = []

        def load(i: int) -> int:
            calls.append(i)
            if len(calls) == 2:
                loop.call_soon_threadsafe(busy.set)
            assert release.wait(2)
            raise SourceError("Fixture", "Rate limited.", 429, 60)

        async def request(i: int) -> None:
            with pytest.raises(SourceError) as failure:
                await limit.call(lambda: load(i))
            assert failure.value.status == 429 and failure.value.retry_after == 60

        batch = asyncio.gather(*(request(i) for i in range(5)))
        await asyncio.wait_for(busy.wait(), 1)
        release.set()
        await batch
        assert len(calls) == 2

    asyncio.run(exercise())
