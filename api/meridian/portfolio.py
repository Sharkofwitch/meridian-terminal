import asyncio
import json
from datetime import timedelta
from math import fsum
from pathlib import Path
from typing import Annotated

from pydantic import Field, TypeAdapter

from .market import Market
from .models import (
    MarketResponse,
    PortfolioRow,
    PortfolioSnapshot,
    PortfolioTotal,
    Position,
    PositionValue,
)
from .providers import SourceError, failure

SOURCE = "Local portfolio"
FILE = Path("config/portfolio.json")
MAX_BYTES = 64 * 1024
# One quote batch fits the shared provider queue and the web request deadline.
Positions = Annotated[list[Position], Field(max_length=10)]
positions: TypeAdapter[list[Position]] = TypeAdapter(Positions)


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Repeated field")
    return fields


def _read() -> list[Position]:
    try:
        with FILE.open("rb") as stream:
            raw = stream.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("Oversized file")
        items = positions.validate_python(
            json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
        )
        if len({item.symbol for item in items}) != len(items):
            raise ValueError("Repeated ticker")
        return items
    except FileNotFoundError:
        return []
    except OSError:
        raise SourceError(
            SOURCE,
            "Cannot read portfolio.json. Check the API file permissions.",
            code="unreadable_portfolio",
        ) from None
    except (ValueError, RecursionError, OverflowError):
        # Validation errors include the input, which must stay out of responses.
        raise SourceError(
            SOURCE,
            "Invalid portfolio.json. Check the example, unique tickers, positive "
            "quantities and optional unit costs. Limit: 10 positions, 64 KiB.",
            code="invalid_portfolio",
        ) from None


def _total(currency: str, values: list[PositionValue]) -> PortfolioTotal:
    value = fsum(v.value for v in values)
    changes = [v.dayChange for v in values if v.dayChange is not None]
    change = fsum(changes) if len(changes) == len(values) else None
    return PortfolioTotal(
        currency=currency,
        value=value,
        dayChange=change,
        dayChangePct=100 * change / (value - change)
        if change is not None and value > change
        else None,
        stale=any(v.quote.stale for v in values),
    )


async def portfolio(market: Market, wait: bool) -> MarketResponse[PortfolioSnapshot]:
    async def row(position: Position) -> PortfolioRow:
        try:
            reading = await market.quote(position.symbol, wait)
        except SourceError as exc:
            return PortfolioRow(**position.model_dump(), valuation=failure(exc))
        quote = reading.data
        units, cost = position.quantity, position.costBasis
        valuation = PositionValue(
            quote=reading,
            value=units * quote.price,
            dayChange=units * quote.change if quote.change is not None else None,
            gain=units * (quote.price - cost) if cost else None,
            gainPct=100 * (quote.price - cost) / cost if cost else None,
        )
        return PortfolioRow(**position.model_dump(), valuation=valuation)

    items = await asyncio.to_thread(_read)
    rows = await asyncio.gather(*(row(item) for item in items))
    groups: dict[str, list[PositionValue]] = {}
    refreshing = False
    for item in rows:
        value = item.valuation
        if isinstance(value, PositionValue):
            groups.setdefault(value.quote.data.currency, []).append(value)
            refreshing |= value.quote.refreshing
    totals = [_total(currency, values) for currency, values in groups.items()]
    now = market.quotes.now()
    return MarketResponse[PortfolioSnapshot](
        data=PortfolioSnapshot(rows=rows, totals=totals),
        source=f"{SOURCE} · assembled",
        asOf=now,
        expiresAt=now + timedelta(minutes=1),
        stale=any(total.stale for total in totals),
        refreshing=refreshing,
    )
