import asyncio
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from pydantic import TypeAdapter

from .macro import DECISIONS, SERIES, TTL, Macro
from .models import CalendarSnapshot, MarketResponse, ReleaseSchedule
from .providers import SourceError
from .screener import UNIVERSE

CHECKED = date(2026, 12, 28)
BLS = TypeAdapter(dict[str, list[date]]).validate_json(
    Path(__file__).with_name("bls.json").read_bytes()
)
NEW_YORK = ZoneInfo("America/New_York")
BERLIN = ZoneInfo("Europe/Berlin")
BLS_TIME = time(8, 30)


def _coverage_end(dates: list[date], published: list[date]) -> datetime | None:
    if not dates:
        return None
    last = dates[-1]
    if last in published:
        return datetime.combine(last, BLS_TIME, NEW_YORK) + timedelta(minutes=1)
    return datetime.combine(last + timedelta(days=1), time.min, BERLIN)


async def calendar(macro: Macro | None, wait: bool) -> MarketResponse[CalendarSnapshot]:
    now = macro.now() if macro else datetime.now(UTC)
    due = [now + timedelta(seconds=TTL)]
    refreshing = False

    async def statistics(code: str, title: str) -> ReleaseSchedule:
        nonlocal refreshing
        published = BLS[code]
        dates = published
        source = "BLS · curated"
        checked = CHECKED
        stale = note = None
        release = SERIES[code].release
        if macro and release is not None:
            try:
                reading = await macro.releases(release, wait)
            except SourceError as exc:
                note = f"FRED unavailable. {exc.message}"
                due.append(now + timedelta(seconds=max(60, exc.retry_after or 0)))
            else:
                refreshing |= reading.refreshing
                if reading.stale:
                    due.append(now + timedelta(minutes=1))
                else:
                    due.append(reading.expiresAt)
                end = _coverage_end(reading.data.dates, published)
                if end and end > now:
                    due.append(end.astimezone(UTC))
                    dates = reading.data.dates
                    checked = reading.asOf
                    source = (
                        "FRED · BLS times" if set(dates) & set(published) else "FRED"
                    )
                    stale = reading.expiresAt if reading.stale else None
                    note = reading.reason
                elif reading.stale:
                    note = f"FRED: {reading.reason or 'Refresh unavailable.'}"
        return ReleaseSchedule(
            title=title,
            zone="America/New_York",
            # FRED publishes dates. Only BLS supplies the corresponding time.
            dates=[
                datetime.combine(day, BLS_TIME, NEW_YORK) if day in published else day
                for day in dates
            ],
            source=source,
            asOf=checked,
            staleSince=stale,
            note=note,
        )

    cpi, jobs = await asyncio.gather(
        statistics("CPIAUCNS", "US CPI"),
        statistics("PAYEMS", "US employment situation"),
    )
    schedules = [
        ReleaseSchedule(
            title="Fed rate decision",
            zone="America/New_York",
            dates=[
                datetime.combine(d, time(14), NEW_YORK) for d in DECISIONS["DFEDTARU"]
            ],
            source="Federal Reserve · curated",
            asOf=CHECKED,
        ),
        ReleaseSchedule(
            title="ECB rate decision",
            zone="Europe/Berlin",
            dates=[
                datetime.combine(d, time(14, 15), BERLIN) for d in DECISIONS["ECBDFR"]
            ],
            source="ECB · curated",
            asOf=CHECKED,
        ),
        cpi,
        jobs,
    ]
    return MarketResponse[CalendarSnapshot](
        data=CalendarSnapshot(universe=list(UNIVERSE), schedules=schedules),
        source="Meridian · assembled",
        asOf=now,
        expiresAt=min(due),
        stale=any(s.staleSince for s in schedules),
        refreshing=refreshing,
    )
