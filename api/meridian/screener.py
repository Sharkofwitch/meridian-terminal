import asyncio
from collections.abc import Sequence
from datetime import timedelta

from .fundamentals import Fundamentals
from .market import Market
from .models import (
    ComparisonRow,
    ComparisonSnapshot,
    Failure,
    Filings,
    IndexedHistory,
    MarketResponse,
    ScreenerSnapshot,
    ScreenFacts,
    ScreenQuote,
    ScreenRow,
)
from .providers import SourceError, failure, read_or_failure
from .ratios import market_cap, ratios

UNIVERSE = ("AAPL", "AMD", "AMGN", "COST", "DIS", "HD", "KO", "MCD", "MSFT", "NVDA")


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
    elif quote and quote.currency != "USD":
        note = "Price ratios require a USD quote."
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


async def screen_rows(
    market: Market,
    fundamentals: Fundamentals,
    symbols: Sequence[str],
    wait: bool,
    *,
    usd_only: bool,
) -> list[ScreenRow]:
    # Staggered starts and late retries must not schedule separate browser refreshes.
    expiry = market.screen_batch_expiry(symbols)

    async def row(symbol: str) -> ScreenRow:
        prices, report = await asyncio.gather(
            read_or_failure(market.screen(symbol, expiry, wait)),
            read_or_failure(fundamentals.report(symbol, wait)),
        )
        if (
            usd_only
            and isinstance(prices, MarketResponse)
            and prices.data.currency != "USD"
        ):
            prices = failure(
                SourceError(prices.source, "The screener requires USD prices.", 502)
            )
        return ScreenRow(symbol=symbol, market=prices, facts=_annual(report, prices))

    return await asyncio.gather(*(row(symbol) for symbol in symbols))


def assemble[T: ScreenerSnapshot | ComparisonSnapshot](
    market: Market, data: T
) -> MarketResponse[T]:
    now = market.screens.now()
    inputs: list[
        MarketResponse[ScreenQuote]
        | MarketResponse[ScreenFacts]
        | MarketResponse[IndexedHistory]
        | Failure
    ] = []
    for row in data.rows:
        inputs.extend((row.market, row.facts))
        if isinstance(row, ComparisonRow):
            inputs.append(row.history)
    source = " + ".join(dict.fromkeys(part.source for part in inputs)) or "Meridian"
    readings = [part for part in inputs if isinstance(part, MarketResponse)]
    retries = [
        max(60, part.error.retryAfter or 0)
        for part in inputs
        if isinstance(part, Failure)
        and part.error.code not in {"not_found", "not_configured"}
    ]
    if inputs and not readings:
        if isinstance(data, ComparisonSnapshot) and all(
            isinstance(row.market, Failure)
            and row.market.error.code == "not_found"
            and isinstance(row.history, Failure)
            and row.history.error.code == "not_found"
            for row in data.rows
        ):
            raise SourceError(source, "Neither ticker has price coverage.", 404)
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
    return MarketResponse[T](
        data=data,
        source=f"{source} · assembled",
        asOf=now,
        expiresAt=min(due, default=now + timedelta(minutes=15)),
        stale=stale,
        refreshing=any(part.refreshing for part in readings),
    )


async def screener(
    market: Market,
    fundamentals: Fundamentals,
    wait: bool,
    symbols: Sequence[str] = UNIVERSE,
) -> MarketResponse[ScreenerSnapshot]:
    rows = await screen_rows(market, fundamentals, symbols, wait, usd_only=True)
    return assemble(market, ScreenerSnapshot(rows=rows))
