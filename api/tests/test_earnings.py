import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.main import app
from meridian.providers.yahoo import Yahoo

NOW = datetime(2026, 12, 28, 16, tzinfo=UTC)
FIELDS = [
    "ticker",
    "startdatetime",
    "startdatetimetype",
    "dateisestimate",
    "epsestimate",
    "epsactual",
    "epssurprisepct",
    "timeZoneShortName",
    "gmtOffsetMilliSeconds",
]


def page(*rows: list[object], fields: list[str] = FIELDS) -> Mock:
    doc = {
        "entityIdType": "SP_EARNINGS",
        "columns": [{"id": field} for field in fields],
        "rows": rows,
    }
    data = {"finance": {"result": [{"documents": [doc]}], "error": None}}
    payload = json.dumps({"status": 200, "body": json.dumps(data)})
    return Mock(
        status_code=200,
        text='<script type="application/json">{}</script>'
        f'<script type="application/json" data-sveltekit-fetched>{payload}</script>',
    )


def release(symbol: str = "ALFA") -> list[object]:
    return [
        symbol,
        "2027-01-07T13:30:00Z",
        "BMO",
        False,
        12.34,
        None,
        0,
        "EST",
        -18000000,
    ]


@pytest.fixture
def api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, Mock]]:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get = Mock(return_value=page(release()))
    monkeypatch.setattr("yfinance.data.YfData.get", get)
    with TestClient(app, headers=API_KEY) as client:
        market = app.state.market
        market.main_limit.spacing = 0
        market.main_limit.blocked_until = NOW
        market.main_limit.now = market.earnings_dates.now = lambda: NOW
        yield client, get


