from collections.abc import Awaitable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from http import HTTPStatus
from typing import Protocol

from ..models import (
    Earnings,
    Failure,
    Filing,
    FilingDocument,
    Filings,
    History,
    NewsTopic,
    Observations,
    Problem,
    Quote,
    ReleaseCalendar,
    RssFeed,
    ScreenQuote,
    SearchResults,
    Submissions,
    TickerIndex,
    TreasuryRates,
    Window,
)


class QuoteProvider(Protocol):
    name: str

    def prices(self, symbol: str, window: Window) -> History: ...


class Primary(QuoteProvider, Protocol):
    def quote(self, symbol: str) -> Quote: ...
    def screen(self, symbol: str) -> ScreenQuote: ...
    def earnings(self, symbol: str, now: datetime) -> Earnings: ...
    def search(self, query: str) -> SearchResults: ...


class FundamentalsProvider(Protocol):
    name: str

    def tickers(self) -> TickerIndex: ...
    def facts(self, cik: int) -> Filings: ...


class FilingsProvider(Protocol):
    name: str

    def submissions(self, cik: int) -> Submissions: ...
    def document(self, filing: Filing) -> FilingDocument: ...


class MacroProvider(Protocol):
    def observations(self, series_id: str, today: date) -> Observations: ...

    def releases(self, release_id: int, now: datetime) -> ReleaseCalendar: ...

    def treasury(self, today: date) -> TreasuryRates: ...


class NewsProvider(Protocol):
    name: str

    def fetch(self, symbol: str | None, topic: NewsTopic) -> RssFeed: ...


@dataclass
class SourceError(Exception):
    source: str
    message: str
    status: int = 503
    retry_after: int | None = None
    code: str | None = None


def failure(exc: SourceError) -> Failure:
    return Failure(
        error=Problem(
            code=exc.code or HTTPStatus(exc.status).name.lower(),
            message=exc.message,
            retryAfter=exc.retry_after,
        ),
        source=exc.source,
        asOf=datetime.now(UTC),
    )


async def read_or_failure[T](request: Awaitable[T]) -> T | Failure:
    try:
        return await request
    except SourceError as exc:
        return failure(exc)
