import asyncio
import logging
import sqlite3
from collections import Counter
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Protocol

from pydantic import ValidationError

from .models import Headline, HeadlineTone, SentimentScore, Tone


class SentimentProvider(Protocol):
    name: str
    revision: str

    @property
    def available(self) -> bool: ...

    def score(self, titles: list[str]) -> list[tuple[Tone, float]]: ...


class Sentiment:
    """Keep the request path independent of loading and running the CPU model."""

    def __init__(
        self,
        path: Path,
        model: SentimentProvider | None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.path = path
        self.model = model
        self.now = now
        self.job: asyncio.Task[None] | None = None
        self.pending: dict[str, str] = {}
        self.retry_at = self.started = now()
        if model:
            self.version = f"{model.name}@{model.revision}"
            with closing(sqlite3.connect(path)) as db:
                db.execute(
                    """CREATE TABLE IF NOT EXISTS sentiment (
                       model TEXT, input TEXT, body TEXT, PRIMARY KEY (model, input))"""
                )

    def _read(self, inputs: dict[str, str]) -> dict[str, SentimentScore]:
        scores: dict[str, SentimentScore] = {}
        marks = ",".join("?" for _ in inputs)
        with closing(sqlite3.connect(self.path, timeout=1)) as db:
            for key, body in db.execute(
                f"SELECT input, body FROM sentiment WHERE model=? AND input IN ({marks})",
                (self.version, *inputs),
            ):
                try:
                    scores[key] = SentimentScore.model_validate_json(body)
                except ValidationError:
                    continue
        return scores

    def _score(self, inputs: dict[str, str], model: SentimentProvider) -> None:
        # Another batch may have committed between a request's read and this job.
        saved = self._read(inputs)
        missing = {key: title for key, title in inputs.items() if key not in saved}
        if not missing:
            return
        predictions = model.score(list(missing.values()))
        stamp = self.now()
        rows = []
        for key, (label, score) in zip(missing, predictions, strict=True):
            result = SentimentScore(
                model=model.name, scoredAt=stamp, label=label, score=score
            )
            rows.append((self.version, key, result.model_dump_json()))
        with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
            db.executemany("INSERT OR REPLACE INTO sentiment VALUES (?, ?, ?)", rows)

    async def _run(self, model: SentimentProvider) -> None:
        try:
            while self.pending:
                self.started = self.now()
                batch, self.pending = self.pending, {}
                await asyncio.to_thread(self._score, batch, model)
        except Exception as exc:  # noqa: BLE001 - model failures must leave RSS usable.
            self.retry_at = self.now() + timedelta(minutes=5)
            logging.getLogger(__name__).warning(
                "Headline scoring failed: %s", type(exc).__name__
            )
        finally:
            self.pending.clear()
            self.job = None

    async def annotate(self, headlines: list[Headline]) -> HeadlineTone:
        model = self.model
        result = HeadlineTone(
            status="empty",
            model=model.name if model else None,
            reason=None,
            positive=0,
            neutral=0,
            negative=0,
        )
        if not headlines:
            return result
        if not model:
            result.status = "off"
            result.reason = "Local headline scoring is off."
            return result
        inputs = {item.id: item.title for item in headlines}
        try:
            scores = await asyncio.to_thread(self._read, inputs)
        except sqlite3.Error:
            result.status = "unavailable"
            result.reason = "The local score cache is unavailable."
            return result
        for item in headlines:
            item.sentiment = scores.get(item.id)
        counts = Counter(s.label for s in scores.values())
        result.positive = counts["positive"]
        result.neutral = counts["neutral"]
        result.negative = counts["negative"]
        if len(scores) == len(inputs):
            result.status = "ready"
        elif not model.available:
            result.status = "unavailable"
            result.reason = "FinBERT is not installed locally. See setup in the README."
        elif self.now() < self.retry_at or (
            self.job and self.now() - self.started > timedelta(minutes=1)
        ):
            result.status = "unavailable"
            result.reason = "Local scoring is unavailable. Saved scores are retained."
        else:
            # Bound work from rapid ticker changes to two queued views. A visible
            # view reoffers any missing titles on its next read.
            for key, title in inputs.items():
                if key not in scores and len(self.pending) < 40:
                    self.pending[key] = title
            if not self.job:
                self.job = asyncio.create_task(self._run(model))
            result.status = "pending"
            result.reason = "Scoring new headlines locally."
        return result
