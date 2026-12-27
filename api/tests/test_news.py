import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event

import pytest
from fastapi.testclient import TestClient
from pydantic import HttpUrl

from meridian.main import app
from meridian.models import Headline, NewsTopic, RssFeed
from meridian.news import News
from meridian.providers import SourceError
from meridian.sentiment import Sentiment

KEY = {"X-Meridian-Key": "test-secret"}
NOW = datetime(2026, 12, 27, 10, tzinfo=UTC)


class FixtureFeed:
    def __init__(self, name: str) -> None:
        self.name = name
        self.now = NOW
        self.calls: list[tuple[str | None, NewsTopic]] = []
        self.problem: SourceError | None = None
        self.items = [("1", 1), ("2", 7), ("3", 8)]

    def fetch(self, symbol: str | None, topic: NewsTopic) -> RssFeed:
        self.calls.append((symbol, topic))
        if self.problem:
            raise self.problem
        return RssFeed(
            source=self.name,
            asOf=self.now,
            headlines=[
                Headline(
                    id=key,
                    url=HttpUrl(f"https://example.org/{key}"),
                    title=f"Test story {key}",
                    publisher="Fixture",
                    publishedAt=self.now - timedelta(days=age),
                    source=self.name,
                )
                for key, age in self.items
            ],
        )


def service(path: Path, a: FixtureFeed, b: FixtureFeed) -> News:
    news = News(path, (a, b), Sentiment(path, None), lambda: a.now)
    for limit in news.limits.values():
        limit.spacing = 0
    return news


