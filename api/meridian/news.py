import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .cache import Cache
from .models import FeedStatus, MarketResponse, NewsSnapshot, NewsTopic, RssFeed
from .providers import NewsProvider, SourceError
from .providers.limits import Limit
from .providers.news import deduplicate
from .sentiment import Sentiment


class News:
    def __init__(
        self,
        path: Path,
        providers: tuple[NewsProvider, ...],
        sentiment: Sentiment,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.providers = providers
        self.sentiment = sentiment
        self.now = now
        self.feeds = Cache(path, MarketResponse[RssFeed], now)
        self.limits = {p.name: Limit(p.name, 1, now) for p in providers}

    async def get(
        self, symbol: str | None, topic: NewsTopic, wait: bool
    ) -> MarketResponse[NewsSnapshot]:
        scope = f"ticker:{symbol}" if symbol else f"topic:{topic}"

        async def read(provider: NewsProvider) -> MarketResponse[RssFeed] | SourceError:
            limit = self.limits[provider.name]
            try:
                return await self.feeds.get(
                    f"news:{provider.name}:{scope}",
                    900,
                    lambda: limit.call(lambda: provider.fetch(symbol, topic)),
                    wait,
                )
            except SourceError as exc:
                return exc

        results = await asyncio.gather(*(read(p) for p in self.providers))
        feeds: list[FeedStatus] = []
        readings: list[MarketResponse[RssFeed]] = []
        errors: list[SourceError] = []
        for result in results:
            if isinstance(result, SourceError):
                errors.append(result)
                feeds.append(
                    FeedStatus(
                        status="error",
                        source=result.source,
                        asOf=self.now(),
                        reason=result.message,
                    )
                )
            else:
                readings.append(result)
                feeds.append(
                    FeedStatus(
                        source=result.source,
                        asOf=result.data.asOf,
                        status="stale" if result.stale else "ok",
                        reason=result.reason,
                        staleSince=result.expiresAt if result.stale else None,
                    )
                )
        reason = " ".join(f"{f.source}: {f.reason}" for f in feeds if f.reason)
        if not readings:
            # Either feed can restore coverage. Each provider enforces its own cooldown.
            raise SourceError(
                " + ".join(e.source for e in errors),
                reason,
                429 if any(e.status == 429 for e in errors) else errors[0].status,
                min(e.retry_after or 60 for e in errors),
            )

        # A stale snapshot keeps the window of the last successful feed check.
        end = max(r.data.asOf for r in readings)
        start = end - timedelta(days=7)
        articles = deduplicate(
            [
                item
                for r in readings
                for item in r.data.headlines
                if start <= item.publishedAt <= r.data.asOf
            ]
        )[:20]
        # Concurrent views share the same feed refresh, never mutable score state.
        articles = [h.model_copy() for h in articles]
        tone = await self.sentiment.annotate(articles)
        expires = min(r.expiresAt for r in readings)
        if errors or tone.status == "unavailable":
            expires = min(expires, self.now() + timedelta(minutes=1))
        if tone.status == "pending":
            expires = min(expires, self.now() + timedelta(seconds=3))
        return MarketResponse[NewsSnapshot](
            data=NewsSnapshot(
                symbol=symbol,
                topic=None if symbol else topic,
                windowStart=start,
                windowEnd=end,
                feeds=feeds,
                headlines=articles,
                tone=tone,
            ),
            source=" + ".join(r.source for r in readings),
            asOf=end,
            expiresAt=expires,
            stale=any(r.stale for r in readings),
            refreshing=any(r.refreshing for r in readings),
            reason=reason or None,
        )
