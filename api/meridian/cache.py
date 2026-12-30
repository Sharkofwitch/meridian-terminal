import asyncio
import sqlite3
from collections.abc import Awaitable, Callable
from contextlib import closing
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from math import ceil
from pathlib import Path

from pydantic import ValidationError

from .models import (
    Earnings,
    FilingDocument,
    Filings,
    History,
    MarketResponse,
    Observations,
    Quote,
    ReleaseCalendar,
    RssFeed,
    SearchResults,
    Submissions,
    TickerIndex,
    Timestamp,
    TreasuryRates,
)
from .providers import SourceError


def version(stamp: Timestamp) -> str:
    if isinstance(stamp, datetime):
        return stamp.astimezone(UTC).isoformat()
    return stamp.isoformat()


class Cache[
    T: History
    | Quote
    | Earnings
    | SearchResults
    | TickerIndex
    | Filings
    | Submissions
    | FilingDocument
    | Observations
    | ReleaseCalendar
    | RssFeed
    | TreasuryRates
]:
    def __init__(
        self, path: Path, model: type[MarketResponse[T]], now: Callable[[], datetime]
    ) -> None:
        self.path = path
        self.model = model
        self.now = now
        self.lock = asyncio.Lock()
        self.jobs: dict[str, asyncio.Task[MarketResponse[T]]] = {}
        self.failures: dict[str, tuple[datetime, SourceError]] = {}
        with closing(sqlite3.connect(path)) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, version TEXT, body TEXT)"
            )

    def read(self, key: str) -> MarketResponse[T] | None:
        with closing(sqlite3.connect(self.path, timeout=1)) as db:
            row = db.execute("SELECT body FROM cache WHERE key = ?", (key,)).fetchone()
        try:
            return self.model.model_validate_json(row[0]) if row else None
        except ValidationError:
            return None

    def write(self, key: str, result: MarketResponse[T]) -> bool:
        with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
            written = db.execute(
                """INSERT INTO cache VALUES (?, ?, ?)
                   ON CONFLICT(key) DO UPDATE SET version=excluded.version, body=excluded.body
                   WHERE excluded.version >= cache.version""",
                (key, version(result.asOf), result.model_dump_json()),
            )
            return written.rowcount == 1

    async def get(
        self,
        key: str,
        expiry: int | datetime,
        load: Callable[[], Awaitable[T]],
        wait: bool,
    ) -> MarketResponse[T]:
        async with self.lock:
            saved = await asyncio.to_thread(self.read, key)
            now = self.now()
            if saved and saved.expiresAt > now:
                return saved
            if saved:
                saved.stale = True
            if key in self.failures:
                until, problem = self.failures[key]
                if until > now:
                    if not saved:
                        remaining = ceil((until - now).total_seconds())
                        raise replace(problem, retry_after=remaining)
                    saved.reason = problem.message
                    return saved
                del self.failures[key]
            if key not in self.jobs:
                self.jobs[key] = asyncio.create_task(self.refresh(key, expiry, load))
            job = self.jobs[key]
        if saved and not wait:
            saved.refreshing = True
            saved.reason = "Refreshing."
            return saved
        try:
            return await asyncio.shield(job)
        except SourceError as problem:
            if not saved:
                raise
            saved.reason = problem.message
            return saved

    async def refresh(
        self, key: str, expiry: int | datetime, load: Callable[[], Awaitable[T]]
    ) -> MarketResponse[T]:
        try:
            data = await load()
            result = self.model(
                data=data,
                source=data.source,
                asOf=data.asOf,
                stale=False,
                expiresAt=expiry
                if isinstance(expiry, datetime)
                else self.now() + timedelta(seconds=expiry),
            )
            if not await asyncio.to_thread(self.write, key, result):
                raise SourceError(data.source, "The source returned older data.", 502)
            return result
        except SourceError as exc:
            delay = exc.retry_after or (300 if exc.status == 404 else 15)
            now = self.now()
            self.failures = {k: v for k, v in self.failures.items() if v[0] > now}
            self.failures[key] = (now + timedelta(seconds=delay), replace(exc))
            raise
        finally:
            async with self.lock:
                # Background revalidation can finish without a waiting request.
                self.jobs.pop(key).add_done_callback(_observe)


def _observe[T](task: asyncio.Task[T]) -> None:
    if not task.cancelled():
        task.exception()
