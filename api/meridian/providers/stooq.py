import csv
import os
import re
from datetime import date
from io import StringIO
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen

from ..models import Bar, History, Window
from . import SourceError


def stooq_symbol(symbol: str) -> tuple[str, str]:
    # CSV has no currency column. Only use unambiguous exchange mappings.
    if symbol == "^GSPC":
        return "^spx", "points"
    if re.fullmatch(r"[A-Z0-9]+\.DE", symbol):
        return symbol.lower(), "EUR"
    if re.fullmatch(r"[A-Z]{1,5}(-[A-Z])?", symbol):
        return symbol.lower() + ".us", "USD"
    raise SourceError("Stooq", f"No Stooq mapping for {symbol}.", 404)


def parse_csv(symbol: str, currency: str, text: str) -> History:
    heading = text.strip().lower()[:300]
    if "exceeded" in heading or "hits limit" in heading:
        raise SourceError("Stooq", "Stooq daily limit reached.", 429, 3600)
    if heading.startswith("no data"):
        raise SourceError("Stooq", f"No prices found for {symbol}.", 404)
    if heading.startswith("<") or re.search(r"api.?key|denied|unauthorized", heading):
        raise SourceError(
            "Stooq", "Stooq requires verification or an API key.", 503, 300
        )
    try:
        bars = [
            Bar(
                symbol=symbol,
                t=date.fromisoformat(row["Date"]),
                o=float(row["Open"]),
                h=float(row["High"]),
                l=float(row["Low"]),
                c=float(row["Close"]),
                v=int(row["Volume"]) if row.get("Volume") else None,
            )
            for row in csv.DictReader(StringIO(text))
        ]
        bars.sort(key=lambda bar: bar.t)
        return History(
            symbol=symbol,
            source="Stooq",
            currency=currency,
            asOf=bars[-1].t,
            delay="End of day",
            interval="1d",
            adjustment="Adjustment unverified",
            bars=bars,
        )
    except (csv.Error, IndexError, KeyError, ValueError, TypeError) as exc:
        raise SourceError("Stooq", "Stooq returned invalid daily prices.", 502) from exc


class Stooq:
    name = "Stooq"

    def prices(self, symbol: str, window: Window) -> History:
        if window == "intraday":
            raise SourceError(self.name, "Stooq only supplies daily prices.", 404)
        code, currency = stooq_symbol(symbol)
        params = {"s": code, "i": "d"}
        if key := os.getenv("STOOQ_API_KEY"):
            params["apikey"] = key
        try:
            with urlopen(
                "https://stooq.com/q/d/l/?" + urlencode(params), timeout=4
            ) as response:
                text = response.read().decode("utf-8-sig", errors="replace")
        except HTTPError as exc:
            if exc.code == 429:
                raise SourceError(
                    self.name, "Stooq rate limit reached.", 429, 60
                ) from exc
            if exc.code in (401, 403):
                raise SourceError(
                    self.name, "Stooq denied access. Check STOOQ_API_KEY.", 503, 300
                ) from exc
            # Missing listings have a "No data" CSV response. A missing
            # download endpoint says nothing about whether the ticker exists.
            raise SourceError(
                self.name,
                f"CSV download returned HTTP {exc.code}.",
                503 if exc.code >= 500 else 502,
            ) from exc
        return parse_csv(symbol, currency, text)
