import csv
import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from io import StringIO
from pathlib import Path
from unittest.mock import Mock

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.main import app
from meridian.market import Market
from meridian.models import Instrument, Quote
from meridian.providers import SourceError

NOW = datetime(2026, 12, 29, 21, tzinfo=UTC)
FILE = Path("config/portfolio.json")


def quote(symbol: str) -> Quote:
    closes: dict[str, list[float]] = {
        "ALFA": [10, 12],
        "BETA": [50, 45],
        "CEDR": [20, 20],
        "PINE": [30],
    }
    if symbol not in closes:
        raise SourceError("Sample", "No coverage.", 404)
    return Quote.from_closes(
        Instrument(
            symbol=symbol,
            name=f"{symbol} fixture",
            currency="EUR" if symbol == "CEDR" else "USD",
            source="Sample",
            delay="Delayed · lag varies",
            asOf=NOW - timedelta(minutes=15),
        ),
        closes[symbol],
    )


@pytest.fixture
def api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, Mock]]:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    FILE.parent.mkdir()
    primary, fallback = Mock(), Mock()
    primary.name, fallback.name = "Sample", "Fallback"
    primary.quote.side_effect = quote
    fallback.prices.side_effect = SourceError("Fallback", "No coverage.", 404)
    with TestClient(app, headers=API_KEY) as client:
        service = Market(tmp_path / "market.sqlite", primary, fallback, lambda: NOW)
        service.main_limit.spacing = service.backup_limit.spacing = 0
        app.state.market = service
        yield client, primary


def test_missing_or_empty_file_has_no_holdings_or_lookups(
    api: tuple[TestClient, Mock],
) -> None:
    client, provider = api
    for contents in (None, "[]"):
        if contents:
            FILE.write_text(contents)
        response = client.get("/portfolio")
        assert response.status_code == 200
        assert "no-store" in response.headers["cache-control"]
        body = response.json()
        assert body["data"] == {"rows": [], "totals": []}
        assert body["source"] and body["asOf"] and not body["stale"]
    assert client.post("/portfolio").status_code == 405
    provider.quote.assert_not_called()


