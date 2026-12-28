import csv
import json
import ssl
from collections.abc import Iterable
from datetime import date, datetime
from io import StringIO
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen
from zoneinfo import ZoneInfo

import certifi

from ..models import MacroPoint, Observations, ReleaseCalendar, TreasuryRates
from . import SourceError

FRED = "https://api.stlouisfed.org/fred/"
TLS = ssl.create_default_context(cafile=certifi.where())
ECB = "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV"
TREASURY = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/all/all?type=daily_treasury_yield_curve"
    "&field_tdr_date_value=all&page&_format=csv"
)
TENORS = {
    "3M": "3 Mo",
    "1Y": "1 Yr",
    "2Y": "2 Yr",
    "5Y": "5 Yr",
    "10Y": "10 Yr",
    "30Y": "30 Yr",
}


def _read(source: str, url: str) -> str:
    timeout = 10 if source == "ECB" else 5
    try:
        with urlopen(url, timeout=timeout, context=TLS) as response:
            body: bytes = response.read(2_000_001)
            if len(body) > 2_000_000:
                raise SourceError(source, "Response too large.", 502)
            return body.decode("utf-8-sig")
    except HTTPError as exc:
        # Never pass on upstream URLs or response bodies: FRED uses a query key.
        if exc.code == 429:
            wait = exc.headers.get("Retry-After", "")
            seconds = int(wait) if wait.isdecimal() and len(wait) <= 5 else 60
            raise SourceError(source, "Rate limited.", 429, max(60, seconds)) from None
        if source == "FRED" and exc.code in (400, 401, 403):
            raise SourceError(
                source, "FRED rejected the request. Check FRED_API_KEY.", 502, 300
            ) from None
        raise SourceError(
            source, f"Source returned HTTP {exc.code}.", 503 if exc.code >= 500 else 502
        ) from None
    except OSError:
        raise SourceError(source, "Cannot reach the source.") from None


def _value(raw: str, missing: str) -> float | None:
    if not isinstance(raw, str):
        raise TypeError("Invalid observation")
    return None if raw == missing else float(raw)


def observations(source: str, points: Iterable[MacroPoint]) -> Observations:
    values = list(points)
    latest = next((p.t for p in reversed(values) if p.v is not None), None)
    if not latest:
        raise SourceError(source, "No observations in this period.", 404)
    return Observations(source=source, points=values, asOf=latest)


def _start(today: date) -> date:
    day = 28 if (today.month, today.day) == (2, 29) else today.day
    return today.replace(year=today.year - 5, day=day)


class MacroSources:
    def __init__(self, key: str) -> None:
        self.key = key

    def _fred(self, path: str, **params: str | int) -> str:
        query = urlencode(
            {**params, "api_key": self.key, "file_type": "json", "sort_order": "asc"}
        )
        return _read("FRED", FRED + path + "?" + query)

    def observations(self, series_id: str, today: date) -> Observations:
        start = _start(today)
        if series_id == "ECBDFR":
            query = urlencode(
                {
                    "startPeriod": start,
                    "endPeriod": today,
                    "format": "csvdata",
                    "detail": "dataonly",
                }
            )
            rows = csv.DictReader(StringIO(_read("ECB", ECB + "?" + query)))
            points = []
            for row in rows:
                if row["KEY"] != "FM.D.U2.EUR.4F.KR.DFR.LEV":
                    raise ValueError("Unexpected ECB series")
                points.append(
                    MacroPoint(
                        t=date.fromisoformat(row["TIME_PERIOD"]),
                        v=_value(row["OBS_VALUE"], ""),
                    )
                )
            result = observations("ECB", points)
        else:
            units = "pc1" if series_id == "CPIAUCNS" else "lin"
            body = json.loads(
                self._fred(
                    "series/observations",
                    series_id=series_id,
                    observation_start=start.isoformat(),
                    observation_end=today.isoformat(),
                    units=units,
                )
            )
            items = body["observations"]
            if body["units"] != units or body.get("count", len(items)) != len(items):
                raise ValueError("Unexpected units or incomplete series")
            # FRED dates periodic observations at the period start, which can
            # precede observation_start; trim them to the requested window.
            points = []
            for item in items:
                day = date.fromisoformat(item["date"])
                if day >= start:
                    points.append(MacroPoint(t=day, v=_value(item["value"], ".")))
            result = observations("FRED", points)
        if result.points[0].t < start or result.points[-1].t > today:
            raise ValueError("Observation outside requested period")
        return result

    def releases(self, release_id: int, now: datetime) -> ReleaseCalendar:
        today = now.astimezone(ZoneInfo("America/Chicago")).date()
        body = json.loads(
            self._fred(
                "release/dates",
                release_id=release_id,
                realtime_start=today.isoformat(),
                include_release_dates_with_no_data="true",
                limit=8,
            )
        )
        dates = []
        for item in body["release_dates"]:
            if item["release_id"] != release_id:
                raise ValueError("Unexpected release")
            dates.append(date.fromisoformat(item["date"]))
        return ReleaseCalendar(dates=sorted(set(dates)), asOf=now, source="FRED")

    def treasury(self, today: date) -> TreasuryRates:
        start = _start(today)
        rates: dict[date, dict[str, float | None]] = {}
        for row in csv.DictReader(StringIO(_read("U.S. Treasury", TREASURY))):
            day = datetime.strptime(row["Date"], "%m/%d/%Y").date()
            if start <= day <= today:
                if day in rates:
                    raise ValueError("Duplicate Treasury date")
                rates[day] = {
                    tenor: _value(row[heading], "") for tenor, heading in TENORS.items()
                }
        if not rates or not any(v is not None for v in rates[max(rates)].values()):
            raise SourceError("U.S. Treasury", "No published yields.", 404)
        return TreasuryRates(rates=rates, source="U.S. Treasury", asOf=max(rates))
