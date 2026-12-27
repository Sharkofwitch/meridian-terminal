import ssl
from datetime import UTC, datetime, timedelta
from email.message import Message
from email.utils import format_datetime
from hashlib import sha256
from io import BytesIO
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request

import pytest
from pydantic import HttpUrl

from meridian.models import Headline, NewsTopic
from meridian.providers import SourceError
from meridian.providers.news import GoogleRSS, YahooRSS, deduplicate

NOW = datetime(2026, 3, 10, 12, tzinfo=UTC)
ITEM = b"""<item>
  <title>Example Group: revenue &amp; profit rise 5%</title>
  <link>https://www.example.org/article?id=42&amp;utm_source=rss</link>
  <pubDate>Tue, 10 Mar 2026 07:00:00 -0500</pubDate>
  <description>Content must not leave the feed parser.</description>
</item>"""


def rss(items: bytes) -> bytes:
    return b"<rss><channel><title>Fixture</title>" + items + b"</channel></rss>"


@pytest.mark.parametrize(
    ("symbol", "topic", "tickers", "search"),
    [
        ("NVDA", "market", "NVDA", '"NVDA" stock'),
        ("EURUSD=X", "market", "EURUSD=X", '"EURUSD=X" stock'),
        (None, "market", "^GSPC,^IXIC,^DJI", "stock market"),
        (None, "rates", "^TNX,^IRX", "interest rates"),
    ],
)
def test_real_request_scope_and_attribution(
    monkeypatch: pytest.MonkeyPatch,
    symbol: str | None,
    topic: NewsTopic,
    tickers: str,
    search: str,
) -> None:
    calls = []

    def respond(request: Request, timeout: int, context: ssl.SSLContext) -> BytesIO:
        assert 0 < timeout <= 5 and context.check_hostname
        url = urlsplit(request.full_url)
        assert url.scheme == "https"
        calls.append(url.hostname)
        if url.hostname == "feeds.finance.yahoo.com":
            assert url.path == "/rss/2.0/headline"
            assert parse_qs(url.query) == {
                "s": [tickers],
                "region": ["US"],
                "lang": ["en-US"],
            }
            return BytesIO(rss(ITEM))
        assert url.hostname == "news.google.com" and url.path == "/rss/search"
        assert parse_qs(url.query) == {
            "q": [f"{search} when:7d"],
            "hl": ["en-US"],
            "gl": ["US"],
            "ceid": ["US:en"],
        }
        return BytesIO(
            rss(
                b"""<item>
                <title>Example Group: revenue &amp; profit rise 5% - Example Journal</title>
                <source url="https://example.org">Example Journal</source>
                <link>https://news.google.com/rss/articles/example</link>
                <pubDate>Tue, 10 Mar 2026 12:00:00 GMT</pubDate>
                </item>"""
            )
        )

    monkeypatch.setattr("meridian.providers.news.urlopen", respond)
    start = datetime.now(UTC)
    yahoo, google = (p.fetch(symbol, topic) for p in (YahooRSS(), GoogleRSS()))
    assert calls == ["feeds.finance.yahoo.com", "news.google.com"]
    for feed in (yahoo, google):
        assert start <= feed.asOf <= datetime.now(UTC)
        (item,) = feed.headlines
        assert item.source == feed.source
        assert item.title == "Example Group: revenue & profit rise 5%"
        assert item.publishedAt == NOW
        assert item.id == sha256(item.title.encode()).hexdigest()
        assert "Content" not in feed.model_dump_json()
    assert yahoo.headlines[0].publisher == "example.org"
    assert google.headlines[0].publisher == "Example Journal"
    assert len(deduplicate(yahoo.headlines + google.headlines)) == 1


def test_valid_empty_feed_and_mixed_quality_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = rss(b"")
    monkeypatch.setattr(
        "meridian.providers.news.urlopen", lambda *a, **kw: BytesIO(body)
    )
    assert YahooRSS().fetch("UNKNOWN", "market").headlines == []
    assert GoogleRSS().fetch("UNKNOWN", "market").headlines == []
    body = rss(
        ITEM
        + ITEM.replace(b"07:00:00 -0500", b"07:00:00")
        + ITEM.replace(b"2026", b"not-a-year")
        + ITEM.replace(b"Example Group: revenue &amp; profit rise 5%", b" ")
        + ITEM.replace(b"https://", b"javascript:")
        + ITEM.replace(b"https://", b"https://user:password@")
        + ITEM.replace(b"Example Group", b"x" * 501)
        + b"<item/>"
    )
    (valid,) = YahooRSS().fetch("NVDA", "market").headlines
    assert valid.publishedAt == NOW and valid.publisher == "example.org"


