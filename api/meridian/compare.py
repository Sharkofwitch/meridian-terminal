import asyncio

from .fundamentals import Fundamentals
from .market import Market
from .models import (
    ComparisonRange,
    ComparisonRow,
    ComparisonSnapshot,
    Failure,
    History,
    IndexedClose,
    IndexedHistory,
    MarketResponse,
)
from .providers import read_or_failure
from .screener import UNIVERSE, assemble, screen_rows


async def compare(
    market: Market,
    fundamentals: Fundamentals,
    symbols: tuple[str, str],
    period: ComparisonRange,
    wait: bool,
) -> MarketResponse[ComparisonSnapshot]:
    rows, left, right = await asyncio.gather(
        screen_rows(market, fundamentals, symbols, wait, usd_only=False),
        read_or_failure(market.bars(symbols[0], period, wait)),
        read_or_failure(market.bars(symbols[1], period, wait)),
    )
    # A holiday, a missing session or a later listing must not shift one baseline.
    common = set()
    if isinstance(left, MarketResponse) and isinstance(right, MarketResponse):
        common = {b.t for b in left.data.bars} & {b.t for b in right.data.bars}

    def indexed(
        item: MarketResponse[History] | Failure,
    ) -> MarketResponse[IndexedHistory] | Failure:
        if isinstance(item, Failure):
            return item
        series = item.data
        bars = [b for b in series.bars if b.t in common] if len(common) >= 2 else []
        points = [
            IndexedClose(t=b.t, close=b.c, index=100 * (b.c / bars[0].c)) for b in bars
        ]
        return MarketResponse[IndexedHistory](
            data=IndexedHistory(
                currency=series.currency,
                delay=series.delay,
                adjustment=series.adjustment,
                omitted=series.omitted,
                points=points,
            ),
            **item.model_dump(exclude={"data"}),
        )

    pair = (
        ComparisonRow(**rows[0].model_dump(), history=indexed(left)),
        ComparisonRow(**rows[1].model_dump(), history=indexed(right)),
    )
    return assemble(
        market, ComparisonSnapshot(universe=list(UNIVERSE), range=period, rows=pair)
    )
