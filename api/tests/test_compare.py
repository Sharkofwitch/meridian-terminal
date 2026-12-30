import csv
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from io import StringIO
from pathlib import Path
from unittest.mock import Mock

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient
from httpx2 import Response

from meridian.main import app
from meridian.models import (
    Bar,
    Filings,
    History,
    Instrument,
    Quote,
    ScreenQuote,
    Statement,
    TickerIndex,
)
from meridian.providers import SourceError

NOW = datetime(2026, 6, 30, 18, tzinfo=UTC)


def listing(symbol: str) -> Instrument:
    if symbol.startswith("VOID"):
        raise SourceError("Sample prices", "Unknown ticker.", 404)
    return Instrument(
        symbol=symbol,
        name="  =1+1" if symbol == "AMD" else 'A, "quoted" name',
        currency="EUR" if symbol == "EURO" else "USD",
        delay="Delayed · lag varies",
        source="Sample prices",
        asOf=NOW,
    )


def quote(symbol: str) -> Quote:
    return Quote.from_closes(listing(symbol), [125, 100])


def screen(symbol: str) -> ScreenQuote:
    return ScreenQuote(
        **quote(symbol).model_dump(),
        fromHigh=-20,
        fromLow=100,
        high52=125,
        low52=50,
        dividendYield=2,
        rsi=50,
        splitsFrom=date(2024, 7, 1),
        lastSplit=None,
    )


def prices(symbol: str, window: str) -> History:
    assert window == "2y"
    days = [(300, 10), (91, 40), (31, 80), (0, 100)]
    if symbol == "AMD":
        days = [(300, 50), (31, 160), (10, 170), (0, 120)]
    if symbol == "NEW":
        days = [(0, 90)]
    return History(
        **listing(symbol).model_dump(),
        interval="1d",
        adjustment="Split and dividend adjusted",
        bars=[
            Bar(
                symbol=symbol,
                t=NOW.date() - timedelta(days=age),
                o=c,
                h=c,
                l=c,
                c=c,
                v=None,
            )
            for age, c in days
        ],
    )


@pytest.fixture
def api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app, headers=API_KEY) as client:
        market, sec = app.state.market, app.state.fundamentals
        market.primary = Mock()
        market.primary.name = "Sample prices"
        market.primary.screen.side_effect = screen
        market.primary.prices.side_effect = prices
        market.primary.quote.side_effect = quote
        market.fallback = Mock()
        market.fallback.name = "Sample fallback"
        market.fallback.prices.side_effect = SourceError("Fallback", "No history.", 404)
        sec.provider = Mock()
        sec.provider.name = "Sample filings"
        sec.provider.tickers.return_value = TickerIndex(
            byTicker={"AAPL": 1, "AMD": 2, "EURO": 3},
            asOf=NOW,
            source=sec.provider.name,
        )
        fy = Statement(
            fy=2025,
            period="FY",
            start=date(2025, 1, 1),
            end=date(2025, 12, 31),
            filed=date(2026, 2, 1),
            accession="0000000001-26-000001",
            revenue=200,
            netIncome=20,
            eps=2,
            shares=5_000_000,
        )
        sec.provider.facts.return_value = Filings(
            cik="0000000001",
            annual=[fy],
            quarterly=[],
            splitPeriodEnds=[],
            asOf=fy.filed,
            source=sec.provider.name,
            name="Sample company",
        )
        market.main_limit.spacing = market.backup_limit.spacing = sec.limit.spacing = 0
        yield client


def rows(response: Response, view: str) -> list[dict[str, str]]:
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert "no-store" in response.headers["cache-control"]
    assert (
        response.headers["content-disposition"]
        == f'attachment; filename="meridian-{view}.csv"'
    )
    source, stamp, body = response.text.split("\r\n", 2)
    assert source.startswith("# source: ") and source.removeprefix("# source: ")
    assert stamp.startswith("# asOf: ")
    assert datetime.fromisoformat(stamp.removeprefix("# asOf: ")).tzinfo
    reader = csv.DictReader(StringIO(body))
    assert reader.fieldnames and {"symbol", "source", "asOf", "delay"} <= set(
        reader.fieldnames
    )
    records = list(reader)
    assert all(None not in row and None not in row.values() for row in records)
    return records


