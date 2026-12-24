from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

import yfinance as yf
from pydantic import TypeAdapter, ValidationError
from yfinance.exceptions import YFPricesMissingError, YFRateLimitError, YFTzMissingError

from ..models import (
    Bar,
    History,
    Instrument,
    Price,
    Quote,
    SearchResults,
    Security,
    Window,
)
from . import SourceError

closes = TypeAdapter(list[Price])


class Yahoo:
    name = "Yahoo Finance via yfinance"

    def __init__(self, directory: Path) -> None:
        yf.set_tz_cache_location(str(directory / "yfinance"))
        yf.config.debug.hide_exceptions = False

    def _load(
        self, symbol: str, window: Window | Literal["quote"]
    ) -> tuple[Instrument, Any]:
        intraday = window == "intraday"
        adjusted = not intraday and window != "quote"
        period = {"quote": "5d", "intraday": "1mo"}.get(window, window)
        try:
            ticker = yf.Ticker(symbol)
            frame = ticker.history(
                period=period,
                interval="5m" if intraday else "1d",
                auto_adjust=adjusted,
                actions=False,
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
