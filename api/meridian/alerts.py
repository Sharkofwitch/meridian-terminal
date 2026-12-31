import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from .alert_store import INTERVAL, SOURCE, AlertStore, Check, RuleState
from .cache import version
from .filings import FilingReader
from .market import Market
from .models import (
    AlertReading,
    AlertSnapshot,
    CreateAlert,
    Earnings,
    EarningsRule,
    Envelope,
    Filing,
    FilingList,
    FilingRule,
    ManageAlert,
    MarketResponse,
    Quote,
    ScreenQuote,
    ThresholdRule,
)
from .providers import SourceError

BERLIN = ZoneInfo("Europe/Berlin")


def _fresh[T](state: RuleState, result: MarketResponse[T], now: datetime) -> T:
    if result.stale or result.refreshing or result.expiresAt <= now or result.reason:
        raise SourceError(result.source, result.reason or "The reading is stale.")
    if isinstance(result.asOf, datetime) and result.asOf > now:
        raise SourceError(result.source, "The reading is in the future.")
    if isinstance(result.data, (Earnings, FilingList)):
        hours = 6 if isinstance(result.data, Earnings) else 24
        if not isinstance(result.asOf, datetime) or now - result.asOf >= timedelta(
            hours=hours
        ):
            raise SourceError(result.source, "The last retrieval is out of date.")
    if state.reading and version(result.asOf) < version(state.reading.asOf):
        raise SourceError(result.source, "The reading predates the last check.")
    return result.data


def _threshold(
    state: RuleState, rule: ThresholdRule, quote: Quote, now: datetime
) -> list[AlertReading]:
    # A newly downloaded quote can still represent a much older session.
    day = date.fromisoformat(version(quote.asOf)[:10])
    if day != now.date():
        raise SourceError(quote.source, "No reading for the current UTC day.")
    value, unit = quote.price, quote.currency
    if rule.kind == "change":
        if quote.changePct is None:
            raise SourceError(quote.source, "Previous close unavailable.")
        value, unit = quote.changePct, "%"
    elif rule.kind == "rsi":
        if not isinstance(quote, ScreenQuote) or quote.rsi is None:
            raise SourceError(quote.source, "RSI 14 unavailable.")
        value, unit = quote.rsi, ""
    elif state.reading and unit != state.reading.unit:
        raise SourceError(quote.source, "The quote unit changed. Review the rule.")

    reading = AlertReading(
        source=quote.source, asOf=quote.asOf, delay=quote.delay, value=value, unit=unit
    )
    already_reported = (
        state.latestDay == day if rule.kind == "change" else state.matched
    )
    state.reading = reading
    state.matched = (
        value >= rule.threshold
        if rule.direction == "atLeast"
        else value <= rule.threshold
    )
    if not state.matched or already_reported:
        return []
    state.latestDay = day
    return [reading]


def _earnings(
    state: RuleState, rule: EarningsRule, result: Earnings, now: datetime
) -> list[AlertReading]:
    today = now.astimezone(BERLIN).date()
    upcoming: dict[date, AlertReading] = {}
    for event in result.events:
        at = event.at
        if isinstance(at, datetime):
            # A session marker (before/after trading) has no precise deadline.
            if not event.session and at < now.replace(second=0, microsecond=0):
                continue
            day = at.astimezone(BERLIN).date()
        else:
            day = at
        if day < today:
            continue
        label = {True: "Estimated", False: "Scheduled", None: "Estimate status unknown"}
        upcoming[day] = AlertReading(
            source=result.source,
            asOf=result.asOf,
            delay="Delayed · cached 6 h",
            value=f"{day} · {label[event.estimated]}",
            unit="",
        )
    if not upcoming:
        raise SourceError(result.source, "No upcoming earnings date available.")
    state.reading = upcoming[min(upcoming)]
    state.seen = {key for key in state.seen if key >= today.isoformat()}
    window = sorted(day for day in upcoming if (day - today).days <= rule.days)
    state.matched = bool(window)
    events = [
        upcoming[day] for day in reversed(window) if day.isoformat() not in state.seen
    ]
    state.seen.update(day.isoformat() for day in window)
    return events