def test_only_common_dates_set_the_base_and_changes_share_existing_caches(
    api: TestClient,
) -> None:
    result = api.get("/compare?symbols=aapl,AMD&range=3m").json()
    assert result["source"] and result["asOf"] and not result["stale"]
    assert result["data"]["range"] == "3m"
    assert "AMD" in result["data"]["universe"]
    left, right = result["data"]["rows"]
    assert [left["symbol"], right["symbol"]] == ["AAPL", "AMD"]
    assert left["history"]["data"]["points"] == [
        {"t": "2026-05-30", "close": 80, "index": 100},
        {"t": "2026-06-30", "close": 100, "index": 125},
    ]
    assert [p["index"] for p in right["history"]["data"]["points"]] == [100, 75]
    assert left["history"]["data"]["adjustment"] == "Split and dividend adjusted"
    assert left["facts"]["data"]["pe"] == 50
    assert left["market"]["data"]["low52"] == 50
    one = api.get("/compare?symbols=AAPL,AMD&range=1m").json()
    assert (
        one["data"]["rows"][0]["history"]["data"]["points"]
        == left["history"]["data"]["points"]
    )
    year = api.get("/compare?symbols=AAPL,AMD&range=1y").json()
    assert year["data"]["rows"][0]["history"]["data"]["points"][-1]["index"] == 1000
    assert api.get("/bars/AMD?range=3m").is_success
    assert api.get("/export/compare.csv?symbols=AAPL,AMD&range=1y").is_success
    market = app.state.market.primary
    assert market.prices.call_count == market.screen.call_count == 2
    assert app.state.fundamentals.provider.facts.call_count == 2
    market.quote.assert_not_called()


def test_currency_boundary_and_sparse_or_missing_history(api: TestClient) -> None:
    data = api.get("/compare?symbols=EURO,NEW").json()["data"]
    euro, new = data["rows"]
    assert euro["market"]["data"]["currency"] == "EUR"
    facts = euro["facts"]["data"]
    assert facts["pe"] is facts["marketCap"] is None
    assert "USD" in facts["valuationNote"] and facts["netMargin"] == 10
    assert euro["history"]["data"]["points"] == new["history"]["data"]["points"] == []
    assert new["facts"]["error"]["code"] == "not_found"
    sparse = rows(api.get("/export/compare.csv?symbols=EURO,NEW"), "compare")
    assert [r["kind"] for r in sparse] == ["metrics", "metrics", "history", "history"]
    assert all(r["issue"] and not r["index100"] for r in sparse[2:])
    assert not sparse[0]["marketCap"] and "USD" in sparse[0]["valuationNote"]
    good, missing = api.get("/compare?symbols=AAPL,VOID").json()["data"]["rows"]
    assert good["market"]["data"]["price"] == 100
    assert good["history"]["data"]["points"] == []
    for key in ["market", "history", "facts"]:
        assert missing[key]["error"]["code"] == "not_found"
        assert missing[key]["source"] and missing[key]["asOf"]


@pytest.mark.parametrize("endpoint", ["/compare", "/export/compare.csv"])
def test_invalid_pairs_and_unknown_tickers(api: TestClient, endpoint: str) -> None:
    for query in ["", "AAPL", "AAPL,aapl", "A,B,C", "A,!B", "A,B&range=5y"]:
        bad = api.get(f"{endpoint}?symbols={query}")
        assert bad.status_code == 422 and bad.json()["source"]
    app.state.market.primary.screen.assert_not_called()
    missing = api.get(f"{endpoint}?symbols=VOID1,VOID2")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "not_found"
    assert missing.json()["source"] and missing.json()["asOf"]


def test_outage_and_partial_coverage_do_not_look_like_unknown_tickers(
    api: TestClient,
) -> None:
    primary = app.state.market.primary
    primary.screen.side_effect = primary.prices.side_effect = SourceError(
        primary.name, "Rate limited.", 429, 120
    )
    for path in ("/compare", "/export/compare.csv"):
        unavailable = api.get(f"{path}?symbols=ONE,TWO")
        assert unavailable.status_code == 503
        assert int(unavailable.headers["Retry-After"]) >= 119
        assert unavailable.json()["error"]["code"] == "service_unavailable"
        assert "content-disposition" not in unavailable.headers
    result = api.get("/compare?symbols=AAPL,AMD").json()
    for row in result["data"]["rows"]:
        assert row["history"]["error"]["code"] == "too_many_requests"
        assert row["market"]["error"]["retryAfter"]
        assert row["facts"]["data"]["netMargin"] == 10
        assert row["facts"]["data"]["pe"] is None


