from datetime import date, datetime
from math import nextafter
from typing import Annotated, Literal, Self

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    FiniteFloat,
    HttpUrl,
    model_validator,
)

type Timestamp = AwareDatetime | date
Symbol = Annotated[str, Field(pattern=r"^\^?[A-Z0-9][A-Z0-9.-]{0,18}(?:=[A-Z])?$")]
type Range = Literal["1d", "1w", "1m", "3m", "6m", "1y", "5y", "max"]
type ComparisonRange = Literal["1m", "3m", "1y"]
type Adjustment = Literal[
    "Split and dividend adjusted", "Intraday", "Adjustment unverified"
]
type Interval = Literal["5m", "1d"]
type Window = Literal["intraday", "2y", "10y", "max"]
type Price = Annotated[FiniteFloat, Field(gt=0)]


class Envelope[T](BaseModel):
    data: T
    asOf: Timestamp
    source: str
    stale: bool


class MarketResponse[T](Envelope[T]):
    expiresAt: AwareDatetime
    refreshing: bool = False
    reason: str | None = None

    def with_dependency[U](self, other: "MarketResponse[U]") -> Self:
        return self.model_copy(
            update={
                "expiresAt": min(other.expiresAt, self.expiresAt),
                "stale": other.stale or self.stale,
                "refreshing": other.refreshing or self.refreshing,
                "reason": self.reason or other.reason,
            }
        )


class Health(BaseModel):
    status: Literal["ok"]


class Problem(BaseModel):
    code: str
    message: str
    retryAfter: int | None = None


class Failure(BaseModel):
    error: Problem
    asOf: AwareDatetime
    source: str


class Security(BaseModel):
    symbol: Symbol
    name: str | None = None
    exchange: str | None = None


class Instrument(Security):
    currency: str = Field(min_length=1, max_length=8)
    delay: str
    source: str
    asOf: Timestamp


class Quote(Instrument):
    price: Price
    change: FiniteFloat | None
    changePct: FiniteFloat | None

    @classmethod
    def from_closes(cls, instrument: Instrument, closes: list[Price]) -> Self:
        price = closes[-1]
        previous = closes[-2] if len(closes) > 1 else None
        return cls(
            **instrument.model_dump(include=set(Instrument.model_fields)),
            price=price,
            change=price - previous if previous else None,
            changePct=100 * (price - previous) / previous if previous else None,
        )


class Bar(BaseModel):
    symbol: Symbol
    t: Timestamp
    o: Price
    h: Price
    l: Price
    c: Price
    v: int | None = Field(ge=0)

    @model_validator(mode="after")
    def valid_range(self) -> Self:
        # Adjusted OHLC products can differ by one representable float.
        if nextafter(self.l, 0) == min(self.o, self.c):
            self.l = min(self.o, self.c)
        if nextafter(self.h, float("inf")) == max(self.o, self.c):
            self.h = max(self.o, self.c)
        if self.l > min(self.o, self.c) or self.h < max(self.o, self.c):
            raise ValueError("Invalid high or low")
        return self


class History(Instrument):
    interval: Interval
    adjustment: Adjustment
    bars: list[Bar] = Field(min_length=1)
    priorCloses: list[Price] = Field(default_factory=list)
    omitted: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if any(
            bar.symbol != self.symbol
            or isinstance(bar.t, datetime) != (self.interval == "5m")
            for bar in self.bars
        ) or any(a.t >= b.t for a, b in zip(self.bars, self.bars[1:])):
            raise ValueError("Expected one symbol and strictly ordered bar times")
        return self


class SearchResults(BaseModel):
    results: list[Security]
    source: str
    asOf: AwareDatetime


class TickerIndex(BaseModel):
    byTicker: dict[str, int] = Field(min_length=1)
    source: str
    asOf: AwareDatetime


Accession = Annotated[str, Field(pattern=r"^[0-9]{10}-[0-9]{2}-[0-9]{6}$")]
FilingForm = Literal["10-K", "10-Q", "8-K", "DEF 14A", "4"]
FILING_LIMIT = 25


class Filing(BaseModel):
    accession: Accession
    form: FilingForm
    filed: date
    reportDate: date | None
    url: str = Field(
        pattern=r"^https://www\.sec\.gov/Archives/edgar/data/[0-9]{1,10}/[0-9]{18}/(?:xslF345X[0-9]{2}/)?[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$"
    )
    readable: bool


class Submissions(BaseModel):
    name: str = Field(min_length=1)
    items: list[Filing]
    omitted: int
    asOf: AwareDatetime
    source: str


class FilingList(BaseModel):
    name: str
    symbol: Symbol
    items: list[Filing] = Field(max_length=FILING_LIMIT)
    limit: int
    omitted: int


class FilingText(BaseModel):
    kind: Literal["heading", "paragraph"]
    text: str


class FilingCell(BaseModel):
    text: str
    header: bool
    colSpan: int = Field(ge=1, le=100)
    rowSpan: int = Field(ge=1, le=100)


class FilingTable(BaseModel):
    kind: Literal["table"]
    rows: list[list[FilingCell]]