def test_google_skips_quote_placeholders_and_attributes_direct_links(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = rss(
        ITEM
        + ITEM.replace(b"www.example.org", b"news.google.com")
        + ITEM.replace(
            b"Example Group: revenue &amp; profit rise 5%</title>",
            b"META_TITLE_QUOTE - Example Journal</title><source>Example Journal</source>",
        )
    )
    monkeypatch.setattr(
        "meridian.providers.news.urlopen", lambda *a, **kw: BytesIO(body)
    )
    (item,) = GoogleRSS().fetch("NVDA", "market").headlines
    assert item.publisher == "example.org"
    assert item.title == "Example Group: revenue & profit rise 5%"


@pytest.mark.parametrize(
    "body",
    [
        b"<not-rss><channel/></not-rss>",
        b"<rss/>",
        b"<rss><channel>",
        b"<!DOCTYPE rss>" + rss(ITEM),
        b" " * 1_000_001 + rss(ITEM),
        rss(b"<item><title>Missing link and date</title></item>"),
        rss(ITEM.replace(b"www.example.org", b"news.google.com")),
    ],
)
def test_invalid_response_cannot_replace_saved_news(
    monkeypatch: pytest.MonkeyPatch, body: bytes
) -> None:
    monkeypatch.setattr(
        "meridian.providers.news.urlopen", lambda *a, **kw: BytesIO(body)
    )
    with pytest.raises(SourceError) as failed:
        GoogleRSS().fetch("NVDA", "market")
    assert failed.value.source == GoogleRSS.name and failed.value.status == 502


@pytest.mark.parametrize(
    ("status", "wait", "expected", "retry"),
    [
        (429, "180", 429, 180),
        (429, "172800", 429, 172800),
        (429, "99999999999999999999", 429, 7 * 86400),
        (429, "bad", 429, 60),
        (404, "", 502, None),
        (500, "", 503, None),
    ],
)
def test_http_errors_keep_cooldown_without_exposing_queries(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    wait: str,
    expected: int,
    retry: int | None,
) -> None:
    def denied(request: Request, **kwargs: object) -> None:
        headers = Message()
        headers["Retry-After"] = wait
        raise HTTPError(request.full_url, status, "private diagnostic", headers, None)

    monkeypatch.setattr("meridian.providers.news.urlopen", denied)
    with pytest.raises(SourceError) as failed:
        YahooRSS().fetch("NVDA", "market")
    error = failed.value
    assert error.source == YahooRSS.name and error.status == expected
    assert error.retry_after == retry
    assert "private" not in error.message and "NVDA" not in error.message


def test_http_date_retry_after_preserves_the_provider_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def denied(request: Request, **kwargs: object) -> None:
        headers = Message()
        headers["Retry-After"] = format_datetime(
            datetime.now(UTC) + timedelta(minutes=5), usegmt=True
        )
        raise HTTPError(request.full_url, 429, "busy", headers, None)

    monkeypatch.setattr("meridian.providers.news.urlopen", denied)
    with pytest.raises(SourceError) as failed:
        GoogleRSS().fetch(None, "market")
    assert 299 <= (failed.value.retry_after or 0) <= 300


def test_dedupe_by_url_or_title_preserves_direction_and_amounts() -> None:
    def story(title: str, path: str, age: int = 0) -> Headline:
        return Headline(
            id=sha256(title.encode()).hexdigest(),
            title=title,
            url=HttpUrl("https://example.org/" + path),
            publisher="Example",
            publishedAt=NOW - timedelta(minutes=age),
            source="Fixture",
        )

    newest = story("Example posts revenue growth of +2.5% in March", "a?id=2")
    retitled = story("Earlier reporting", "a/?utm_source=rss&id=2#top", 5)
    syndicated = story("EXAMPLE posts revenue growth of +2.5% in March!", "b", 2)
    distinct = [
        story("Example posts revenue growth of +25% in March", "a?id=3"),
        story("Example posts revenue growth of -2.5% in March", "c"),
        story("Example posts revenue growth of +2.5% in April", "d"),
        story("Example posts no revenue growth of +2.5% in March", "e"),
        story("Example forecasts -$50M in March", "f"),
        story("Example forecasts +$50M in March", "g"),
        story("Example forecasts <4% in March", "h"),
        story("Example forecasts >4% in March", "i"),
        story("Example forecasts + 3% in March", "j"),
        story("Example forecasts − 3% in March", "k"),
    ]
    assert deduplicate([retitled, syndicated, newest, *distinct]) == [newest, *distinct]
