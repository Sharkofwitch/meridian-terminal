import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

from pydantic import TypeAdapter

from .cache import Cache
from .models import (
    Failure,
    Frequency,
    MacroDashboard,
    MacroFailure,
    MacroPoint,
    MacroSeries,
    MacroUnit,
    MarketResponse,
    Observations,
    ReleaseCalendar,
    TreasuryRates,
    YieldCurve,
    YieldPoint,
)
from .providers import MacroProvider, SourceError, failure
from .providers.limits import Limit
from .providers.macro import TENORS, observations

TTL = 6 * 3600
DECISIONS = TypeAdapter(dict[str, list[date]]).validate_json(
    Path(__file__).with_name("decisions.json").read_bytes()
)


class Indicator(NamedTuple):
    title: str
    unit: MacroUnit
    release: int | None
    frequency: Frequency = "daily"


SERIES = {
    "DFEDTARU": Indicator("Fed target · upper bound", "%", None),
    "ECBDFR": Indicator("ECB deposit rate", "%", None),
    "DFF": Indicator("Effective fed funds", "%", 18),
    "DGS2": Indicator("US Treasury · 2Y", "%", 18),
    "DGS10": Indicator("US Treasury · 10Y", "%", 18),
    "T10Y2Y": Indicator("10Y − 2Y spread", "pp", 18),
    "CPIAUCNS": Indicator("US CPI · YoY", "%", 10, "monthly"),
    "UNRATE": Indicator("US unemployment", "%", 50, "monthly"),
    "PAYEMS": Indicator("US nonfarm payrolls", "k jobs", 50, "monthly"),
    "GDP": Indicator("US GDP · nominal, annual rate", "bn USD", 53, "quarterly"),
    "VIXCLS": Indicator("Cboe VIX · close", "pts", 200),
    "DEXUSEU": Indicator("EUR/USD", "USD", 17),
}

type Reading = MarketResponse[MacroSeries]


def _series(
    code: str,
    data: Observations,
    release: date | None,
    release_note: str | None,
    note: str | None = None,
) -> MacroSeries:
    spec = SERIES[code]
    actual = (p for p in reversed(data.points) if p.v is not None)
    last = next(actual)
    previous = next(actual, None)
    assert last.v is not None
    change = None
    if previous and previous.v is not None:
        change = round(last.v - previous.v, 10)
    if data.asOf < data.points[-1].t:
        note = f"{note or ''} No reading for {data.points[-1].t}.".strip()
    return MacroSeries(
        id=code,
        title=spec.title,
        unit=spec.unit,
        frequency=spec.frequency,
        source=data.source,
        asOf=data.asOf,
        points=data.points,
        value=last.v,
        change=change,
        previousAsOf=previous.t if previous else None,
        nextRelease=release,
        releaseNote=release_note,
        note=note,
    )


def _spread(two: Reading, ten: Reading) -> Reading:
    if two.asOf != ten.asOf:
        raise SourceError("Meridian", "No 2Y and 10Y readings for the same date.", 404)
    short = {p.t: p.v for p in two.data.points}
    long = {p.t: p.v for p in ten.data.points}
    points = []
    for day in sorted(short.keys() | long.keys()):
        a, b = short.get(day), long.get(day)
        value = round(b - a, 10) if a is not None and b is not None else None
        points.append(MacroPoint(t=day, v=value))
    source = " + ".join(dict.fromkeys((ten.source, two.source)))
    data = observations(source, points)
    return MarketResponse[MacroSeries](
        data=_series("T10Y2Y", data, ten.data.nextRelease, ten.data.releaseNote),
        asOf=data.asOf,
        source=source,
        expiresAt=min(two.expiresAt, ten.expiresAt),
        stale=two.stale or ten.stale,
        refreshing=two.refreshing or ten.refreshing,
        reason=two.reason or ten.reason,
    )