class FilingDocument(BaseModel):
    filing: Filing
    blocks: list[FilingText | FilingTable] = Field(min_length=1)
    truncated: bool
    asOf: AwareDatetime
    source: str


class Statement(BaseModel):
    fy: int
    period: Literal["FY", "Q1", "Q2", "Q3", "Q4"]
    start: date
    end: date
    filed: date
    accession: Accession
    derived: list[str] = Field(default_factory=list)
    revenue: FiniteFloat | None = None
    grossProfit: FiniteFloat | None = None
    operatingIncome: FiniteFloat | None = None
    pretaxIncome: FiniteFloat | None = None
    tax: FiniteFloat | None = None
    netIncome: FiniteFloat | None = None
    eps: FiniteFloat | None = None
    cash: FiniteFloat | None = None
    assets: FiniteFloat | None = None
    liabilities: FiniteFloat | None = None
    debt: FiniteFloat | None = None
    equity: FiniteFloat | None = None
    shares: FiniteFloat | None = None
    operatingCashFlow: FiniteFloat | None = None
    depreciation: FiniteFloat | None = None
    capex: FiniteFloat | None = None
    investingCashFlow: FiniteFloat | None = None
    financingCashFlow: FiniteFloat | None = None


class Filings(BaseModel):
    cik: str = Field(pattern=r"^\d{10}$")
    name: str = Field(min_length=1)
    annual: list[Statement]
    quarterly: list[Statement]
    splitPeriodEnds: list[date]
    asOf: date
    source: str


type RatioUnit = Literal["×", "%", "USD"]


class Ratio(BaseModel):
    value: FiniteFloat | None
    unit: RatioUnit
    formula: str
    reason: str | None = None


class CompanyFacts(Filings):
    symbol: Symbol
    ratios: dict[str, Ratio]
    quote: MarketResponse[Quote] | None
    valuationNote: str | None = None


class ScreenQuote(Quote):
    low52: Price | None = None
    high52: Price | None = None
    dividendYield: FiniteFloat | None = Field(ge=0)
    fromHigh: FiniteFloat | None = Field(le=0)
    fromLow: FiniteFloat | None = Field(ge=0)
    rsi: FiniteFloat | None = Field(ge=0, le=100)
    splitsFrom: date | None
    lastSplit: date | None


class ScreenFacts(BaseModel):
    fiscalEnd: date
    marketCap: Price | None
    pe: Price | None
    netMargin: FiniteFloat | None
    revenueCagr: FiniteFloat | None
    netDebtEbitda: FiniteFloat | None
    valuationNote: str | None = None


class ScreenRow(BaseModel):
    symbol: Symbol
    market: MarketResponse[ScreenQuote] | Failure
    facts: MarketResponse[ScreenFacts] | Failure


class ScreenerSnapshot(BaseModel):
    rows: list[ScreenRow]


class IndexedClose(BaseModel):
    t: date
    close: Price
    index: Price


class IndexedHistory(BaseModel):
    currency: str
    delay: str
    adjustment: Adjustment
    omitted: int
    points: list[IndexedClose]


class ComparisonRow(ScreenRow):
    history: MarketResponse[IndexedHistory] | Failure


class ComparisonSnapshot(BaseModel):
    universe: list[Symbol]
    range: ComparisonRange
    rows: tuple[ComparisonRow, ComparisonRow]


class EarningsDate(BaseModel):
    at: Timestamp
    zone: str = Field(min_length=1, max_length=32)
    session: Literal["BMO", "AMC"] | None
    estimated: bool | None


class EpsSurprise(BaseModel):
    day: date
    surprisePct: FiniteFloat


class Earnings(BaseModel):
    symbol: Symbol
    events: list[EarningsDate]
    previous: EpsSurprise | None
    source: str
    asOf: AwareDatetime


class ReleaseSchedule(BaseModel):
    title: str
    zone: Literal["America/New_York", "Europe/Berlin"]
    dates: list[Timestamp]
    source: str
    asOf: Timestamp
    staleSince: AwareDatetime | None = None
    note: str | None = None


class CalendarSnapshot(BaseModel):
    universe: list[Symbol]
    schedules: list[ReleaseSchedule]


type PositionNumber = Annotated[FiniteFloat, Field(strict=True, ge=1e-8, le=1e12)]


class Position(BaseModel, extra="forbid"):
    symbol: Symbol
    quantity: PositionNumber
    costBasis: PositionNumber | None = None


class PositionValue(BaseModel):
    quote: MarketResponse[Quote]
    value: Price
    dayChange: FiniteFloat | None
    gain: FiniteFloat | None
    gainPct: FiniteFloat | None


class PortfolioRow(Position):
    valuation: PositionValue | Failure


class PortfolioTotal(BaseModel):
    currency: str
    value: Price
    dayChange: FiniteFloat | None
    dayChangePct: FiniteFloat | None
    stale: bool


class PortfolioSnapshot(BaseModel):
    rows: list[PortfolioRow]
    totals: list[PortfolioTotal]


