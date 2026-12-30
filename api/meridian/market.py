import calendar
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from .cache import Cache, version
from .models import (
    Earnings,
    History,
    MarketResponse,
    Quote,
    Range,
    ScreenQuote,
    SearchResults,
    Window,
)
from .providers import Primary, QuoteProvider, SourceError
from .providers.limits import Limit


def _slice(history: History, period: Range) -> History:
    if period == "max":
        return history
    bars = history.bars
    if period in ("1d", "1w"):
        # Preserve the exchange-local date even for sessions crossing UTC midnight.
        sessions = list(dict.fromkeys(bar.t.isoformat()[:10] for bar in bars))
        count = 1 if period == "1d" else 5
        start = sessions[-count:][0]
    else:
        last = bars[-1].t
        months = {"1m": 1, "3m": 3, "6m": 6, "1y": 12, "5y": 60}[period]
        year, month = divmod(last.year * 12 + last.month - 1 - months, 12)
        day = min(last.day, calendar.monthrange(year, month + 1)[1])
        start = date(year, month + 1, day).isoformat()
    first = next(i for i, bar in enumerate(bars) if bar.t.isoformat()[:10] >= start)
    return history.model_copy(
        update={
            "bars": bars[first:],
            "priorCloses": [bar.c for bar in bars[max(0, first - 250) : first]],
        }
    )


class Market:
    def __init__(
        self,
        path: Path,
        primary: Primary,
        fallback: QuoteProvider,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.primary = primary
        self.fallback = fallback
        self.main_limit = Limit(primary.name, 0.35, now)
        self.backup_limit = Limit(fallback.name, 1, now)
        self.quotes = Cache(path, MarketResponse[Quote], now)
        self.screens = Cache(path, MarketResponse[ScreenQuote], now)
        self.earnings_dates = Cache(path, MarketResponse[Earnings], now)
        self.history = Cache(path, MarketResponse[History], now)
        self.searches = Cache(path, MarketResponse[SearchResults], now)

    async def _with_fallback[T: Quote | History](
        self,
        symbol: str,
        wait: bool,
        request: Awaitable[MarketResponse[T]],
        from_daily: Callable[[History], T],
    ) -> MarketResponse[T]:
        primary = None
        try:
            primary = await request
            if not primary.stale or primary.refreshing:
                return primary
        except SourceError as exc:
            problem = exc
        try:
            backup = await self.history.get(
                f"{self.fallback.name}:daily:{symbol}",
                43200,
                lambda: self.backup_limit.call(
                    lambda: self.fallback.prices(symbol, "max")
                ),
                wait,
            )
        except SourceError as exc:
            if primary:
                primary.reason = f"{primary.reason} {self.fallback.name}: {exc.message}"
                return primary
            if exc.status != 404 and problem.status != 404:
                problem = replace(
                    problem,
                    message=f"{problem.message} {self.fallback.name}: {exc.message}",
                )
            raise problem from exc
        if primary and version(primary.asOf) >= version(backup.asOf):
            return primary
        return MarketResponse[T](
            data=from_daily(backup.data), **backup.model_dump(exclude={"data"})
        )

    async def quote(self, symbol: str, wait: bool = False) -> MarketResponse[Quote]:
        request = self.quotes.get(
            f"{self.primary.name}:quote:{symbol}",
            60,
            lambda: self.main_limit.call(lambda: self.primary.quote(symbol)),
            wait,
        )
        return await self._with_fallback(
            symbol,
            wait,
            request,
            lambda daily: Quote.from_closes(daily, [bar.c for bar in daily.bars[-2:]]),
        )

    async def earnings(self, symbol: str, wait: bool) -> MarketResponse[Earnings]:
        return await self.earnings_dates.get(
            f"{self.primary.name}:earnings:{symbol}",
            6 * 3600,
            lambda: self.main_limit.call(
                lambda: self.primary.earnings(symbol, self.earnings_dates.now())
            ),
            wait,
        )

    def screen_batch_expiry(self, symbols: Sequence[str]) -> datetime:
        now = self.screens.now()
        expiries = [
            saved.expiresAt
            for symbol in symbols
            if (saved := self.screens.read(f"{self.primary.name}:screen:{symbol}"))
            and not saved.stale
            and saved.expiresAt > now
        ]
        return min(expiries, default=now + timedelta(minutes=15))

    async def screen(
        self, symbol: str, expiry: datetime, wait: bool
    ) -> MarketResponse[ScreenQuote]:
        # Stooq has neither cash distributions nor a verified adjustment basis.
        return await self.screens.get(
            f"{self.primary.name}:screen:{symbol}",
            expiry,
            lambda: self.main_limit.call(lambda: self.primary.screen(symbol)),
            wait,
        )

    async def bars(
        self, symbol: str, period: Range, wait: bool = False
    ) -> MarketResponse[History]:
        window: Window
        if period in ("1d", "1w"):
            window = "intraday"
        elif period == "max":
            window = "max"
        else:
            window = "10y" if period == "5y" else "2y"
        request = self.history.get(
            f"{self.primary.name}:{window}:{symbol}",
            300 if window == "intraday" else 43200,
            lambda: self.main_limit.call(lambda: self.primary.prices(symbol, window)),
            wait,
        )
        snapshot = (
            await request
            if window == "intraday"
            else await self._with_fallback(symbol, wait, request, lambda daily: daily)
        )
        return snapshot.model_copy(update={"data": _slice(snapshot.data, period)})

    async def search(
        self, query: str, wait: bool = False
    ) -> MarketResponse[SearchResults]:
        return await self.searches.get(
            f"{self.primary.name}:search:{query.casefold()}",
            3600,
            lambda: self.main_limit.call(lambda: self.primary.search(query)),
            wait,
        )
