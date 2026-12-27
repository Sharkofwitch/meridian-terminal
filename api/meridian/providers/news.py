import re
import ssl
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from hashlib import sha256
from math import ceil
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import Request, urlopen
from xml.etree.ElementTree import Element, ParseError

import certifi
from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring
from pydantic import HttpUrl

from ..models import Headline, NewsTopic, RssFeed
from . import SourceError

TLS = ssl.create_default_context(cafile=certifi.where())


class YahooRSS:
    name = "Yahoo Finance RSS"

    def fetch(self, symbol: str | None, topic: NewsTopic) -> RssFeed:
        tickers = symbol or ("^GSPC,^IXIC,^DJI" if topic == "market" else "^TNX,^IRX")
        query = urlencode({"s": tickers, "region": "US", "lang": "en-US"})
        return _feed(
            self.name, "https://feeds.finance.yahoo.com/rss/2.0/headline?" + query
        )


class GoogleRSS:
    name = "Google News RSS"

    def fetch(self, symbol: str | None, topic: NewsTopic) -> RssFeed:
        term = (
            f'"{symbol}" stock'
            if symbol
            else {"market": "stock market", "rates": "interest rates"}[topic]
        )
        query = urlencode(
            {"q": f"{term} when:7d", "hl": "en-US", "gl": "US", "ceid": "US:en"}
        )
        return _feed(self.name, "https://news.google.com/rss/search?" + query)


def _retry_after(value: str) -> int:
    try:
        if value.isdecimal():
            seconds = int(value)
        else:
            until = parsedate_to_datetime(value)
            seconds = ceil((until - datetime.now(UTC)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return 60
    # A bad upstream date must not disable the source indefinitely.
    return max(60, min(seconds, 7 * 86400))


def _feed(source: str, url: str) -> RssFeed:
    request = Request(
        url, headers={"User-Agent": "Meridian/1.0 (personal news reader)"}
    )
    try:
        with urlopen(request, timeout=5, context=TLS) as response:
            body: bytes = response.read(1_000_001)
    except HTTPError as exc:
        if exc.code == 429:
            wait = exc.headers.get("Retry-After", "").strip()
            raise SourceError(
                source, "Rate limited.", 429, _retry_after(wait)
            ) from None
        raise SourceError(
            source, f"Source returned HTTP {exc.code}.", 503 if exc.code >= 500 else 502
        ) from None
    except OSError:
        raise SourceError(source, "Cannot reach the feed.") from None

    if len(body) > 1_000_000:
        raise SourceError(source, "Feed too large.", 502)
    try:
        root = fromstring(body, forbid_dtd=True)
    except (ParseError, DefusedXmlException, LookupError, ValueError):
        raise SourceError(source, "Invalid RSS feed.", 502) from None
    channel = root.find("channel")
    if root.tag != "rss" or channel is None or not channel.findtext("title"):
        raise SourceError(source, "Invalid RSS channel.", 502)
    items = channel.findall("item")
    headlines = []
    for item in items:
        try:
            headlines.append(_headline(item, source))
        except (ValueError, OverflowError):
            continue
    # A broken payload must not replace a last-good feed with false emptiness.
    if items and not headlines:
        raise SourceError(source, "No readable items in the feed.", 502)
    return RssFeed(source=source, asOf=datetime.now(UTC), headlines=headlines)


def _headline(item: Element, source: str) -> Headline:
    published = parsedate_to_datetime(item.findtext("pubDate", ""))
    if not published.tzinfo:
        raise ValueError("Missing timezone")
    link = HttpUrl(item.findtext("link", "").strip())
    publisher = item.findtext("source", "").strip()
    title = item.findtext("title", "").strip()
    if source == GoogleRSS.name:
        title = title.removesuffix(f" - {publisher}").strip()
        # Google News can index the quote page's template key as a headline.
        if title == "META_TITLE_QUOTE":
            raise ValueError("Missing title")
    if not publisher and link.host and link.host != "news.google.com":
        publisher = link.host.removeprefix("www.")
    return Headline(
        id=sha256(title.encode()).hexdigest(),
        url=link,
        title=title,
        publisher=publisher,
        publishedAt=published.astimezone(UTC),
        source=source,
    )


def deduplicate(headlines: list[Headline]) -> list[Headline]:
    urls: set[str] = set()
    titles: set[tuple[str, ...]] = set()
    result = []
    for item in sorted(headlines, key=lambda h: h.publishedAt, reverse=True):
        url = urlsplit(str(item.url))
        params = sorted(
            (key, value)
            for key, value in parse_qsl(url.query, keep_blank_values=True)
            if not key.lower().startswith("utm_")
            and key.lower() not in {"gclid", "fbclid"}
        )
        address = url._replace(
            path=url.path.rstrip("/"), query=urlencode(params), fragment=""
        ).geturl()
        # Ignore editorial punctuation, but retain direction, amounts and units.
        text = item.title.casefold().replace("−", "-")
        title = tuple(
            re.findall(r"\d+(?:[.,]\d+)*|\w+|[%$€£¥<>≤≥±]|[+-](?=\s*[$€£¥\d])", text)
        )
        if address in urls or title in titles:
            continue
        urls.add(address)
        titles.add(title)
        result.append(item)
    return result
