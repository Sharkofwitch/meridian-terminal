import asyncio
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event

import pytest
from pydantic import HttpUrl

from meridian.models import Headline, Tone
from meridian.providers.finbert import FILES, MODEL, FinBERT
from meridian.sentiment import Sentiment

NOW = datetime(2026, 12, 27, 10, tzinfo=UTC)


def story(title: str) -> Headline:
    return Headline(
        id=title,
        title=title,
        url=HttpUrl("https://example.org/article"),
        publisher="Fixture",
        publishedAt=NOW,
        source="Test feed",
    )


class FixtureModel:
    name = MODEL
    revision = "test-a"
    available = True

    def __init__(self) -> None:
        self.batches: list[list[str]] = []
        self.allow = Event()
        self.allow.set()
        self.fail = False

    def score(self, titles: list[str]) -> list[tuple[Tone, float]]:
        self.batches.append(titles)
        assert self.allow.wait(3)
        if self.fail:
            raise RuntimeError("private diagnostic")
        return [("positive" if title == "A" else "neutral", 0.81) for title in titles]


def test_off_and_missing_weights_do_not_start_inference(tmp_path: Path) -> None:
    async def exercise() -> None:
        path = tmp_path / "cache.sqlite"
        article = story("A")
        for model, state in ((None, "off"), (FinBERT(tmp_path), "unavailable")):
            service = Sentiment(path, model, lambda: NOW)
            result = await service.annotate([article])
            assert result.status == state and result.reason
            assert not article.sentiment and not service.job
        assert not (tmp_path / "models").exists()

    asyncio.run(exercise())


def test_restored_weights_without_the_runtime_require_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    model = FinBERT(tmp_path)
    model.folder.mkdir(parents=True)
    for name in FILES:
        (model.folder / name).touch()
    monkeypatch.setattr("importlib.util.find_spec", lambda name: None)
    assert not model.available


def test_shared_inference_and_permanent_revision_scoped_scores(tmp_path: Path) -> None:
    async def exercise() -> None:
        path = tmp_path / "cache.sqlite"
        model = FixtureModel()
        model.allow.clear()
        service = Sentiment(path, model, lambda: NOW)
        pending = await asyncio.gather(
            *(service.annotate([story("A"), story("B")]) for _ in range(10))
        )
        assert all(tone.status == "pending" for tone in pending)
        assert service.job
        model.allow.set()
        await service.job
        items = [story("B"), story("A")]
        restarted = Sentiment(path, model, lambda: NOW + timedelta(days=100))
        summary = await restarted.annotate(items)
        assert summary.status == "ready" and summary.model == MODEL
        assert (summary.positive, summary.neutral, summary.negative) == (1, 1, 0)
        assert items[1].sentiment and items[1].sentiment.scoredAt == NOW
        assert items[1].sentiment.label == "positive"
        assert items[1].sentiment.score == 0.81
        assert not restarted.job and model.batches == [["A", "B"]]

        off = Sentiment(path, None, lambda: NOW)
        fresh = story("A")
        assert (await off.annotate([fresh])).status == "off"
        assert fresh.sentiment is None

        model.revision = "test-b"
        upgraded = Sentiment(path, model, lambda: NOW)
        assert (await upgraded.annotate([story("A")])).status == "pending"
        assert upgraded.job
        await upgraded.job
        assert model.batches == [["A", "B"], ["A"]]

    asyncio.run(exercise())


def test_failed_inference_keeps_scored_inputs_and_retries_after_backoff(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async def exercise() -> None:
        model = FixtureModel()
        now = NOW
        service = Sentiment(tmp_path / "market.sqlite", model, lambda: now)
        await service.annotate([story("A")])
        assert service.job
        await service.job
        model.fail = True
        pair = [story("A"), story("B")]
        partial = await service.annotate(pair)
        assert partial.positive == 1 and partial.status == "pending"
        assert service.job
        await service.job
        failed = await service.annotate(pair)
        assert failed.status == "unavailable" and failed.positive == 1 and failed.reason
        assert "private diagnostic" not in failed.reason + caplog.text
        assert model.batches == [["A"], ["B"]]
        now += timedelta(minutes=6)
        model.fail = False
        assert (await service.annotate(pair)).status == "pending"
        assert service.job
        await service.job
        assert (await service.annotate(pair)).status == "ready"
        assert model.batches == [["A"], ["B"], ["B"]]

    asyncio.run(exercise())


def test_overlapping_views_finish_even_if_the_second_view_closes(
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        model = FixtureModel()
        model.allow.clear()
        service = Sentiment(tmp_path / "market.sqlite", model, lambda: NOW)
        first = await service.annotate([story("A")])
        second = await service.annotate([story("A"), story("B")])
        assert first.status == second.status == "pending" and service.job
        model.allow.set()
        await service.job
        assert sorted(title for batch in model.batches for title in batch) == ["A", "B"]
        assert (await service.annotate([story("B")])).status == "ready"

    asyncio.run(exercise())


def test_score_storage_failure_does_not_hide_rss(tmp_path: Path) -> None:
    async def exercise() -> None:
        path = tmp_path / "market.sqlite"
        model = FixtureModel()
        service = Sentiment(path, model, lambda: NOW)
        with closing(sqlite3.connect(path)) as db:
            db.execute("DROP TABLE sentiment")
        article = story("A")
        result = await service.annotate([article])
        assert result.status == "unavailable" and "cache" in (result.reason or "")
        assert not model.batches and not article.sentiment

    asyncio.run(exercise())


def test_bad_prediction_cannot_commit_a_partial_batch(tmp_path: Path) -> None:
    class BrokenModel(FixtureModel):
        def score(self, titles: list[str]) -> list[tuple[Tone, float]]:
            return [("positive", 0.9), ("neutral", float("nan"))]

    async def exercise() -> None:
        path = tmp_path / "market.sqlite"
        service = Sentiment(path, BrokenModel(), lambda: NOW)
        articles = [story("A"), story("B")]
        await service.annotate(articles)
        assert service.job
        await service.job
        result = await service.annotate(articles)
        assert result.status == "unavailable" and not any(h.sentiment for h in articles)
        with closing(sqlite3.connect(path)) as db:
            assert db.execute("SELECT COUNT(*) FROM sentiment").fetchone() == (0,)

    asyncio.run(exercise())
