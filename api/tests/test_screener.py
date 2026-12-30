from collections import Counter
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, Mock

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.main import app
from meridian.models import Filings, ScreenQuote, Statement, TickerIndex
from meridian.providers import SourceError
from meridian.providers.yahoo import Yahoo

NOW = datetime(2026, 6, 1, 18, tzinfo=UTC)
SYMBOLS = ["AAPL", "AMD", "AMGN", "COST", "DIS", "HD", "KO", "MCD", "MSFT", "NVDA"]


def test_daily_snapshot_uses_one_history_and_distinct_price_bases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ticker = Mock()
    ticker.history_metadata = {
        "symbol": "AMD",
        "instrumentType": "EQUITY",
        "currency": "USD",
        "regularMarketTime": NOW,
    }
    dates = [NOW - timedelta(days=i) for i in reversed(range(366))]
    frame = MagicMock(index=dates, empty=False)
    columns = {
        "Close": [80.0] * 365 + [100.0],
        "High": [200.0, 180.0] + [125.0] * 364,
        "Low": [10.0, 15.0] + [50.0] * 364,
        "Adj Close": [90.0] * 364 + [110.0, 100.0],
        "Dividends": [12.0, 1.0] + [0.0] * 363 + [0.5],
        "Stock Splits": [0.0] * 364 + [2.0, 0.0],
    }
    frame.__getitem__.side_effect = columns.__getitem__
    frame.get.side_effect = columns.get
    ticker.history.return_value = frame
    monkeypatch.setattr("meridian.providers.yahoo.yf.Ticker", lambda symbol: ticker)
    provider = Yahoo(tmp_path)
    result = provider.screen("AMD")
    ticker.history.assert_called_once_with(
        period="2y", interval="1d", auto_adjust=False, actions=True, timeout=4
    )
    assert result.asOf == NOW and result.delay == "Delayed · lag varies"
    assert result.price == 100 and result.changePct == 25
    assert (result.low52, result.high52) == (50, 125)
    assert result.fromHigh == pytest.approx(-20) and result.fromLow == 100
    assert result.rsi == pytest.approx(65)
    assert result.dividendYield == 1.5
    assert result.lastSplit == (NOW - timedelta(days=1)).date()

    columns["Adj Close"][8] = float("nan")
    columns["Dividends"][8] = float("nan")
    partial = provider.screen("AMD")
    assert partial.price == 100 and partial.rsi is partial.dividendYield is None
    assert partial.fromHigh == pytest.approx(-20)
    columns["Adj Close"][8] = 90
    columns["Dividends"] = [0.0] * 366
    assert provider.screen("AMD").dividendYield == 0
    for kind in ("CURRENCY", "CRYPTOCURRENCY", "FUTURE", "INDEX", None):
        ticker.history_metadata["instrumentType"] = kind
        assert provider.screen("AMD").dividendYield is None
    ticker.history_metadata["instrumentType"] = "EQUITY"
    del columns["Dividends"]
    assert provider.screen("AMD").dividendYield is None
    frame.index = [d - timedelta(days=9) for d in dates[:-1]] + [NOW]
    gap = provider.screen("AMD")
    assert gap.price == 100 and gap.changePct is gap.fromHigh is gap.rsi is None
    assert gap.splitsFrom == NOW.date()
    frame.index = dates[-14:]
    columns.update({k: v[-14:] for k, v in columns.items()})
    short = provider.screen("AMD")
    assert short.price == 100 and short.fromHigh is short.fromLow is short.rsi is None
    assert short.low52 is short.high52 is None
    del columns["Stock Splits"]
    assert provider.screen("AMD").splitsFrom is None
    ticker.history_metadata["currency"] = "EUR"
    assert provider.screen("AMD").currency == "EUR"


