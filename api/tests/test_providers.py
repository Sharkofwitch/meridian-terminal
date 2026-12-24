from datetime import UTC, date, datetime, timedelta
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock
from urllib.error import HTTPError

import pytest
from pydantic import ValidationError

from meridian.models import Bar
from meridian.providers import SourceError
from meridian.providers.stooq import Stooq, parse_csv, stooq_symbol
from meridian.providers.yahoo import Yahoo

HEADER = "Date,Open,High,Low,Close,Volume\n"


def test_stooq_symbols_and_end_of_day_values() -> None:
    assert stooq_symbol("AAPL") == ("aapl.us", "USD")
    assert stooq_symbol("SAP.DE") == ("sap.de", "EUR")
    assert stooq_symbol("^GSPC") == ("^spx", "points")
    with pytest.raises(SourceError):
        stooq_symbol("EURUSD=X")
    data = parse_csv(
        "^GSPC",
        "points",
        HEADER + "2026-03-05,52.4,55,50.4,51,\n2026-03-04,55,59,50,53,102\n",
    )
    assert data.asOf == date(2026, 3, 5) and data.source == "Stooq"
    assert data.delay == "End of day" and data.interval == "1d"
    assert data.bars[0].v == 102 and data.bars[1].v is None
    assert [b.c for b in data.bars] == [53, 51]
    assert data.adjustment == "Adjustment unverified"


@pytest.mark.parametrize(
    ("text", "status"),
    [
        ("No data", 404),
        ("Exceeded the daily hits limit", 429),
        ("<html>JavaScript to verify your browser</html>", 503),
        ("Get your apikey from stooq.com", 503),
        (HEADER + "2026-03-04,0,1,1,1,100", 502),
        (HEADER + "2026-03-04,1,2,1,3,100", 502),
        (HEADER + "2026-03-04,1,2,1,NaN,100", 502),
        ("", 502),
    ],
)
def test_reject_stooq_failures(text: str, status: int) -> None:
    with pytest.raises(SourceError) as error:
        parse_csv("AAPL", "USD", text)
    assert error.value.status == status


@pytest.mark.parametrize("price", [float("inf"), float("nan"), -2, 0, 5])
def test_invalid_candle(price: float) -> None:
    with pytest.raises(ValidationError):
        Bar(symbol="AAPL", t=date.today(), o=2, h=4, l=1, c=price, v=0)


def test_adjustment_roundoff_at_daily_low() -> None:
    bar = Bar(
        symbol="AAPL",
        t=date.today(),
        o=0.12,
        h=0.12,
        l=0.11637900024652482,
        c=0.11637900024652481,
        v=1,
    )
    assert bar.l == bar.c


def test_yahoo_ignores_invalid_old_bars_and_preserves_intraday_bar_time(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    last = datetime(2026, 3, 5, 16, 25, tzinfo=UTC)

    def row(when: datetime, close: int) -> SimpleNamespace:
        index = Mock()
        index.to_pydatetime.return_value = when
        index.date.return_value = when.date()
        return SimpleNamespace(
            Index=index, Open=10, High=11, Low=8, Close=close, Volume=10
        )

    rows = [row(last - timedelta(days=1), 14), row(last, 9)]
    ticker = Mock()
    ticker.history_metadata = {
        "symbol": "SAP.DE",
        "currency": "EUR",
        "regularMarketTime": last + timedelta(minutes=10),
    }
    frame = MagicMock(index=[item.Index for item in rows], empty=False)
    frame.itertuples.return_value = rows
    frame.__len__.return_value = len(rows)
    ticker.history.return_value = frame
    monkeypatch.setattr("meridian.providers.yahoo.yf.Ticker", lambda symbol: ticker)
    provider = Yahoo(tmp_path)
    daily = provider.prices("SAP.DE", "2y")
    assert daily.omitted == 1 and len(daily.bars) == 1
    assert ticker.history.call_args.kwargs["auto_adjust"] is True
    assert daily.adjustment == "Split and dividend adjusted"
    assert daily.bars[0].t == last.date()
    intraday = provider.prices("SAP.DE", "intraday")
    assert intraday.asOf == intraday.bars[-1].t == last


def test_quote_validates_available_closes_independently_of_the_candle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ticker = Mock()
    last = datetime(2026, 12, 24, 18, 0, 2, tzinfo=UTC)
    ticker.history_metadata = {
        "symbol": "APLE",
        "currency": "USD",
        "regularMarketTime": last,
    }
    frame = ticker.history.return_value
    frame.empty = False
    frame.index = [last - timedelta(days=1), last]
    frame.itertuples.return_value = [
        SimpleNamespace(Close=18.64),
        SimpleNamespace(Open=18.70, High=18.675, Close=18.57),
    ]
    monkeypatch.setattr("meridian.providers.yahoo.yf.Ticker", lambda symbol: ticker)
    provider = Yahoo(tmp_path)
    quote = provider.quote("APLE")
    assert quote.asOf == last and quote.price == 18.57
    assert quote.change == pytest.approx(-0.07)
    assert ticker.history.call_args.kwargs["auto_adjust"] is False
    for bad in (0, -1, float("nan"), float("inf")):
        frame.itertuples.return_value = [
            SimpleNamespace(Close=18.64),
            SimpleNamespace(Close=bad),
        ]
        with pytest.raises(ValidationError):
            provider.quote("APLE")
    frame.itertuples.return_value = [SimpleNamespace(Close=18.57)]
    first = provider.quote("APLE")
    assert first.change is None and first.changePct is None


@pytest.mark.parametrize(("code", "status"), [(404, 502), (403, 503), (429, 429)])
def test_stooq_http_errors_do_not_expose_request_url(
    code: int,
    status: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def reject(url: str, timeout: int) -> None:
        raise HTTPError(url, code, "unavailable", Message(), None)

    monkeypatch.setattr("meridian.providers.stooq.urlopen", reject)
    with pytest.raises(SourceError) as error:
        Stooq().prices("AAPL", "max")
    assert error.value.status == status
    assert "https://" not in error.value.message


def test_yahoo_does_not_assign_a_quote_to_a_different_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ticker = Mock()
    ticker.history_metadata = {"symbol": "SAP"}
    ticker.history.return_value.empty = False
    monkeypatch.setattr("meridian.providers.yahoo.yf.Ticker", lambda symbol: ticker)
    with pytest.raises(SourceError) as error:
        Yahoo(tmp_path).quote("SAP.DE")
    assert error.value.status == 502