class Macro:
    def __init__(
        self,
        path: Path,
        provider: MacroProvider,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.provider = provider
        self.now = now
        # A cold dashboard shares one queue for observations and calendars.
        # Leave seven seconds of the proxy deadline for the Treasury fallback.
        self.fred = Limit("FRED", 0.5, now, timeout=12)
        # The ECB CSV runs alongside FRED and needs no fallback window.
        self.ecb = Limit("ECB", 1, now, timeout=12)
        self.treasury = Limit("U.S. Treasury", 1, now)
        self.data = Cache(path, MarketResponse[Observations], now)
        self.calendars = Cache(path, MarketResponse[ReleaseCalendar], now)
        self.rates = Cache(path, MarketResponse[TreasuryRates], now)

    async def schedule(self) -> None:
        while True:
            try:
                await self.dashboard(True)
            except Exception as exc:  # noqa: BLE001 - keep the next refresh scheduled
                # Exception text may include a provider URL and key.
                logging.getLogger(__name__).warning(
                    "Scheduled macro refresh failed: %s", type(exc).__name__
                )
            await asyncio.sleep(TTL)

    async def _treasury(self, wait: bool) -> MarketResponse[TreasuryRates]:
        return await self.rates.get(
            "macro:treasury",
            TTL,
            lambda: self.treasury.call(
                lambda: self.provider.treasury(self.now().date())
            ),
            wait,
        )

    async def _observations(
        self, code: str, wait: bool
    ) -> tuple[MarketResponse[Observations], str | None]:
        limit = self.ecb if code == "ECBDFR" else self.fred
        primary = None
        try:
            primary = await self.data.get(
                f"macro:{code}",
                TTL,
                lambda: limit.call(
                    lambda: self.provider.observations(code, self.now().date())
                ),
                wait,
            )
            if not primary.stale or primary.refreshing or code not in ("DGS2", "DGS10"):
                return primary, None
        except SourceError as exc:
            if code not in ("DGS2", "DGS10"):
                raise
            problem = exc
        try:
            backup = await self._treasury(wait)
            tenor = "2Y" if code == "DGS2" else "10Y"
            data = observations(
                backup.source,
                (
                    MacroPoint(t=t, v=row[tenor])
                    for t, row in sorted(backup.data.rates.items())
                ),
            )
        except SourceError as exc:
            if primary:
                return primary, None
            raise problem from exc
        if primary and primary.data.asOf > data.asOf:
            return primary, None
        return MarketResponse[Observations](
            data=data,
            source=data.source,
            asOf=data.asOf,
            expiresAt=backup.expiresAt,
            stale=backup.stale,
            refreshing=backup.refreshing,
            reason=backup.reason,
        ), "FRED unavailable · Treasury fallback."

    async def releases(
        self, release: int, wait: bool
    ) -> MarketResponse[ReleaseCalendar]:
        return await self.calendars.get(
            f"macro:release:{release}",
            TTL,
            lambda: self.fred.call(lambda: self.provider.releases(release, self.now())),
            wait,
        )

    async def _release(
        self, code: str, wait: bool
    ) -> tuple[date | None, str | None, datetime, bool]:
        now = self.now()
        zone = ZoneInfo(
            {"ECBDFR": "Europe/Berlin", "DFEDTARU": "America/New_York"}.get(
                code, "America/Chicago"
            )
        )
        today = now.astimezone(zone).date()
        expiry = datetime.combine(today + timedelta(days=1), time.min, zone)
        release = SERIES[code].release
        refreshing = False
        note = None
        if release is None:
            dates = DECISIONS[code]
        else:
            try:
                calendar = await self.releases(release, wait)
            except SourceError:
                return (
                    None,
                    "FRED calendar unavailable.",
                    now + timedelta(minutes=1),
                    False,
                )
            dates = calendar.data.dates
            refreshing = calendar.refreshing
            if calendar.stale:
                note = f"FRED calendar stale since {calendar.expiresAt:%d %b %Y %H:%M} UTC."
                expiry = min(expiry, now + timedelta(minutes=1))
            else:
                expiry = min(expiry, calendar.expiresAt)
        scheduled = next((day for day in dates if day > today), None)
        if scheduled is None and not note:
            note = "No future date published."
        if today in dates:
            note = f"Scheduled today ({today:%d %b}, {now.astimezone(zone):%Z}). {note or ''}".strip()
        return scheduled, note, expiry, refreshing

    async def series(self, code: str, wait: bool = False) -> Reading:
        if code == "T10Y2Y":
            two, ten = await asyncio.gather(
                self.series("DGS2", wait), self.series("DGS10", wait)
            )
            return _spread(two, ten)
        (raw, note), (release, info, expiry, updating) = await asyncio.gather(
            self._observations(code, wait), self._release(code, wait)
        )
        return MarketResponse[MacroSeries](
            data=_series(code, raw.data, release, info, note),
            source=raw.source,
            asOf=raw.asOf,
            expiresAt=min(raw.expiresAt, expiry),
            stale=raw.stale,
            refreshing=raw.refreshing or updating,
            reason=raw.reason,
        )

    async def _curve(self, wait: bool) -> MarketResponse[YieldCurve] | Failure:
        try:
            raw = await self._treasury(wait)
        except SourceError as exc:
            return failure(exc)
        rates = raw.data.rates[raw.data.asOf]
        return MarketResponse[YieldCurve](
            data=YieldCurve(points=[YieldPoint(tenor=t, v=rates[t]) for t in TENORS]),
            **raw.model_dump(exclude={"data"}),
        )

    async def dashboard(self, wait: bool = False) -> MarketResponse[MacroDashboard]:
        # A refresh can finish mid-response. Derive the spread from the exact
        # two observations being shown, even when the cache is changing.
        readings = {
            code: asyncio.create_task(self.series(code, wait))
            for code in SERIES
            if code != "T10Y2Y"
        }

        async def row(code: str) -> Reading | MacroFailure:
            try:
                if code == "T10Y2Y":
                    return _spread(await readings["DGS2"], await readings["DGS10"])
                return await readings[code]
            except SourceError as exc:
                return MacroFailure(
                    id=code, title=SERIES[code].title, **failure(exc).model_dump()
                )

        rows, curve = await asyncio.gather(
            asyncio.gather(*(row(code) for code in SERIES)), self._curve(wait)
        )
        now = self.now()
        available = [
            item for item in [*rows, curve] if isinstance(item, MarketResponse)
        ]
        stale = any(item.stale for item in available)
        retry = now + timedelta(minutes=1)
        expiry = min(
            (item.expiresAt for item in available if not item.stale), default=retry
        )
        if stale or len(available) != len(rows) + 1:
            expiry = min(expiry, retry)
        return MarketResponse[MacroDashboard](
            data=MacroDashboard(series=rows, curve=curve),
            source="Meridian · assembled",
            asOf=now,
            stale=stale,
            expiresAt=expiry,
            refreshing=any(item.refreshing for item in available),
        )