class Sources:
    now = NOW
    offline = False
    stagger = False

    def __init__(self) -> None:
        self.calls: Counter[str] = Counter()
        self.market_failures = {"KO"}

    def tickers(self) -> TickerIndex:
        self.calls["index"] += 1
        if self.offline:
            raise SourceError("SEC EDGAR", "Index offline.", 503, 60)
        tickers = {symbol: i for i, symbol in enumerate(SYMBOLS, 1)}
        tickers["OTHER"] = tickers["COST"]
        return TickerIndex(byTicker=tickers, asOf=self.now, source="SEC EDGAR")

    def facts(self, cik: int) -> Filings:
        self.calls[f"facts:{cik}"] += 1
        if self.offline:
            raise SourceError("SEC EDGAR", "Offline.", 503, 60)
        if cik == 5:
            raise SourceError("SEC EDGAR", "No annual data.", 404)
        annual = [
            Statement(
                fy=y,
                period="FY",
                start=date(y, 1, 1),
                end=date(y, 12, 31),
                filed=date(y + 1, 2, 1),
                accession="0000000001-26-000001",
                shares=1_000_000_000,
                eps=-1 if cik == 6 else 2,
                revenue=200 if y > 2020 else 100,
                netIncome=20,
                debt=25,
                cash=10,
                operatingIncome=25,
                depreciation=5,
            )
            for y in range(2025, 2019, -1)
        ]
        return Filings(
            cik=f"{cik:010d}",
            annual=annual,
            quarterly=[],
            name="Example",
            asOf=date(2026, 5, 1),
            source="SEC EDGAR",
            splitPeriodEnds=[date(2026, 1, 3)] if cik == 3 else [],
        )

    def screen(self, symbol: str) -> ScreenQuote:
        self.calls[symbol] += 1
        if self.stagger:
            self.now += timedelta(milliseconds=350)
        if self.offline or symbol in self.market_failures:
            raise SourceError("Yahoo Finance", "Market unavailable.", 502)
        return ScreenQuote(
            symbol=symbol,
            source="Yahoo Finance",
            asOf=date(2026, 1, 25) if symbol == "MSFT" else self.now,
            currency="USD",
            delay="Delayed · lag varies",
            price=50,
            change=0,
            changePct=0,
            fromHigh=-15,
            fromLow=20,
            dividendYield=0,
            rsi=50,
            lastSplit=date(2026, 1, 15) if symbol == "AMD" else None,
            splitsFrom=None if symbol == "MCD" else date(2025, 1, 1),
        )


@pytest.fixture
def api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, Sources]]:
    sources = Sources()
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app, headers=API_KEY) as client:
        market = app.state.market
        sec = app.state.fundamentals
        monkeypatch.setattr(market.primary, "screen", sources.screen)
        monkeypatch.setattr(sec.provider, "tickers", sources.tickers)
        monkeypatch.setattr(sec.provider, "facts", sources.facts)
        market.main_limit.spacing = sec.limit.spacing = 0
        market.main_limit.blocked_until = sec.limit.blocked_until = NOW
        for cache in [
            market.screens,
            sec.index,
            sec.filings,
            market.main_limit,
            sec.limit,
        ]:
            cache.now = lambda: sources.now
        yield client, sources


def test_fixed_universe_and_independent_coverage(
    api: tuple[TestClient, Sources],
) -> None:
    client, sources = api
    assert "/screener" in client.get("/openapi.json").json()["paths"]
    response = client.get("/screener?symbols=OTHER")
    assert response.status_code == 200
    body = response.json()
    assert body["source"] and body["asOf"] and not body["stale"]
    rows = body["data"]["rows"]
    assert [row["symbol"] for row in rows] == SYMBOLS
    assert rows[0]["market"]["asOf"] == "2026-06-01T18:00:00Z"
    assert rows[0]["facts"]["asOf"] == "2026-02-01"
    facts = rows[0]["facts"]["data"]
    assert facts["marketCap"] == 50_000_000_000 and facts["pe"] == 25
    assert facts["netMargin"] == 10 and facts["netDebtEbitda"] == 0.5
    assert facts["revenueCagr"] == pytest.approx(14.8698355)
    for row in rows[1:4]:
        data = row["facts"]["data"]
        assert data["marketCap"] is data["pe"] is None and data["valuationNote"]
        assert data["netMargin"] == 10
    assert rows[4]["facts"]["error"]["code"] == "not_found"
    assert rows[4]["market"]["data"]["dividendYield"] == 0
    assert rows[5]["facts"]["data"]["pe"] is None
    assert rows[5]["facts"]["data"]["marketCap"] == facts["marketCap"]
    assert rows[6]["market"]["error"]["message"] == "Market unavailable."
    assert rows[6]["facts"]["data"]["marketCap"] is None
    assert rows[6]["facts"]["data"]["netMargin"] == 10
    for row in rows[7:9]:
        data = row["facts"]["data"]
        assert data["marketCap"] is data["pe"] is None and data["valuationNote"]
        assert data["netMargin"] == 10
    assert client.get("/screener").is_success
    assert len(sources.calls) == 21 and set(sources.calls.values()) == {1}
    assert not app.state.market.quotes.read("Yahoo Finance via yfinance:quote:AAPL")


