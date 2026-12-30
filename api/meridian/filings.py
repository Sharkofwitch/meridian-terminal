import asyncio
from pathlib import Path

from .cache import Cache
from .fundamentals import Fundamentals
from .models import (
    FILING_LIMIT,
    FilingDocument,
    FilingForm,
    FilingList,
    MarketResponse,
    Submissions,
)
from .providers import FilingsProvider, SourceError


class FilingReader:
    def __init__(
        self, path: Path, provider: FilingsProvider, fundamentals: Fundamentals
    ) -> None:
        self.provider = provider
        self.fundamentals = fundamentals
        self.limit = fundamentals.limit
        self.index = Cache(path, MarketResponse[Submissions], fundamentals.now)
        self.documents = Cache(path, MarketResponse[FilingDocument], fundamentals.now)

    async def _recent(self, symbol: str, wait: bool) -> MarketResponse[Submissions]:
        cik, tickers = await self.fundamentals.lookup(symbol, wait)
        result = await self.index.get(
            f"{self.provider.name}:submissions:{cik}",
            86400,
            lambda: self.limit.call(lambda: self.provider.submissions(cik)),
            wait,
        )
        return result.with_dependency(tickers)

    async def listing(
        self, symbol: str, form: FilingForm | None, wait: bool
    ) -> MarketResponse[FilingList]:
        recent = await self._recent(symbol, wait)
        rows = [f for f in recent.data.items if form is None or f.form == form]
        return MarketResponse[FilingList](
            **recent.model_dump(exclude={"data"}),
            data=FilingList(
                name=recent.data.name,
                symbol=symbol,
                items=rows[:FILING_LIMIT],
                limit=FILING_LIMIT,
                omitted=recent.data.omitted,
            ),
        )

    async def document(
        self, symbol: str, accession: str, wait: bool
    ) -> MarketResponse[FilingDocument]:
        source = self.provider.name
        # A cold, direct request can require three SEC calls inside the proxy's 20 s.
        try:
            async with asyncio.timeout(18):
                recent = await self._recent(symbol, wait)
                filing = next(
                    (f for f in recent.data.items if f.accession == accession), None
                )
                if not filing and recent.stale:
                    raise SourceError(source, "The EDGAR filing list is out of date.")
                if not filing or not filing.readable:
                    raise SourceError(
                        source, "No readable recent filing for this issuer.", 404
                    )
                result = await self.documents.get(
                    f"{source}:document:{filing.url}",
                    86400,
                    lambda: self.limit.call(lambda: self.provider.document(filing)),
                    wait,
                )
        except TimeoutError as exc:
            raise SourceError(source, "The filing request timed out.", 504) from exc
        return result.with_dependency(recent)