def _filings(
    state: RuleState, result: MarketResponse[FilingList], now: datetime
) -> list[AlertReading]:
    listing = _fresh(state, result, now)
    if listing.omitted:
        raise SourceError(result.source, "The filing list is incomplete.")
    if not listing.items:
        # A complete empty index can precede the issuer's first matching filing.
        if not state.latestDay and isinstance(result.asOf, datetime):
            state.latestDay = result.asOf.astimezone(
                ZoneInfo("America/New_York")
            ).date()
        state.hasFilingBaseline = True
        raise SourceError(result.source, "No matching filings yet.")
    latest = listing.items[0].filed
    if state.latestDay and latest < state.latestDay:
        raise SourceError(result.source, "The filing list moved backwards.")

    def reading(item: Filing) -> AlertReading:
        name = "Form 4" if item.form == "4" else item.form
        return AlertReading(
            source=result.source,
            asOf=result.asOf,
            delay="Delayed · cached 24 h",
            value=f"{name} · filed {item.filed} · {item.accession}",
            unit="",
        )

    # Remember every accession on the newest day, including those that
    # temporarily disappear from the list. Older days are already covered.
    events: list[AlertReading] = []
    seen = state.seen.copy()
    for item in reversed(listing.items):
        if (
            state.hasFilingBaseline
            and state.latestDay
            and item.filed >= state.latestDay
            and item.accession not in seen
        ):
            events.append(reading(item))
            seen.add(item.accession)
    if latest != state.latestDay:
        state.seen.clear()
    state.seen.update(item.accession for item in listing.items if item.filed == latest)
    state.latestDay = latest
    state.hasFilingBaseline = True
    state.reading = reading(listing.items[0])
    return events


class Alerts:
    def __init__(
        self,
        path: Path,
        market: Market,
        filings: FilingReader,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.store = AlertStore(path)
        self.market = market
        self.filings = filings
        self.now = now
        self.changed = asyncio.Event()

    async def snapshot(
        self, edit: CreateAlert | ManageAlert | None = None
    ) -> Envelope[AlertSnapshot]:
        data = await asyncio.to_thread(self.store.snapshot, self.now(), edit)
        if edit:
            self.changed.set()
        return Envelope(data=data, source=SOURCE, asOf=self.now(), stale=False)

    async def _evaluate(self, state: RuleState) -> list[AlertReading]:
        rule = state.rule
        if isinstance(rule, FilingRule):
            recent = await self.filings.listing(rule.symbol, rule.form, True)
            return _filings(state, recent, self.now())
        if isinstance(rule, EarningsRule):
            dates = await self.market.earnings(rule.symbol, True)
            now = self.now()
            return _earnings(state, rule, _fresh(state, dates, now), now)
        quote: Quote
        if rule.kind == "rsi":
            expiry = await asyncio.to_thread(
                self.market.screen_batch_expiry, [rule.symbol]
            )
            screen = await self.market.screen(rule.symbol, expiry, True)
            quote = _fresh(state, screen, self.now())
        else:
            price = await self.market.quote(rule.symbol, True)
            quote = _fresh(state, price, self.now())
        return _threshold(state, rule, quote, self.now())

    async def _check(self, check: Check) -> None:
        state = check.state
        events: list[AlertReading] = []
        try:
            events = await self._evaluate(state)
            state.issue = None
        except SourceError as exc:
            state.issue = f"{exc.source}: {exc.message}"
        except Exception as exc:  # noqa: BLE001 - isolate checks and omit provider details.
            logging.getLogger(__name__).warning(
                "Alert input failed: %s", type(exc).__name__
            )
            state.issue = "The local check failed."
        state.checkedAt = self.now()
        await asyncio.to_thread(self.store.record, check, events)

    async def check_due(self) -> float:
        active = await asyncio.to_thread(self.store.active)
        now = self.now()
        await asyncio.gather(
            *(
                self._check(c)
                for c in active
                if not c.state.checkedAt or c.state.checkedAt + INTERVAL <= now
            )
        )
        now = self.now()
        return min(
            (
                (c.state.checkedAt + INTERVAL - now).total_seconds()
                for c in active
                if c.state.checkedAt
            ),
            default=INTERVAL.total_seconds(),
        )

    async def schedule(self) -> None:
        while True:
            self.changed.clear()
            try:
                delay = await self.check_due()
            except Exception as exc:  # noqa: BLE001 - keep scheduling after local failures.
                logging.getLogger(__name__).warning(
                    "Alert check failed: %s", type(exc).__name__
                )
                delay = INTERVAL.total_seconds()
            with suppress(TimeoutError):
                await asyncio.wait_for(self.changed.wait(), max(1, delay))
