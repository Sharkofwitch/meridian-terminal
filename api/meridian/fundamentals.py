import asyncio
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .cache import Cache
from .models import CompanyFacts, Filings, MarketResponse, Quote, TickerIndex
from .providers import FundamentalsProvider, SourceError
from .providers.limits import Limit
from .ratios import ratios


class Fundamentals:
    def __init__(
        self,
        path: Path,
        provider: FundamentalsProvider,
        quote: Callable[[str, bool], Awaitable[MarketResponse[Quote]]],
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.provider = provider
        self.quote = quote
        self.now = now
        self.limit = Limit(provider.name, 0.2, now)
        self.index = Cache(path, MarketResponse[TickerIndex], now)
        self.filings = Cache(path, MarketResponse[Filings], now)

    async def report(
        self, symbol: str, wait: bool
    ) -> tuple[MarketResponse[Filings], bool]:
        source = self.provider.name
        missing = SourceError(source, f"No EDGAR coverage for {symbol}.", 404)
        if not re.fullmatch(r"[A-Z0-9]+(?:-[A-Z0-9]+)?", symbol):
            raise missing
        index = await self.index.get(
            f"{source}:tickers",
            86400,
            lambda: self.limit.call(self.provider.tickers),
            wait,
        )
        tickers = index.data.byTicker
        cik = tickers.get(symbol)
        if not cik:
            if index.stale:
                raise SourceError(
                    source, "The EDGAR ticker list is out of date. Retry the lookup."
                )
            raise missing
        saved = await self.filings.get(
            f"{source}:facts:{cik}",
            86400,
            lambda: self.limit.call(lambda: self.provider.facts(cik)),
            wait,
        )
        combined = saved.model_copy(
            update={
                "expiresAt": min(index.expiresAt, saved.expiresAt),
                "stale": index.stale or saved.stale,
                "refreshing": index.refreshing or saved.refreshing,
                "reason": saved.reason or index.reason,
            }
        )
        return combined, sum(value == cik for value in tickers.values()) > 1

    async def get(
        self, symbol: str, wait: bool = False
    ) -> MarketResponse[CompanyFacts]:
        saved, multiple = await self.report(symbol, wait)
        filings = saved.data
        quote = None
        note = None
        expires = saved.expiresAt
        if filings.annual and multiple:
            note = "Multiple listings share this CIK. Price ratios are unavailable."
        elif filings.annual:
            try:
                # Two cold EDGAR requests can take 14 s of the 20 s proxy deadline.
                async with asyncio.timeout(4):
                    quote = await self.quote(symbol, False)
                    if quote.refreshing:
                        quote = await self.quote(symbol, True)
            except (SourceError, TimeoutError):
                if quote:
                    quote.reason = "Price refresh unavailable."
                    quote.refreshing = False
                else:
                    note = "Quote unavailable. Price ratios will retry automatically."
            if quote and quote.data.currency != "USD":
                note = "Price ratios require a USD quote."
            refresh = (
                quote.expiresAt
                if quote and not quote.stale
                else self.now() + timedelta(minutes=1)
            )
            expires = min(expires, refresh)

        data = CompanyFacts(
            **filings.model_dump(),
            symbol=symbol,
            quote=quote,
            valuationNote=note,
            ratios=ratios(
                filings.annual,
                quote.data.price if quote and not note else None,
                filings.splitPeriodEnds,
            ),
        )
        return MarketResponse[CompanyFacts](
            source=saved.source,
            asOf=filings.asOf,
            data=data,
            expiresAt=expires,
            stale=saved.stale,
            refreshing=saved.refreshing,
            reason=saved.reason,
        )
