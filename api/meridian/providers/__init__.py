from dataclasses import dataclass
from typing import Protocol

from ..models import History, Quote, SearchResults, Window


class QuoteProvider(Protocol):
    name: str

    def prices(self, symbol: str, window: Window) -> History: ...


class Primary(QuoteProvider, Protocol):
    def quote(self, symbol: str) -> Quote: ...
    def search(self, query: str) -> SearchResults: ...


@dataclass
class SourceError(Exception):
    source: str
    message: str
    status: int = 503
    retry_after: int | None = None