class ThresholdRule(BaseModel, extra="forbid"):
    symbol: Symbol
    kind: Literal["price", "change", "rsi"]
    direction: Literal["atLeast", "atMost"]
    threshold: FiniteFloat = Field(strict=True, ge=-100, le=1e12)

    @model_validator(mode="after")
    def valid_threshold(self) -> Self:
        if self.kind == "price" and self.threshold < 1e-8:
            raise ValueError("Enter a positive price.")
        if self.kind == "rsi" and not 0 <= self.threshold <= 100:
            raise ValueError("RSI ranges from 0 to 100.")
        return self


class EarningsRule(BaseModel, extra="forbid"):
    symbol: Symbol
    kind: Literal["earnings"]
    days: int = Field(strict=True, ge=1, le=30)


class FilingRule(BaseModel, extra="forbid"):
    symbol: Symbol
    kind: Literal["filing"]
    form: FilingForm | None = None


AlertRule = Annotated[
    ThresholdRule | EarningsRule | FilingRule, Field(discriminator="kind")
]


class CreateAlert(BaseModel, extra="forbid"):
    action: Literal["create"]
    rule: AlertRule


class ManageAlert(BaseModel, extra="forbid"):
    action: Literal["pause", "resume", "delete"]
    id: int = Field(strict=True, gt=0, le=2**53 - 1)


class AlertReading(BaseModel):
    source: str
    asOf: Timestamp
    delay: str
    value: FiniteFloat | str
    unit: str


AlertStatus = Literal["pending", "watching", "met", "unavailable", "paused"]


class AlertRow(BaseModel):
    id: int
    rule: AlertRule
    state: AlertStatus
    checkedAt: AwareDatetime | None
    reading: AlertReading | None
    issue: str | None


class AlertEvent(BaseModel):
    id: int
    rule: AlertRule
    triggeredAt: AwareDatetime
    reading: AlertReading


class AlertSnapshot(BaseModel):
    rules: list[AlertRow]
    history: list[AlertEvent]
    limit: int
    historyLimit: int
    intervalMinutes: int


class MacroPoint(BaseModel):
    t: date
    v: FiniteFloat | None


class Observations(BaseModel):
    points: list[MacroPoint] = Field(min_length=1)
    source: str
    asOf: date

    @model_validator(mode="after")
    def ordered(self) -> Self:
        latest = next((p.t for p in reversed(self.points) if p.v is not None), None)
        if latest != self.asOf or any(
            a.t >= b.t for a, b in zip(self.points, self.points[1:])
        ):
            raise ValueError("Expected ordered dates and latest actual observation")
        return self


class ReleaseCalendar(BaseModel):
    dates: list[date]
    source: str
    asOf: AwareDatetime


class TreasuryRates(BaseModel):
    rates: dict[date, dict[str, FiniteFloat | None]]
    source: str
    asOf: date


type Frequency = Literal["daily", "monthly", "quarterly"]
type MacroUnit = Literal["%", "pp", "k jobs", "bn USD", "pts", "USD"]


class MacroSeries(Observations):
    id: str
    title: str
    frequency: Frequency
    unit: MacroUnit
    value: FiniteFloat
    change: FiniteFloat | None
    previousAsOf: date | None
    nextRelease: date | None
    releaseNote: str | None = None
    note: str | None = None


class MacroFailure(Failure):
    id: str
    title: str


class YieldPoint(BaseModel):
    tenor: str
    v: FiniteFloat | None


class YieldCurve(BaseModel):
    points: list[YieldPoint]


class MacroDashboard(BaseModel):
    series: list[MarketResponse[MacroSeries] | MacroFailure]
    curve: MarketResponse[YieldCurve] | Failure


type NewsTopic = Literal["market", "rates"]
type Tone = Literal["positive", "neutral", "negative"]


class SentimentScore(BaseModel):
    label: Tone
    score: FiniteFloat = Field(ge=0, le=1)
    model: str
    scoredAt: AwareDatetime


class Headline(BaseModel):
    id: str
    title: str = Field(min_length=1, max_length=500)
    url: HttpUrl
    publisher: str = Field(min_length=1, max_length=160)
    publishedAt: AwareDatetime
    source: str
    sentiment: SentimentScore | None = None

    @model_validator(mode="after")
    def public_link(self) -> Self:
        if self.url.username or self.url.password:
            raise ValueError("Unexpected credentials in article URL")
        return self


class RssFeed(BaseModel):
    source: str
    asOf: AwareDatetime
    headlines: list[Headline]


class FeedStatus(BaseModel):
    source: str
    asOf: AwareDatetime
    status: Literal["ok", "stale", "error"]
    reason: str | None = None
    staleSince: AwareDatetime | None = None


class HeadlineTone(BaseModel):
    status: Literal["ready", "pending", "unavailable", "off", "empty"]
    model: str | None
    reason: str | None
    positive: int
    neutral: int
    negative: int


class NewsSnapshot(BaseModel):
    symbol: Symbol | None
    topic: NewsTopic | None
    windowStart: AwareDatetime
    windowEnd: AwareDatetime
    feeds: list[FeedStatus]
    headlines: list[Headline]
    tone: HeadlineTone