def test_csv_requires_private_web_opt_in_even_with_api_key(
    api: tuple[TestClient, Mock], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, provider = api
    path = "/export/portfolio.csv"
    FILE.write_text(
        '[{"symbol":"ALFA","quantity":2.5,"costBasis":8},{"symbol":"VOID","quantity":2}]'
    )
    for mode in ("", "true", "PRIVATE"):
        monkeypatch.setenv("PORTFOLIO_WEB", mode)
        denied = client.get(
            path + "?PORTFOLIO_WEB=private", headers={"PORTFOLIO_WEB": "private"}
        )
        assert (
            denied.status_code == 503
            and denied.json()["error"]["code"] == "not_configured"
        )
        assert (
            "ALFA" not in denied.text and "no-store" in denied.headers["cache-control"]
        )
    provider.quote.assert_not_called()
    monkeypatch.setenv("PORTFOLIO_WEB", "private")
    response = client.get(path)
    assert (
        "private" in response.headers["cache-control"]
        and "no-store" in response.headers["cache-control"]
    )
    assert response.headers["content-type"].startswith("text/csv")
    source, stamp, body = response.text.split("\r\n", 2)
    assert source.startswith("# source: Local portfolio") and stamp.startswith(
        "# asOf: "
    )
    alfa, missing = csv.DictReader(StringIO(body))
    assert alfa["symbol"] == "ALFA" and float(alfa["quantity"]) == 2.5
    assert alfa["source"] == "Sample" and alfa["asOf"] and alfa["delay"]
    assert float(alfa["value"]) == 30 and float(alfa["gainPct"]) == 50
    assert not missing["value"] and missing["issue"]
    FILE.write_text("[]")
    assert not list(csv.DictReader(StringIO(client.get(path).text.split("\r\n", 2)[2])))
    FILE.write_text("invalid")
    assert client.get(path).json()["error"]["code"] == "invalid_portfolio"


def test_positions_share_quotes_and_total_by_currency_before_rounding(
    api: tuple[TestClient, Mock],
) -> None:
    client, provider = api
    FILE.write_text(
        '[{"symbol":"ALFA","quantity":2.5,"costBasis":8},'
        '{"symbol":"BETA","quantity":1,"costBasis":50},'
        '{"symbol":"CEDR","quantity":3}]'
    )
    existing = client.get("/quote/ALFA").json()
    body = client.get("/portfolio").json()
    assert provider.quote.call_count == 3
    assert body["source"] and not body["refreshing"]
    assert datetime.fromisoformat(body["expiresAt"]) == NOW + timedelta(minutes=1)
    rows = body["data"]["rows"]
    assert [row["symbol"] for row in rows] == ["ALFA", "BETA", "CEDR"]
    alfa, beta, cedr = [row["valuation"] for row in rows]
    assert alfa == {
        "quote": existing,
        "value": 30,
        "dayChange": 5,
        "gain": 10,
        "gainPct": 50,
    }
    assert beta["gain"] == -5 and beta["gainPct"] == -10
    assert cedr["gain"] is cedr["gainPct"] is None
    usd, eur = body["data"]["totals"]
    assert usd["currency"] == "USD" and usd["value"] == 75
    assert usd["dayChange"] == usd["dayChangePct"] == 0
    assert eur["currency"] == "EUR" and eur["value"] == 60

    FILE.write_text('[{"symbol":"ALFA","quantity":2},{"symbol":"BETA","quantity":2}]')
    total = client.get("/portfolio").json()["data"]["totals"][0]
    assert total["value"] == 114 and total["dayChange"] == -6
    assert total["dayChangePct"] == pytest.approx(-5)
    assert provider.quote.call_count == 3
    with sqlite3.connect("market.sqlite") as db:
        saved = db.execute("SELECT key, body FROM cache").fetchall()
    assert len(saved) == 3
    assert all("quantity" not in v and "costBasis" not in v for _, v in saved)
    FILE.unlink()
    assert client.get("/portfolio").json()["data"]["rows"] == []


def test_missing_price_and_missing_previous_close_never_count_as_zero(
    api: tuple[TestClient, Mock],
) -> None:
    client, _ = api
    FILE.write_text(
        '[{"symbol":"ALFA","quantity":1},{"symbol":"VOID","quantity":2},'
        '{"symbol":"PINE","quantity":1,"costBasis":30}]'
    )
    data = client.get("/portfolio").json()["data"]
    _, missing, single = [row["valuation"] for row in data["rows"]]
    assert missing["error"]["code"] == "not_found"
    assert missing["source"] and missing["asOf"]
    assert single["dayChange"] is None and single["gain"] == single["gainPct"] == 0
    (total,) = data["totals"]
    assert total["value"] == 42
    assert total["dayChange"] is total["dayChangePct"] is None
    FILE.write_text('[{"symbol":"VOID","quantity":2}]')
    assert client.get("/portfolio").json()["data"]["totals"] == []


def test_expiry_keeps_original_quote_and_marks_affected_totals_until_recovery(
    api: tuple[TestClient, Mock],
) -> None:
    client, provider = api
    FILE.write_text('[{"symbol":"ALFA","quantity":1}]')
    before = client.get("/portfolio").json()
    market: Market = app.state.market
    market.quotes.now = lambda: NOW + timedelta(seconds=61)
    provider.quote.side_effect = SourceError("Sample", "Source offline.", 502)
    assert client.get("/portfolio").json()["refreshing"]
    failed = client.get("/portfolio?wait=true").json()
    assert failed["stale"] and not failed["refreshing"]
    assert failed["data"]["totals"][0]["stale"]
    old = failed["data"]["rows"][0]["valuation"]["quote"]
    assert old["asOf"] == old["data"]["asOf"] == "2026-12-29T20:45:00Z"
    assert old["asOf"] != before["asOf"]
    assert old["expiresAt"] == before["expiresAt"]
    assert old["stale"] and "Source offline." in old["reason"]
    market.quotes.now = lambda: NOW + timedelta(seconds=122)
    provider.quote.side_effect = quote
    assert not client.get("/portfolio?wait=true").json()["stale"]


@pytest.mark.parametrize(
    "contents",
    [
        "invalid JSON",
        "{}",
        '[{"symbol":"../private","quantity":1}]',
        '[{"symbol":"ALFA","quantity":1,"costBasis":0}]',
        '[{"symbol":"ALFA","quantity":1,"extra":2}]',
        '[{"symbol":"ALFA","quantity":1,"quantity":3}]',
        '[{"symbol":"ALFA","quantity":1},{"symbol":"ALFA","quantity":2}]',
        *[
            f'[{{"symbol":"ALFA","quantity":{n}}}]'
            for n in ("0", "-1", "true", '"1"', "1e400")
        ],
        json.dumps([{"symbol": f"T{i}", "quantity": 1} for i in range(11)]),
        " " * 65536 + "[]",
    ],
)
def test_reject_entire_invalid_file_without_disclosing_inputs(
    api: tuple[TestClient, Mock], contents: str
) -> None:
    client, provider = api
    FILE.write_text(contents)
    response = client.get("/portfolio")
    assert response.status_code == 503
    assert "no-store" in response.headers["cache-control"]
    body = response.json()
    assert body["source"] and body["asOf"]
    assert body["error"]["code"] == "invalid_portfolio"
    assert "ALFA" not in response.text and str(FILE.absolute()) not in response.text
    provider.quote.assert_not_called()


def test_unreadable_file_is_distinct_from_absence(api: tuple[TestClient, Mock]) -> None:
    client, provider = api
    FILE.mkdir()
    response = client.get("/portfolio")
    assert response.status_code == 503
    assert "no-store" in response.headers["cache-control"]
    assert response.json()["error"]["code"] == "unreadable_portfolio"
    assert str(FILE.absolute()) not in response.text
    provider.quote.assert_not_called()
