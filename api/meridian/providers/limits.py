import asyncio
from collections.abc import Callable
from datetime import datetime, timedelta
from math import ceil

from pydantic import ValidationError

from . import SourceError


class Limit:
    """One budget per source, including retries, searches and batch requests."""

    def __init__(
        self,
        source: str,
        spacing: float,
        now: Callable[[], datetime],
        *,
        timeout: float = 7,
    ) -> None:
        self.source = source
        self.spacing = spacing
        self.timeout = timeout
        self.now = now
        self.lock = asyncio.Lock()
        self.slots = asyncio.Semaphore(2)
        self.next_start = 0.0
        self.failures = 0
        self.blocked_until = now()
        self.status = 503

    async def call[T](self, load: Callable[[], T]) -> T:
        try:
            async with asyncio.timeout(self.timeout):
                for attempt in range(2):
                    try:
                        result = await self._attempt(load)
                    except SourceError as exc:
                        if exc.status == 404 or self.blocked_until > self.now():
                            raise
                        failure = exc
                    else:
                        self.failures = 0
                        return result
                    if attempt or failure.status != 503:
                        break
                    await asyncio.sleep(0.5)
        except TimeoutError:
            failure = SourceError(self.source, "The source timed out.", 504)
        self.failures += 1
        if self.failures >= 3:
            self.blocked_until = self.now() + timedelta(seconds=60)
            self.status = failure.status
        raise failure

    async def _attempt[T](self, load: Callable[[], T]) -> T:
        # A timed-out synchronous call may still be running. Hold its slot until
        # it really exits and never publish a late result.
        def finished(task: asyncio.Task[T]) -> None:
            error = None if task.cancelled() else task.exception()
            if isinstance(error, SourceError) and error.retry_after:
                # Publish the cooldown before waking any queued requests.
                self.blocked_until = max(
                    self.blocked_until,
                    self.now() + timedelta(seconds=error.retry_after),
                )
                self.status = error.status
            self.slots.release()

        loop = asyncio.get_running_loop()
        async with self.lock:
            await asyncio.sleep(max(0, self.next_start - loop.time()))
            await self.slots.acquire()
            remaining = (self.blocked_until - self.now()).total_seconds()
            if remaining > 0:
                self.slots.release()
                message = (
                    "Rate limited."
                    if self.status == 429
                    else "Temporarily unavailable."
                )
                raise SourceError(self.source, message, self.status, ceil(remaining))
            self.next_start = loop.time() + self.spacing
            task = asyncio.create_task(asyncio.to_thread(load))
            task.add_done_callback(finished)
        try:
            return await asyncio.shield(task)
        except SourceError:
            raise
        except (ValidationError, KeyError, ValueError, TypeError) as exc:
            raise SourceError(
                self.source, "Invalid response from the source.", 502
            ) from exc
        except Exception as exc:
            # Upstream exceptions may contain credentials or request URLs.
            raise SourceError(self.source, "Cannot reach the source.") from exc