def test_daily_fallback_keeps_its_own_basis_and_time(api: TestClient) -> None:
    def history(symbol: str, window: str) -> History:
        if symbol == "AMD":
            raise SourceError("Sample prices", "No history.", 404)
        return prices(symbol, window)

    daily = prices("AMD", "2y").model_copy(
        update={
            "source": "Sample fallback",
            "asOf": NOW.date(),
            "delay": "End of day",
            "adjustment": "Adjustment unverified",
            "omitted": 1,
        }
    )
    app.state.market.primary.prices.side_effect = history
    app.state.market.fallback.prices.side_effect = lambda symbol, window: daily
    result = api.get("/compare?symbols=AAPL,AMD").json()
    assert "Sample fallback" in result["source"]
    series = result["data"]["rows"][1]["history"]
    assert series["asOf"] == "2026-06-30" and series["data"]["omitted"] == 1
    data = rows(api.get("/export/compare.csv?symbols=AAPL,AMD"), "compare")
    last = data[-1]
    assert last["kind"] == "close" and last["symbol"] == "AMD"
    assert last["source"] == "Sample fallback" and last["asOf"] == "2026-06-30"
    assert (
        last["delay"] == "End of day" and last["adjustment"] == "Adjustment unverified"
    )
    assert last["omitted"] == "1"


def test_compare_stale_history_keeps_its_date_and_retries(api: TestClient) -> None:
    path = "/compare?symbols=AAPL,AMD"
    original = api.get(path).json()
    market = app.state.market
    market.history.now = lambda: datetime.now(UTC) + timedelta(hours=13)
    market.primary.prices.side_effect = SourceError(
        "Sample prices", "Rate limited.", 429, 60
    )
    pending = api.get(path).json()
    assert pending["stale"] and pending["refreshing"]
    stale = api.get(path + "&wait=true").json()
    assert stale["stale"] and not stale["refreshing"]
    row = stale["data"]["rows"][0]
    assert row["history"]["asOf"] == original["data"]["rows"][0]["history"]["asOf"]
    assert row["history"]["reason"] and not row["market"]["stale"]
    assert row["history"]["data"]["points"][-1]["index"] == 125
    exported = rows(api.get("/export/compare.csv?symbols=AAPL,AMD"), "compare")
    assert any(r["staleSince"] and r["issue"] for r in exported if r["kind"] == "close")


def test_compare_csv_carries_metrics_and_exact_index_inputs(api: TestClient) -> None:
    data = rows(api.get("/export/compare.csv?symbols=AAPL,AMD&range=3m"), "compare")
    metrics = [r for r in data if r["kind"] == "metrics"]
    assert [r["symbol"] for r in metrics] == ["AAPL", "AMD"]
    assert metrics[0]["factsAsOf"] == "2026-02-01"
    assert metrics[0]["factsSource"] == "Sample filings"
    assert float(metrics[0]["pe"]) == 50
    daily = [r for r in data if r["kind"] == "close" and r["symbol"] == "AMD"]
    assert [r["date"] for r in daily] == ["2026-05-30", "2026-06-30"]
    assert [float(r["index100"]) for r in daily] == [100, 75]
    assert [float(r["close"]) for r in daily] == [160, 120]
    assert all(
        r["range"] == "3m" and r["source"] and r["asOf"] and r["delay"] for r in data
    )
    partial = rows(api.get("/export/compare.csv?symbols=AAPL,VOID"), "compare")
    assert any(r["symbol"] == "VOID" and r["issue"] and not r["price"] for r in partial)


def test_exports_preserve_order_numbers_quoting_and_missing_rows(
    api: TestClient,
) -> None:
    watch = rows(api.get("/export/watchlist.csv?symbols=AMD,AAPL,VOID"), "watchlist")
    assert [r["symbol"] for r in watch] == ["AMD", "AAPL", "VOID"]
    assert watch[0]["name"].startswith("'") and watch[1]["name"] == 'A, "quoted" name'
    assert float(watch[0]["changePct"]) == -20 and watch[0]["delay"]
    assert watch[2]["issue"] and not watch[2]["price"]
    screen = rows(api.get("/export/screener.csv?symbols=AMD,AAPL"), "screener")
    assert [r["symbol"] for r in screen] == ["AMD", "AAPL"]
    assert float(screen[0]["marketCap"]) == 500_000_000
    assert float(screen[0]["high52"]) == 125 and not screen[0]["revenueCagr"]
    assert api.get("/export/screener.csv?symbols=VOID").status_code == 422
    assert (
        api.get("/export/watchlist.csv?symbols=A,B,C,D,E,F,G,H,I,J,K").status_code
        == 422
    )


@pytest.mark.parametrize("view", ["watchlist", "screener"])
def test_empty_selection_csv_is_header_only(api: TestClient, view: str) -> None:
    assert rows(api.get(f"/export/{view}.csv?symbols="), view) == []
    app.state.market.primary.quote.assert_not_called()
    app.state.market.primary.screen.assert_not_called()
