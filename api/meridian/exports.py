import csv
from collections.abc import Iterable, Iterator, Sequence
from datetime import date
from io import StringIO

from fastapi.responses import Response

from .models import (
    ComparisonSnapshot,
    Envelope,
    Failure,
    MarketResponse,
    PortfolioSnapshot,
    PositionValue,
    Quote,
    ScreenerSnapshot,
    ScreenRow,
)

type Row = dict[str, object]
QUOTE = ("symbol", "name", "currency", "price", "change", "changePct", "delay")
ORIGIN = ("source", "asOf", "staleSince", "issue")
MARKET = ("low52", "high52", "dividendYield", "fromHigh", "fromLow", "rsi")
FACTS = (
    "fiscalEnd",
    "marketCap",
    "pe",
    "netMargin",
    "revenueCagr",
    "netDebtEbitda",
    "valuationNote",
)
METRICS = (
    *QUOTE,
    *MARKET,
    *FACTS,
    *ORIGIN,
    "factsSource",
    "factsAsOf",
    "factsStaleSince",
    "factsIssue",
)


class CSVResponse(Response):
    media_type = "text/csv"


def _cell(value: object) -> object:
    if isinstance(value, date):
        return value.isoformat()
    # CSV quoting alone does not stop spreadsheets evaluating provider text.
    if isinstance(value, str) and value.lstrip().startswith(
        ("=", "+", "-", "@", "＝", "＋", "－", "＠")
    ):
        return "'" + value
    return value


def _file[T](
    name: str, snapshot: Envelope[T], fields: Sequence[str], rows: Iterable[Row]
) -> CSVResponse:
    output = StringIO(newline="")
    output.write(
        f"# source: {snapshot.source}\r\n# asOf: {snapshot.asOf.isoformat()}\r\n"
    )
    writer = csv.DictWriter(output, fieldnames=fields)
    writer.writeheader()
    for row in rows:
        writer.writerow({key: _cell(value) for key, value in row.items()})
    return CSVResponse(
        output.getvalue(),
        headers={
            "Content-Disposition": f'attachment; filename="meridian-{name}.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


def _origin[T](item: MarketResponse[T] | Failure) -> Row:
    if isinstance(item, Failure):
        return {"source": item.source, "asOf": item.asOf, "issue": item.error.message}
    return {
        "source": item.source,
        "asOf": item.asOf,
        "staleSince": item.expiresAt if item.stale else None,
        "issue": item.reason,
    }


def _quote[T: Quote](symbol: str, item: MarketResponse[T] | Failure) -> Row:
    row: Row = {"symbol": symbol, **_origin(item)}
    if isinstance(item, MarketResponse):
        row.update(item.data.model_dump(include=set(QUOTE)))
    return row


def watchlist(
    symbols: list[str], snapshot: Envelope[list[MarketResponse[Quote] | Failure]]
) -> CSVResponse:
    rows = (
        _quote(symbol, item)
        for symbol, item in zip(symbols, snapshot.data, strict=True)
    )
    return _file("watchlist", snapshot, (*QUOTE, *ORIGIN), rows)


def _metrics(row: ScreenRow) -> Row:
    values = _quote(row.symbol, row.market)
    if isinstance(row.market, MarketResponse):
        values.update(row.market.data.model_dump(include=set(MARKET)))
    if isinstance(row.facts, MarketResponse):
        values.update(row.facts.data.model_dump(include=set(FACTS)))
    for key, value in _origin(row.facts).items():
        values["facts" + key[0].upper() + key[1:]] = value
    return values


def screener(snapshot: MarketResponse[ScreenerSnapshot]) -> CSVResponse:
    return _file("screener", snapshot, METRICS, map(_metrics, snapshot.data.rows))


def compare(snapshot: MarketResponse[ComparisonSnapshot]) -> CSVResponse:
    data = snapshot.data

    def records() -> Iterator[Row]:
        for row in data.rows:
            yield {"kind": "metrics", "range": data.range, **_metrics(row)}
        for row in data.rows:
            history = row.history
            basis: Row = {"symbol": row.symbol, "range": data.range, **_origin(history)}
            if isinstance(history, MarketResponse):
                series = history.data
                basis.update(
                    currency=series.currency,
                    delay=series.delay,
                    adjustment=series.adjustment,
                    omitted=series.omitted,
                )
                if series.points:
                    for point in series.points:
                        yield {
                            **basis,
                            "kind": "close",
                            "date": point.t,
                            "close": point.close,
                            "index100": point.index,
                        }
                    continue
                basis["issue"] = basis.get("issue") or "Fewer than two common dates."
            yield {**basis, "kind": "history"}

    fields = (
        "kind",
        "range",
        "date",
        "close",
        "index100",
        "adjustment",
        "omitted",
        *METRICS,
    )
    return _file("compare", snapshot, fields, records())


def portfolio(snapshot: MarketResponse[PortfolioSnapshot]) -> CSVResponse:
    def positions() -> Iterator[Row]:
        for row in snapshot.data.rows:
            item = row.valuation
            values = _quote(
                row.symbol, item.quote if isinstance(item, PositionValue) else item
            )
            values.update(quantity=row.quantity, costBasis=row.costBasis)
            if isinstance(item, PositionValue):
                values.update(item.model_dump(exclude={"quote"}))
            yield values

    fields = (
        *QUOTE,
        "quantity",
        "costBasis",
        "value",
        "dayChange",
        "gain",
        "gainPct",
        *ORIGIN,
    )
    return _file("portfolio", snapshot, fields, positions())
