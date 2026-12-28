import asyncio
from collections.abc import Awaitable
from datetime import timedelta

from .fundamentals import Fundamentals
from .market import Market
from .models import (
    Failure,
    Filings,
    MarketResponse,
    ScreenerSnapshot,
    ScreenFacts,
    ScreenQuote,
    ScreenRow,
)
from .providers import SourceError, failure
from .ratios import market_cap, ratios

UNIVERSE = ("AAPL", "AMD", "AMGN", "COST", "DIS", "HD", "KO", "MCD", "MSFT", "NVDA")


async def _read[T](request: Awaitable[T]) -> T | Failure:
    try:
        return await request
    except SourceError as exc:
        return failure(exc)


def _annual(
    report: tuple[MarketResponse[Filings], bool] | Failure,
    market: MarketResponse[ScreenQuote] | Failure,
) -> MarketResponse[ScreenFacts] | Failure:
    if isinstance(report, Failure):
        return report
    saved, multiple = report
    filings = saved.data
    if not filings.annual:
        return failure(SourceError(saved.source, "No annual statement.", 404))
    fy = filings.annual[0]
    quote = market.data if isinstance(market, MarketResponse) else None
    splits = filings.splitPeriodEnds
    if quote and quote.lastSplit:
        splits = [*splits, quote.lastSplit]
    note = None
    if multiple:
        note = "Multiple listings share this CIK."
    elif any(split > fy.end for split in splits):
        note = "A split changed the price basis after year-end."
    elif quote and quote.asOf.isoformat()[:10] < fy.filed.isoformat():
        note = "Price predates the annual filing."
    elif quote and (quote.splitsFrom is None or quote.splitsFrom > fy.end):
        note = "Split history does not cover fiscal year-end."
    price = quote.price if quote and not note else None
    metrics = ratios(filings.annual, price, splits)
    return MarketResponse[ScreenFacts](
        data=ScreenFacts(
            fiscalEnd=fy.end,
            marketCap=market_cap(fy, price),
            pe=metrics["P/E"].value,
            netMargin=metrics["Net margin"].value,
            revenueCagr=metrics["Revenue CAGR"].value,
            netDebtEbitda=metrics["Net debt/EBITDA"].value,
            valuationNote=note,
        ),
        source=saved.source,
        asOf=fy.filed,
        expiresAt=saved.expiresAt,
        stale=saved.stale,
        refreshing=saved.refreshing,
        reason=saved.reason,
    )


async def screener(
    market: Market, fundamentals: Fundamentals, wait: bool
) -> MarketResponse[ScreenerSnapshot]:
    # Staggered starts and late retries must not schedule separate browser refreshes.
    expiry = market.screen_batch_expiry(UNIVERSE)

    async def row(symbol: str) -> ScreenRow:
        prices, report = await asyncio.gather(
            _read(market.screen(symbol, expiry, wait)),
            _read(fundamentals.report(symbol, wait)),
        )
        return ScreenRow(symbol=symbol, market=prices, facts=_annual(report, prices))

    rows = await asyncio.gather(*(row(symbol) for symbol in UNIVERSE))
    now = market.screens.now()
    inputs = [part for item in rows for part in (item.market, item.facts)]
    source = f"{market.primary.name} + {fundamentals.provider.name}"
    readings = [part for part in inputs if isinstance(part, MarketResponse)]
    retries = [
        max(60, part.error.retryAfter or 0)
        for part in inputs
        if isinstance(part, Failure)
        and part.error.code not in {"not_found", "not_configured"}
    ]
    if not readings:
        raise SourceError(
            source,
            "Prices and annual filings unavailable.",
            503,
            min(retries, default=60),
        )
    stale = any(part.stale for part in readings)
    if stale:
        retries.append(60)
    due = [part.expiresAt for part in readings if not part.stale]
    due.extend(now + timedelta(seconds=retry) for retry in retries)
    return MarketResponse[ScreenerSnapshot](
        data=ScreenerSnapshot(rows=rows),
        source=f"{source} · assembled",
        asOf=now,
        expiresAt=min(due),
        stale=stale,
        refreshing=any(part.refreshing for part in readings),
    )