def test_news_requires_a_key_and_valid_scope(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        for path in ("/news", "/sentiment"):
            assert client.get(path).status_code == 401
            for query in (
                "symbol=",
                "symbol=!bad",
                "topic=unknown",
                "symbol=A&topic=market",
            ):
                assert client.get(f"{path}?{query}", headers=KEY).status_code == 422
            paths = client.get("/openapi.json", headers=KEY).json()["paths"]
            assert {"200", "422", "429", "503"} <= paths[path]["get"][
                "responses"
            ].keys()


@pytest.mark.parametrize(
    ("model", "expected"),
    [("off", "off"), ("ProsusAI/finbert", "unavailable"), ("private-typo", "off")],
)
def test_real_startup_serves_unscored_news_without_downloads(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    model: str,
    expected: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SENTIMENT_MODEL", model)
    monkeypatch.setattr("meridian.main.YahooRSS", lambda: FixtureFeed("A"))
    monkeypatch.setattr("meridian.main.GoogleRSS", lambda: FixtureFeed("B"))
    with TestClient(app) as client:
        body = client.get("/news?symbol=NVDA", headers=KEY).json()
        assert body["data"]["tone"]["status"] == expected
        assert body["data"]["tone"]["reason"]
        assert len(body["data"]["headlines"]) == 2
        assert all(h["sentiment"] is None for h in body["data"]["headlines"])
        assert not (tmp_path / "models").exists()
        assert client.get("/health").is_success
        assert ("Unsupported SENTIMENT_MODEL" in caplog.text) == (
            model == "private-typo"
        )
        assert "private-typo" not in caplog.text


def test_ticker_market_and_topic_snapshots_are_distinct_and_shared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    a, b = FixtureFeed("A"), FixtureFeed("B")
    b.items = [("1", 1), ("4", 0)]
    with TestClient(app) as client:
        app.state.news = service(tmp_path / "news.sqlite", a, b)
        first = client.get("/news?symbol=nvda", headers=KEY).json()
        assert first == client.get("/sentiment?symbol=NVDA", headers=KEY).json()
        assert first["source"] and first["asOf"] == "2026-12-27T10:00:00Z"
        assert first["expiresAt"] == "2026-12-27T10:15:00Z" and not first["stale"]
        data = first["data"]
        assert data["symbol"] == "NVDA" and data["topic"] is None
        assert [h["id"] for h in data["headlines"]] == ["4", "1", "2"]
        assert all(h["sentiment"] is None for h in data["headlines"])
        assert data["tone"]["status"] == "off"
        assert data["windowStart"] == "2026-12-20T10:00:00Z"
        assert data["windowEnd"] == first["asOf"]
        assert all(feed["status"] == "ok" for feed in data["feeds"])
        market = client.get("/news", headers=KEY).json()
        assert market == client.get("/news?topic=market", headers=KEY).json()
        assert market["data"]["topic"] == "market"
        assert (
            client.get("/news?topic=rates", headers=KEY).json()["data"]["topic"]
            == "rates"
        )
        assert (
            a.calls
            == b.calls
            == [("NVDA", "market"), (None, "market"), (None, "rates")]
        )


def test_cache_sharing_restart_and_stale_feed_recovery(tmp_path: Path) -> None:
    async def exercise() -> None:
        a, b = FixtureFeed("A"), FixtureFeed("B")
        a.items, b.items = [("1", 0)], [("2", 1)]
        path = tmp_path / "news.sqlite"
        news = service(path, a, b)
        await asyncio.gather(*(news.get("ABC", "market", False) for _ in range(12)))
        news = service(path, a, b)
        a.now = b.now = NOW + timedelta(minutes=14)
        saved = await news.get("ABC", "market", False)
        assert not saved.stale and saved.asOf == NOW
        assert len(a.calls) == len(b.calls) == 1
        a.problem = SourceError("A", "Rate limited.", 429, 120)
        a.now = b.now = NOW + timedelta(minutes=16)
        stale = await news.get("ABC", "market", False)
        assert stale.stale and stale.refreshing and stale.asOf == NOW
        partial = await news.get("ABC", "market", True)
        assert partial.stale and not partial.refreshing
        assert partial.expiresAt == NOW + timedelta(minutes=15)
        assert [h.id for h in partial.data.headlines] == ["1", "2"]
        failed, working = partial.data.feeds
        assert failed.asOf == NOW and failed.staleSince == partial.expiresAt
        assert failed.status == "stale" and failed.reason == "Rate limited."
        assert working.status == "ok" and working.asOf == b.now
        await news.get("ABC", "market", True)
        assert len(a.calls) == len(b.calls) == 2
        a.problem = None
        a.now = b.now = NOW + timedelta(minutes=19)
        recovered = await news.get("ABC", "market", True)
        assert not recovered.stale and len(a.calls) == 3 and len(b.calls) == 2

    asyncio.run(exercise())


def test_leaving_a_view_does_not_restart_the_slow_feed(tmp_path: Path) -> None:
    started = Event()
    release = Event()

    class SlowFeed(FixtureFeed):
        def fetch(self, symbol: str | None, topic: NewsTopic) -> RssFeed:
            started.set()
            assert release.wait(3)
            return super().fetch(symbol, topic)

    async def exercise() -> None:
        a, b = SlowFeed("A"), FixtureFeed("B")
        news = service(tmp_path / "news.sqlite", a, b)
        first = asyncio.create_task(news.get("ABC", "market", False))
        try:
            assert await asyncio.to_thread(started.wait, 2)
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
        finally:
            release.set()
        second = await news.get("ABC", "market", True)
        assert not second.stale and len(second.data.headlines) == 2
        assert len(a.calls) == len(b.calls) == 1

    asyncio.run(exercise())


def test_empty_partial_and_total_failure_are_distinct(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    a, b = FixtureFeed("A"), FixtureFeed("B")
    a.items = b.items = []
    with TestClient(app) as client:
        app.state.news = service(tmp_path / "news.sqlite", a, b)
        empty = client.get("/news?symbol=NORESULT", headers=KEY).json()["data"]
        assert empty["headlines"] == [] and empty["tone"]["status"] == "empty"
        assert {feed["status"] for feed in empty["feeds"]} == {"ok"}
        b.problem = SourceError("B", "Rate limited.", 429, 120)
        a.items = [(str(i), 1) for i in range(30)]
        some = client.get("/news?symbol=ONE", headers=KEY).json()
        assert not some["stale"] and len(some["data"]["headlines"]) == 20
        assert some["data"]["feeds"][1]["status"] == "error"
        assert some["data"]["feeds"][1]["reason"] == "Rate limited."
        a.problem = SourceError("A", "Invalid feed.", 502)
        failed = client.get("/news?symbol=BOTH", headers=KEY)
        assert failed.status_code == 429 and failed.headers["Retry-After"] == "60"
        assert failed.json()["error"]["code"] == "too_many_requests"
        assert len(b.calls) == 2  # cooldown is shared across ticker queries
        assert client.get("/health").is_success


def test_retry_can_restore_one_feed_while_the_other_is_still_limited(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    a, b = FixtureFeed("A"), FixtureFeed("B")
    a.problem = SourceError("A", "Rate limited.", 429, 7 * 86400)
    b.problem = SourceError("B", "Rate limited.", 429, 60)
    with TestClient(app) as client:
        app.state.news = service(tmp_path / "news.sqlite", a, b)
        failed = client.get("/news", headers=KEY)
        assert failed.status_code == 429
        assert failed.headers["Retry-After"] == "60"
        assert failed.json()["error"]["retryAfter"] == 60
        b.problem = None
        a.now = b.now = NOW + timedelta(seconds=60)
        restored = client.get("/sentiment", headers=KEY).json()["data"]
        assert [feed["status"] for feed in restored["feeds"]] == ["error", "ok"]
        assert len(restored["headlines"]) == 2
        assert len(a.calls) == 1 and len(b.calls) == 2