def test_screener_never_includes_non_usd_prices_in_usd_filters(
    api: tuple[TestClient, Sources], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, sources = api

    def euro(symbol: str) -> ScreenQuote:
        return sources.screen(symbol).model_copy(update={"currency": "EUR"})

    monkeypatch.setattr(app.state.market.primary, "screen", euro)
    row = client.get("/screener").json()["data"]["rows"][0]
    assert "USD" in row["market"]["error"]["message"]
    assert row["facts"]["data"]["marketCap"] is row["facts"]["data"]["pe"] is None


def test_expiry_revalidates_inputs_separately_and_keeps_stale_dates(
    api: tuple[TestClient, Sources],
) -> None:
    client, sources = api
    first = client.get("/screener").json()["data"]["rows"][0]
    sources.now += timedelta(minutes=15)
    fresh = client.get("/screener?wait=true").json()["data"]["rows"][0]
    assert fresh["market"]["asOf"] != first["market"]["asOf"]
    assert sources.calls["AAPL"] == 2 and sources.calls["facts:1"] == 1
    sources.offline = True
    sources.now += timedelta(days=1)
    pending = client.get("/screener").json()
    assert pending["refreshing"] and pending["stale"]
    failed = client.get("/screener?wait=true").json()
    assert failed["stale"] and not failed["refreshing"]
    for key in ("market", "facts"):
        part = failed["data"]["rows"][0][key]
        assert part["stale"] and part["reason"]
        assert part["asOf"] == fresh[key]["asOf"]
        assert part["expiresAt"] == fresh[key]["expiresAt"]
    sources.offline = False
    sources.now += timedelta(minutes=2)
    recovered = client.get("/screener?wait=true").json()
    assert not recovered["stale"]


def test_staggered_prices_expire_as_one_batch(api: tuple[TestClient, Sources]) -> None:
    client, sources = api
    sources.stagger = True
    rows = client.get("/screener").json()["data"]["rows"]
    dates = {row["market"]["asOf"] for row in rows}
    expiries = {row["market"]["expiresAt"] for row in rows if "data" in row["market"]}
    assert len(dates) > 1 and expiries == {"2026-06-01T18:15:00Z"}


def test_late_market_retry_joins_the_existing_batch_expiry(
    api: tuple[TestClient, Sources],
) -> None:
    client, sources = api
    first = client.get("/screener").json()
    assert first["data"]["rows"][6]["market"]["error"]["code"] == "bad_gateway"
    sources.market_failures = set()
    sources.now += timedelta(seconds=60)
    retried = client.get("/screener?wait=true").json()
    assert retried["stale"] is False
    assert all("data" in row["market"] for row in retried["data"]["rows"])
    assert {row["market"]["expiresAt"] for row in retried["data"]["rows"]} == {
        "2026-06-01T18:15:00Z"
    }


def test_definitive_filing_failures_wait_for_the_next_fresh_batch(
    api: tuple[TestClient, Sources],
) -> None:
    client, sources = api
    sources.market_failures = set()
    body = client.get("/screener").json()
    assert any(
        row["facts"].get("error", {}).get("code") == "not_found"
        for row in body["data"]["rows"]
    )
    assert body["expiresAt"] == "2026-06-01T18:15:00Z"
    assert (
        client.get("/screener?wait=true").json()["expiresAt"] == "2026-06-01T18:15:00Z"
    )


def test_absent_contact_leaves_delayed_prices_usable(
    api: tuple[TestClient, Sources],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from meridian.providers.edgar import Edgar

    client, sources = api
    sources.market_failures = set()
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    app.state.fundamentals.provider = Edgar()
    body = client.get("/screener").json()
    rows = body["data"]["rows"]
    assert all("SEC_USER_AGENT" in row["facts"]["error"]["message"] for row in rows)
    assert rows[0]["market"]["data"]["price"] == 50
    assert body["expiresAt"] == "2026-06-01T18:15:00Z"


def test_cold_outage_has_a_failure_envelope(api: tuple[TestClient, Sources]) -> None:
    client, sources = api
    sources.offline = True
    response = client.get("/screener")
    assert response.status_code == 503
    assert response.json()["error"]["message"] and response.json()["asOf"]
    assert response.headers["Retry-After"] == "60"
    assert client.get("/health").is_success


def test_shared_provider_cooldowns_survive_manual_retries(
    api: tuple[TestClient, Sources],
) -> None:
    client, sources = api
    market, sec = app.state.market, app.state.fundamentals
    for limit, seconds in [(market.main_limit, 120), (sec.limit, 300)]:
        limit.status = 429
        limit.blocked_until = NOW + timedelta(seconds=seconds)
    response = client.get("/screener")
    assert response.json()["error"]["retryAfter"] == 120
    sources.now += timedelta(seconds=30)
    assert client.get("/screener?wait=true").headers["Retry-After"] == "90"
    assert not sources.calls
    sources.now += timedelta(seconds=90)
    row = client.get("/screener").json()["data"]["rows"][0]
    assert row["market"]["data"]["price"] == 50
    assert row["facts"]["error"]["retryAfter"] == 180
    assert sources.calls["index"] == 0
