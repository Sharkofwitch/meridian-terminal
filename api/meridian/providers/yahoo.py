from bisect import bisect_right
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from typing import Annotated, Any, Literal

import yfinance as yf
from pydantic import Field, FiniteFloat, TypeAdapter, ValidationError
from yfinance.exceptions import YFPricesMissingError, YFRateLimitError, YFTzMissingError

from ..models import (
    Bar,
    History,
    Instrument,
    Price,
    Quote,
    ScreenQuote,
    SearchResults,
    Security,
    Window,
)
from . import SourceError

closes = TypeAdapter(list[Price])
actions = TypeAdapter(list[Annotated[FiniteFloat, Field(ge=0)]])


def _rsi(values: list[float]) -> float | None:
    if len(values) < 15:
        return None
    gain = loss = 0.0
    for i, (previous, current) in enumerate(pairwise(values)):
        # Wilder's first 14 moves seed the averages, as in the chart.
        weight = 1 if i < 14 else 13 / 14
        gain = gain * weight + max(current - previous, 0) / 14
        loss = loss * weight + max(previous - current, 0) / 14
    return 100 * (gain / (gain + loss)) if gain + loss else 50


class Yahoo:
    name = "Yahoo Finance via yfinance"

    def __init__(self, directory: Path) -> None:
        yf.set_tz_cache_location(str(directory / "yfinance"))
        yf.config.debug.hide_exceptions = False

    def _load(
        self, symbol: str, window: Window | Literal["quote", "screen"]
    ) -> tuple[Instrument, Any]:
        intraday = window == "intraday"
        adjusted = not intraday and window not in ("quote", "screen")
        period = {"quote": "5d", "intraday": "1mo", "screen": "2y"}.get(window, window)
        try:
            ticker = yf.Ticker(symbol)
            frame = ticker.history(
                period=period,
                interval="5m" if intraday else "1d",
                auto_adjust=adjusted,
                actions=window == "screen",
                timeout=4,
            )
            if frame.empty:
                raise SourceError(self.name, f"No prices found for {symbol}.", 404)
            meta = ticker.history_metadata
        except YFRateLimitError as exc:
            raise SourceError(self.name, "Yahoo rate limit reached.", 429, 60) from exc
        except (YFPricesMissingError, YFTzMissingError) as exc:
            raise SourceError(self.name, f"No prices found for {symbol}.", 404) from exc

        if meta.get("symbol", "").upper() != symbol:
            raise SourceError(self.name, "Yahoo returned a different listing.", 502)
        # A daily bar's midnight index is a session date, not the last trade.
        latest = frame.index[-1]
        as_of = latest.to_pydatetime() if intraday else latest.date()
        traded = meta.get("regularMarketTime")
        if (
            not intraday
            and isinstance(traded, datetime)
            and traded.tzinfo is not None
            and traded.date() == latest.date()
        ):
            as_of = traded.astimezone(UTC)
        minutes = meta.get("exchangeDataDelayedBy")
        delay = (
            f"{minutes} min delayed"
            if isinstance(minutes, int) and minutes > 0
            else "Delayed · lag varies"
        )
        instrument = Instrument(
            name=meta.get("longName") or meta.get("shortName"),
            exchange=meta.get("fullExchangeName") or meta.get("exchangeName"),
            currency="points"
            if meta.get("instrumentType") == "INDEX"
            else meta["currency"],
            symbol=symbol,
            source=self.name,
            asOf=as_of,
            delay=delay,
        )
        return instrument, frame

    def quote(self, symbol: str) -> Quote:
        instrument, frame = self._load(symbol, "quote")
        # A bad open/high/low must not suppress two independently valid closes.
        prices = closes.validate_python([row.Close for row in frame.itertuples()][-2:])
        return Quote.from_closes(instrument, prices)

    def screen(self, symbol: str) -> ScreenQuote:
        instrument, frame = self._load(symbol, "screen")
        if instrument.currency != "USD":
            raise SourceError(self.name, "The screener requires USD prices.", 502)
        dates: list[date] = [t.date() for t in frame.index]
        # Never treat a move across a hole in the history as one day's change.
        start = 0
        for i, (a, b) in enumerate(pairwise(dates), 1):
            if a >= b:
                raise ValueError("Unordered daily prices")
            if (b - a).days > 7:
                start = i
        raw = closes.validate_python(list(frame["Close"])[start:][-2:])
        quote = Quote.from_closes(instrument, raw)

        def column(name: str, offset: int) -> list[float] | None:
            values = frame.get(name)
            if values is None:
                return None
            adapter = actions if name in ("Stock Splits", "Dividends") else closes
            try:
                return adapter.validate_python(list(values)[offset:])
            except ValidationError:
                # Optional columns fail independently of the quoted price.
                return None

        splits = column("Stock Splits", start)
        last_split = max(
            (d for d, s in zip(dates[start:], splits or []) if s and s != 1),
            default=None,
        )
        high = low = yield_pct = None
        cutoff = dates[-1] - timedelta(weeks=52)
        first = bisect_right(dates, cutoff)
        if first > start and len(dates) - first >= 240:
            highs, lows = column("High", first), column("Low", first)
            if (
                highs
                and lows
                and lows[-1] <= quote.price <= highs[-1]
                and all(h >= l for h, l in zip(highs, lows, strict=True))
            ):
                high, low = max(highs), min(lows)
            year = dates[-1] - timedelta(days=365)
            cash = column("Dividends", bisect_right(dates, year))
            if dates[start] <= year and cash:
                yield_pct = 100 * sum(cash) / quote.price
        return ScreenQuote(
            **quote.model_dump(),
            fromHigh=100 * (quote.price - high) / high if high else None,
            fromLow=100 * (quote.price - low) / low if low else None,
            dividendYield=yield_pct,
            rsi=_rsi(column("Adj Close", start) or []),
            splitsFrom=dates[start] if splits else None,
            lastSplit=last_split,
        )

    def prices(self, symbol: str, window: Window) -> History:
        instrument, frame = self._load(symbol, window)
        intraday = window == "intraday"
        bars = []
        for row in frame.itertuples():
            try:
                bar = Bar(
                    symbol=symbol,
                    t=row.Index.to_pydatetime() if intraday else row.Index.date(),
                    o=row.Open,
                    h=row.High,
                    l=row.Low,
                    c=row.Close,
                    v=row.Volume,
                )
            except ValidationError:
                if row.Index == frame.index[-1]:
                    raise
                continue
            bars.append(bar)
        return History(
            **instrument.model_dump(),
            interval="5m" if intraday else "1d",
            adjustment="Intraday" if intraday else "Split and dividend adjusted",
            bars=bars,
            omitted=len(frame) - len(bars),
        )

    def search(self, query: str) -> SearchResults:
        try:
            rows = yf.Search(
                query,
                max_results=6,
                news_count=0,
                lists_count=0,
                recommended=0,
                timeout=4,
                enable_fuzzy_query=True,
            ).quotes
        except YFRateLimitError as exc:
            raise SourceError(self.name, "Yahoo rate limit reached.", 429, 60) from exc
        results: dict[str, Security] = {}
        for item in rows:
            if item.get("quoteType") == "FUTURE" and "=" not in query:
                continue
            try:
                match = Security(
                    symbol=item["symbol"],
                    name=item.get("longname") or item.get("shortname"),
                    exchange=item.get("exchDisp") or item.get("exchange"),
                )
            except (KeyError, ValidationError):
                # Yahoo can also return instruments outside our symbol grammar.
                continue
            results.setdefault(match.symbol, match)
        return SearchResults(
            source=self.name, asOf=datetime.now(UTC), results=list(results.values())
        )