def test_sessions_offsets_and_latest_reported_surprise_only(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    get.return_value = page(
        ["ALFA", "2027-06-08T20:00:00Z", "AMC", True, 2, None, None, "EDT", -14400000],
        release(),
        ["ALFA", "2026-03-10T12:05:00Z", "TAS", False, 1, 2, 100, "EDT", -14400000],
        ["ALFA", "2026-06-02T00:15:00Z", "TAS", False, 0, 0, 0, "EDT", -14400000],
    )
    response = client.get("/earnings?symbols=alfa,ALFA")
    assert response.status_code == 200
    body = response.json()
    assert body["source"] and body["asOf"] and not body["stale"]
    (item,) = body["data"]
    assert item["source"] == Yahoo.name and item["asOf"] == "2026-12-28T16:00:00Z"
    assert item["expiresAt"] == "2026-12-28T22:00:00Z"
    assert item["data"] == {
        "symbol": "ALFA",
        "source": item["source"],
        "asOf": item["asOf"],
        "events": [
            {
                "at": "2027-01-07T08:30:00-05:00",
                "session": "BMO",
                "zone": "EST",
                "estimated": False,
            },
            {
                "at": "2027-06-08T16:00:00-04:00",
                "session": "AMC",
                "zone": "EDT",
                "estimated": True,
            },
        ],
        "previous": {"day": "2026-06-01", "surprisePct": 0},
    }
    get.assert_called_once()
    assert get.call_args.kwargs["timeout"] == 4
    assert "symbol=ALFA" in get.call_args.args[0]


def test_no_placeholder_hour_or_surprise_for_missing_data(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    get.return_value = page(
        ["ALFA", "2027-01-04T10:00:00Z", "TNS", None, None, None, 0, "JST", 32400000],
        ["ALFA", "2026-09-10T12:05:00Z", "TAS", False, 1, 2, None, "EDT", -14400000],
        ["ALFA", "2026-06-08T12:05:00Z", "TAS", False, 1, 2, 100, "EDT", -14400000],
    )
    data = client.get("/earnings?symbols=ALFA").json()["data"][0]["data"]
    assert data["events"] == [
        {"at": "2027-01-04", "session": None, "zone": "JST", "estimated": None}
    ]
    assert data["previous"] is None


def test_unreported_history_is_not_a_future_event_and_duplicates_appear_once(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    get.return_value = page(
        release(),
        ["ALFA", "2026-08-18T12:30:00Z", "BMO", False, 2, None, 0, "EDT", -14400000],
        ["ALFA", "2026-12-28T15:59:00Z", "TAS", False, 2, None, 0, "EST", -18000000],
        ["ALFA", "2026-12-28T13:30:00Z", "BMO", False, 2, None, 0, "EST", -18000000],
        release(),
    )
    data = client.get("/earnings?symbols=ALFA").json()["data"][0]["data"]
    assert [event["at"] for event in data["events"]] == [
        "2026-12-28T08:30:00-05:00",
        "2027-01-07T08:30:00-05:00",
    ]
    assert data["previous"] is None


def test_summary_document_and_missing_optional_columns_do_not_imply_a_time(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    fields = [
        "ticker",
        "startdatetime",
        "epsactual",
        "timeZoneShortName",
        "gmtOffsetMilliSeconds",
    ]
    result = page(
        ["ALFA", "2027-01-08T03:00:00Z", None, "EST", -18000000], fields=fields
    )
    summary = page(["2027-01-07", 42], fields=["startdatetime", "spearningscount"])
    result.text = summary.text + result.text
    get.return_value = result
    data = client.get("/earnings?symbols=ALFA").json()["data"][0]["data"]
    assert data["events"] == [
        {"at": "2027-01-07", "session": None, "zone": "EST", "estimated": None}
    ]


@pytest.mark.parametrize(
    "malformed",
    [
        page(fields=["startdatetime", "spearningscount"]),
        page(fields=[]),
        page(fields=["ticker"]),
        page(
            ["ALFA", "2026-09-10T12:05:00Z", "TAS", False, 1, 2, True, "EDT", -14400000]
        ),
        page(release(), [*release()[:3], True, *release()[4:]]),
    ],
)
def test_invalid_or_conflicting_data_never_counts_as_coverage(
    api: tuple[TestClient, Mock], malformed: Mock
) -> None:
    client, get = api
    get.return_value = malformed
    item = client.get("/earnings?symbols=ALFA").json()["data"][0]
    assert item["error"]["code"] == "bad_gateway"


def test_listing_and_schema_errors_are_separate_from_empty_coverage(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    cases = {
        "ALFA": page(release("OTHER")),
        "BAD": page(["BAD", "2026-01-01"]),
        "FUND": page(),
        "HTML": Mock(status_code=200, text="<html></html>"),
        "NAIVE": page(["NAIVE", "2027-01-07T13:30:00", *release()[2:]]),
        "GOOD": page(release("GOOD")[::-1], fields=FIELDS[::-1]),
    }
    get.side_effect = lambda url, timeout: next(
        reply for symbol, reply in cases.items() if f"symbol={symbol}&" in url
    )
    body = client.get("/earnings?symbols=" + ",".join(cases)).json()
    assert len(body["data"]) == len(cases)
    for symbol, item in zip(cases, body["data"], strict=True):
        assert item["source"] and item["asOf"]
        if symbol in ("FUND", "GOOD"):
            assert item["data"]["symbol"] == symbol
            assert len(item["data"]["events"]) == int(symbol == "GOOD")
        else:
            assert item["error"]["code"] == "bad_gateway"


def test_invalid_or_oversized_batches_do_not_contact_yahoo(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    for value in ("", "ALFA,,BETA", "AA/BB", "A,B,C,D,E,F,G,H,I,J,K"):
        assert client.get("/earnings", params={"symbols": value}).status_code == 422
    assert client.get("/earnings").status_code == 422
    get.assert_not_called()


def test_six_hour_cache_stale_refresh_and_shared_yahoo_cooldown(
    api: tuple[TestClient, Mock],
) -> None:
    client, get = api
    market = app.state.market
    url = "/earnings?symbols=ALFA"
    first = client.get(url).json()["data"][0]
    market.earnings_dates.now = lambda: NOW + timedelta(hours=5, minutes=59)
    assert client.get(url).json()["data"][0] == first
    get.assert_called_once()
    market.earnings_dates.now = market.main_limit.now = lambda: NOW + timedelta(hours=6)
    get.return_value = Mock(status_code=429)
    old = client.get(url).json()
    assert old["stale"] and old["data"][0]["refreshing"]
    old = client.get(url + "&wait=true").json()["data"][0]
    assert old["stale"] and not old["refreshing"]
    assert old["asOf"] == first["asOf"] and old["data"] == first["data"]
    assert "rate limit" in old["reason"].lower()
    assert client.get("/search?q=other").status_code == 429
    assert get.call_count == 2
    market.earnings_dates.now = market.main_limit.now = lambda: NOW + timedelta(hours=7)
    get.return_value = page()
    fresh = client.get(url + "&wait=true").json()["data"][0]
    assert not fresh["stale"] and not fresh["data"]["events"]
    assert get.call_count == 3
