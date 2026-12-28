import json
import ssl
from datetime import UTC, date, datetime
from email.message import Message
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

import pytest

from meridian.providers import SourceError
from meridian.providers.macro import MacroSources

FIXTURES = Path(__file__).parent / "fixtures" / "macro"
END = date(2024, 12, 31)


def test_official_fred_examples_and_parameters(monkeypatch: pytest.MonkeyPatch) -> None:
    def open_fixture(url: str, timeout: int, context: ssl.SSLContext) -> BytesIO:
        assert 0 < timeout <= 5
        assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
        parts = urlsplit(url)
        assert parts.hostname == "api.stlouisfed.org"
        params = parse_qs(parts.query)
        assert params["api_key"] == ["fixture"]
        assert params["file_type"] == ["json"] and params["sort_order"] == ["asc"]
        if parts.path == "/fred/series/observations":
            assert params["series_id"] == ["GNPCA"]
            assert params["observation_start"] == ["1928-02-28"]
            assert params["observation_end"] == ["1933-02-28"]
            return BytesIO((FIXTURES / "fred.json").read_bytes())
        assert parts.path == "/fred/release/dates"
        assert params["release_id"] == ["82"]
        assert params["include_release_dates_with_no_data"] == ["true"]
        assert params["realtime_start"] == ["1997-02-09"]
        return BytesIO((FIXTURES / "releases.json").read_bytes())

    monkeypatch.setattr("meridian.providers.macro.urlopen", open_fixture)
    provider = MacroSources("fixture")
    data = provider.observations("GNPCA", date(1933, 2, 28))
    assert data.asOf == date(1932, 1, 1) and data.source == "FRED"
    assert [p.v for p in data.points] == [1065.9, 975.5, 912.1, 794.1]
    now = datetime(1997, 2, 9, 20, tzinfo=UTC)
    calendar = provider.releases(82, now)
    assert calendar.source == "FRED" and calendar.asOf == now
    assert calendar.dates[:2] == [date(1997, 2, 10), date(1998, 2, 10)]


def test_cpi_requests_yoy_and_preserves_gaps(monkeypatch: pytest.MonkeyPatch) -> None:
    def open_fixture(url: str, timeout: int, context: ssl.SSLContext) -> BytesIO:
        params = parse_qs(urlsplit(url).query)
        assert params["units"] == ["pc1"]
        assert params["observation_start"] == ["2019-02-28"]
        return BytesIO(
            b'{"units":"pc1","observations":['
            b'{"date":"2023-12-01","value":"3.4"},'
            b'{"date":"2024-01-01","value":"."},'
            b'{"date":"2024-02-01","value":"3.2"}]}'
        )

    monkeypatch.setattr("meridian.providers.macro.urlopen", open_fixture)
    series = MacroSources("fixture").observations("CPIAUCNS", date(2024, 2, 29))
    assert [p.v for p in series.points] == [3.4, None, 3.2]


@pytest.mark.parametrize(
    ("series_id", "units", "first"),
    [("CPIAUCNS", "pc1", "2021-12-01"), ("GDP", "lin", "2021-10-01")],
)
def test_fred_periods_starting_before_window_are_trimmed(
    monkeypatch: pytest.MonkeyPatch, series_id: str, units: str, first: str
) -> None:
    def open_fixture(url: str, timeout: int, context: ssl.SSLContext) -> BytesIO:
        params = parse_qs(urlsplit(url).query)
        assert params["series_id"] == [series_id]
        assert params["units"] == [units]
        assert params["observation_start"] == ["2021-12-28"]
        assert params["observation_end"] == ["2026-12-28"]
        return BytesIO(
            json.dumps(
                {
                    "units": units,
                    "observations": [
                        {"date": first, "value": "1.0"},
                        {"date": "2022-01-01", "value": "2.0"},
                        {"date": "2022-02-01", "value": "3.0"},
                    ],
                }
            ).encode()
        )

    monkeypatch.setattr("meridian.providers.macro.urlopen", open_fixture)
    series = MacroSources("fixture").observations(series_id, date(2026, 12, 28))
    assert series.source == "FRED" and series.asOf == date(2022, 2, 1)
    assert [p.t for p in series.points] == [date(2022, 1, 1), date(2022, 2, 1)]
    assert [p.v for p in series.points] == [2.0, 3.0]


def test_official_ecb_and_treasury_samples(monkeypatch: pytest.MonkeyPatch) -> None:
    def open_fixture(url: str, timeout: int, context: ssl.SSLContext) -> BytesIO:
        assert "fixture" not in url
        if url.startswith("https://data-api.ecb.europa.eu/"):
            assert "FM/D.U2.EUR.4F.KR.DFR.LEV" in url
            assert "format=csvdata" in url and "detail=dataonly" in url
            # A five-year CSV can take over seven seconds to start returning.
            if timeout < 8:
                raise TimeoutError
            assert timeout < 12
            return BytesIO((FIXTURES / "ecb.csv").read_bytes())
        assert "home.treasury.gov" in url and "type=daily_treasury_yield_curve" in url
        assert 0 < timeout <= 5
        return BytesIO((FIXTURES / "treasury.csv").read_bytes())

    monkeypatch.setattr("meridian.providers.macro.urlopen", open_fixture)
    provider = MacroSources("fixture")
    deposit = provider.observations("ECBDFR", END)
    assert deposit.source == "ECB" and deposit.asOf == date(2024, 12, 19)
    assert [p.v for p in deposit.points] == [3.25, 3, 3]
    rates = provider.treasury(END)
    assert rates.asOf == END and rates.source == "U.S. Treasury"
    assert rates.rates[END] == {
        "3M": 4.37,
        "1Y": 4.16,
        "2Y": 4.25,
        "5Y": 4.38,
        "10Y": 4.58,
        "30Y": 4.78,
    }


@pytest.mark.parametrize(
    "values",
    [[], ["."], ["NaN"], ["inf"], ["1", "2"], [True], [None]],
)
def test_no_invalid_empty_or_duplicate_readings(
    monkeypatch: pytest.MonkeyPatch, values: list[object]
) -> None:
    body = {
        "units": "lin",
        "observations": [{"date": "2024-12-31", "value": v} for v in values],
    }
    monkeypatch.setattr(
        "meridian.providers.macro.urlopen",
        lambda url, timeout, context: BytesIO(json.dumps(body).encode()),
    )
    with pytest.raises((SourceError, ValueError, TypeError)):
        MacroSources("fixture").observations("DFF", END)


@pytest.mark.parametrize("status", [400, 403, 429, 500])
def test_http_errors_never_echo_keys_or_urls(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    def denied(url: str, timeout: int, context: ssl.SSLContext) -> None:
        headers = Message()
        headers["Retry-After"] = "120"
        raise HTTPError(url, status, "fixture", headers, None)

    monkeypatch.setattr("meridian.providers.macro.urlopen", denied)
    with pytest.raises(SourceError) as problem:
        MacroSources("fixture").observations("DFF", END)
    assert (
        "fixture" not in problem.value.message and "http" not in problem.value.message
    )
    if status == 429:
        assert problem.value.status == 429 and problem.value.retry_after == 120
