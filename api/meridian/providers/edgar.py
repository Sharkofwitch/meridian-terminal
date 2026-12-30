import gzip
import json
import os
import re
from collections import Counter, defaultdict
from datetime import UTC, date, datetime, timedelta
from typing import Any, get_args
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from pydantic import BaseModel, Field, FiniteFloat

from ..models import (
    FILING_LIMIT,
    Filing,
    FilingDocument,
    FilingForm,
    Filings,
    Statement,
    Submissions,
    TickerIndex,
)
from . import SourceError
from .filing_text import DOCUMENT_BYTES, reading_blocks

SOURCE = "SEC EDGAR"
TICKERS = "https://www.sec.gov/files/company_tickers.json"
FACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK{:010d}.json"
SUBMISSIONS = "https://data.sec.gov/submissions/CIK{:010d}.json"
ARCHIVE = "https://www.sec.gov/Archives/edgar/data/"


class _NoRedirect(HTTPRedirectHandler):
    # Never send the SEC contact to another site or bypass the shared budget.
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


urlopen = build_opener(_NoRedirect).open


def parse_tickers(data: object) -> TickerIndex:
    if not isinstance(data, dict):
        raise TypeError("Invalid ticker index")
    tickers: dict[str, int] = {}
    for row in data.values():
        if not isinstance(row, dict):
            raise TypeError("Invalid ticker entry")
        symbol, cik = row.get("ticker"), row.get("cik_str")
        if (
            not isinstance(symbol, str)
            or not symbol
            or symbol in tickers
            or type(cik) is not int
            or not 0 < cik < 10**10
        ):
            raise ValueError("Invalid ticker or CIK")
        tickers[symbol] = cik
    return TickerIndex(byTicker=tickers, source=SOURCE, asOf=datetime.now(UTC))


class _Fact(BaseModel):
    tag: str
    start: date | None = None
    end: date
    filed: date
    accn: str
    fy: int
    val: FiniteFloat = Field(strict=True)


_FLOWS = {
    "revenue": (
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        "Revenues",
        "SalesRevenueNet",
    ),
    "grossProfit": ("GrossProfit",),
    "operatingIncome": ("OperatingIncomeLoss",),
    "pretaxIncome": (
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
    ),
    "tax": ("IncomeTaxExpenseBenefit",),
    "netIncome": ("NetIncomeLoss",),
    "eps": ("EarningsPerShareDiluted",),
    "operatingCashFlow": ("NetCashProvidedByUsedInOperatingActivities",),
    "depreciation": (
        "DepreciationDepletionAndAmortization",
        "DepreciationAndAmortization",
    ),
    "tangible": ("Depreciation",),
    "intangible": ("AmortizationOfIntangibleAssets",),
    "capex": (
        "PaymentsToAcquirePropertyPlantAndEquipment",
        "PaymentsToAcquireProductiveAssets",
    ),
    "investingCashFlow": ("NetCashProvidedByUsedInInvestingActivities",),
    "financingCashFlow": ("NetCashProvidedByUsedInFinancingActivities",),
}
_BALANCES = {
    "cash": ("CashAndCashEquivalentsAtCarryingValue",),
    "assets": ("Assets",),
    "liabilities": ("Liabilities",),
    "equity": ("StockholdersEquity",),
    "shares": ("CommonStockSharesOutstanding",),
    "issued": ("CommonStockSharesIssued",),
    "treasury": ("TreasuryStockCommonShares",),
    "current": ("DebtCurrent",),
    "due": ("LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"),
    "long": ("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations"),
    "short": ("ShortTermBorrowings",),
    "paper": ("CommercialPaper",),
    "other": ("OtherShortTermBorrowings",),
}
_UNITS = {
    "eps": "USD/shares",
    "shares": "shares",
    "issued": "shares",
    "treasury": "shares",
}
_PERIODS = {"Q1": 1, "Q2": 2, "Q3": 3, "FY": 4}


type _Group = dict[tuple[str, date | None, date], _Fact]


def _periods(taxonomy: dict[str, Any]) -> dict[tuple[int, int], _Group]:
    # fy/fp describe the document, including its comparative columns. Keep
    # current-period observations only, replacing amended cells individually.
    groups: dict[tuple[int, int], _Group] = defaultdict(dict)
    for name, tags in (_FLOWS | _BALANCES).items():
        for tag in tags:
            if tag not in taxonomy:
                continue
            rows = taxonomy[tag]["units"].get(_UNITS.get(name, "USD"), [])
            for row in rows:
                pos = _PERIODS.get(row["fp"])
                if not pos or not row["fy"]:
                    continue
                if row["form"].removesuffix("/A") != ("10-K" if pos == 4 else "10-Q"):
                    continue
                fact = _Fact(tag=tag, **row)
                if not 0 <= (fact.filed - fact.end).days <= 180:
                    continue
                if (name in _FLOWS) != (fact.start is not None):
                    continue
                group = groups[fact.fy, pos]
                key = (name, fact.start, fact.end)
                if key not in group or fact.filed > group[key].filed:
                    group[key] = fact
    return groups


def _flows(
    group: _Group, start: date, end: date, prior: tuple[date, _Group] | None = None
) -> dict[str, float]:
    values = {}
    for (name, first, last), fact in group.items():
        if first != start or last != end:
            continue
        value = fact.val
        if prior:
            # Only subtract like-for-like YTD facts. EPS is never additive.
            previous = prior[1].get((name, first, prior[0]))
            if name == "eps" or not previous or previous.tag != fact.tag:
                continue
            value -= previous.val
        values[name] = value
    dep = values.pop("tangible", None)
    amort = values.pop("intangible", None)
    if dep is not None and amort is not None:
        values.setdefault("depreciation", dep + amort)
    return values


def _balances(group: _Group, end: date) -> dict[str, float]:
    values = {
        name: f.val
        for (name, first, last), f in group.items()
        if first is None and last == end
    }
    issued = values.pop("issued", None)
    treasury = values.pop("treasury", None)
    if issued is not None and treasury is not None and issued >= treasury:
        values.setdefault("shares", issued - treasury)

    # DebtCurrent already includes short-term borrowings and current maturities.
    current = values.pop("current", None)
    due = values.pop("due", None)
    components = values.pop("paper", 0) + values.pop("other", 0)
    short = values.pop("short", components)
    long = values.pop("long", None)
    if current is None and due is not None:
        current = due + short
    if current is not None and long is not None:
        values["debt"] = current + long
    return values


def parse_facts(cik: int, data: dict[str, Any]) -> Filings:
    if str(data["cik"]).zfill(10) != f"{cik:010d}" or not isinstance(
        data["facts"], dict
    ):
        raise ValueError("Invalid Company Facts response")
    taxonomy = data["facts"].get("us-gaap", {})
    groups = _periods(taxonomy)
    annual: list[Statement] = []
    quarterly: list[Statement] = []
    totals: dict[tuple[int, int, date], tuple[date, _Group]] = {}
    for (fy, pos), group in sorted(groups.items()):
        # Match fiscal durations, including 52/53-week calendars, not CY frames.
        spans = Counter(
            (start, end)
            for _, start, end in group
            if start
            and (
                abs((end - start).days + 1 - 91 * pos) <= 16
                or (pos in (2, 3) and 74 <= (end - start).days <= 106)
            )
        )
        if not spans:
            continue
        start, end = max(
            spans,
            key=lambda span: (span[1], (span[1] - span[0]).days > 106, spans[span]),
        )
        latest = max((f for f in group.values() if f.end == end), key=lambda f: f.filed)
        balances = _balances(group, end)
        meta = dict(
            fy=fy,
            end=end,
            filed=latest.filed,
            accession=latest.accn,
            **balances,
        )

        totals[fy, pos, start] = end, group
        if pos == 4:
            year = _flows(group, start, end)
            if year or balances:
                annual.append(
                    Statement.model_validate(
                        {**meta, "period": "FY", "start": start, **year}
                    )
                )

        previous = totals.get((fy, pos - 1, start))
        if previous and 75 <= (end - previous[0]).days <= 107:
            first = previous[0] + timedelta(days=1)
        else:
            starts = Counter(
                s for _, s, e in group if e == end and s and 74 <= (e - s).days <= 106
            )
            if not starts:
                continue
            first = starts.most_common(1)[0][0]
            previous = None
        discrete = _flows(group, first, end)
        derived = _flows(group, start, end, previous) if previous else {}
        if not (balances or discrete or derived):
            continue
        quarterly.append(
            Statement.model_validate(
                {
                    **meta,
                    "period": f"Q{pos}",
                    "start": first,
                    "derived": sorted(derived.keys() - discrete.keys()),
                    **derived,
                    **discrete,
                }
            )
        )

    if not annual and not quarterly:
        raise SourceError(
            SOURCE, "No EDGAR coverage in USD US GAAP 10-K or 10-Q statements.", 404
        )
    # Split disclosures may repeat under different dates. Never multiply them.
    splits = taxonomy.get("StockholdersEquityNoteStockSplitConversionRatio1", {}).get(
        "units", {}
    )
    return Filings(
        name=data["entityName"],
        cik=f"{cik:010d}",
        source=SOURCE,
        annual=list(reversed(annual[-6:])),
        quarterly=list(reversed(quarterly[-24:])),
        splitPeriodEnds=sorted(
            {
                date.fromisoformat(r["end"])
                for r in splits.get("pure", [])
                if r["val"] != 1 and r["form"] in ("10-K", "10-Q", "10-K/A", "10-Q/A")
            }
        ),
        asOf=max(item.filed for item in annual + quarterly),
    )


def parse_submissions(cik: int, data: dict[str, Any]) -> Submissions:
    if data["cik"] != f"{cik:010d}":
        raise ValueError("Wrong submissions issuer")
    rows = data["filings"]["recent"]
    fields = ("form", "accessionNumber", "filingDate", "reportDate", "primaryDocument")
    columns = [rows[field] for field in fields]
    accepted = rows.get("acceptanceDateTime", [""] * len(columns[0]))
    if not all(isinstance(column, list) for column in [*columns, accepted]):
        raise TypeError("Invalid submissions columns")

    candidates: list[tuple[str, Filing]] = []
    omitted = 0
    for form, accession, filed, report, document, at in zip(
        *columns, accepted, strict=True
    ):
        if form not in get_args(FilingForm):
            continue
        try:
            path = f"{ARCHIVE}{cik}/{accession.replace('-', '')}/"
            # The Form 4 stylesheet path serves the SEC's rendered HTML.
            readable = isinstance(document, str) and bool(
                re.fullmatch(
                    r"(?:[A-Za-z0-9][A-Za-z0-9._-]*\.html?|xslF345X[0-9]{2}/[A-Za-z0-9][A-Za-z0-9._-]*\.xml)",
                    document,
                    re.IGNORECASE | re.ASCII,
                )
            )
            filing = Filing(
                accession=accession,
                form=form,
                filed=date.fromisoformat(filed),
                reportDate=None if report in ("", None) else date.fromisoformat(report),
                url=path + (document if readable else f"{accession}-index.htm"),
                readable=readable,
            )
        except (ValueError, TypeError, AttributeError):
            omitted += 1
            continue
        candidates.append((at if isinstance(at, str) else "", filing))
    if omitted and not candidates:
        raise ValueError("No valid submissions")

    # Keep enough rows for every filter, even when Form 4 dominates the feed.
    candidates.sort(key=lambda pair: (pair[1].filed, pair[0]), reverse=True)
    counts: Counter[str] = Counter()
    items = []
    for _, row in candidates:
        counts[row.form] += 1
        if counts[row.form] <= FILING_LIMIT:
            items.append(row)
    return Submissions(
        name=data["name"],
        items=items,
        omitted=omitted,
        asOf=datetime.now(UTC),
        source=SOURCE,
    )


class Edgar:
    name = SOURCE

    def _download(self, url: str, limit: int) -> bytes:
        agent = os.getenv("SEC_USER_AGENT", "").strip()
        if (
            not re.fullmatch(r"[ -~]+", agent)
            or not re.search(r"\S+@\S+\.\S+", agent)
            or ".example" in agent
        ):
            raise SourceError(
                SOURCE,
                "Set SEC_USER_AGENT in .env to an app name and contact email, then restart the API.",
                code="not_configured",
            )
        request = Request(url, headers={"User-Agent": agent, "Accept-Encoding": "gzip"})
        try:
            with urlopen(request, timeout=4) as response:
                stream = (
                    gzip.GzipFile(fileobj=response)
                    if response.headers.get("Content-Encoding") == "gzip"
                    else response
                )
                content: bytes = stream.read(limit)
                return content
        except HTTPError as exc:
            if exc.code == 429:
                retry = exc.headers.get("Retry-After", "")
                delay = int(retry) if retry.isdecimal() else 60
                raise SourceError(
                    SOURCE, "EDGAR rate limit reached.", 429, delay
                ) from exc
            if exc.code in (401, 403):
                raise SourceError(
                    SOURCE, "EDGAR denied access. Check SEC_USER_AGENT.", 503, 300
                ) from exc
            if exc.code == 404 and url != TICKERS:
                if url.startswith(ARCHIVE):
                    message = "EDGAR could not find this document."
                elif url.startswith("https://data.sec.gov/submissions/"):
                    message = "No EDGAR submissions for this issuer."
                else:
                    message = "No EDGAR Company Facts for this issuer."
                raise SourceError(SOURCE, message, 404) from exc
            raise SourceError(
                SOURCE,
                f"EDGAR returned HTTP {exc.code}.",
                503 if exc.code >= 500 else 502,
            ) from exc

    def _read(self, url: str) -> dict[str, Any]:
        body = json.loads(self._download(url, 64 * 1024 * 1024))
        if not isinstance(body, dict):
            raise TypeError("Invalid EDGAR response")
        return body

    def tickers(self) -> TickerIndex:
        return parse_tickers(self._read(TICKERS))

    def facts(self, cik: int) -> Filings:
        return parse_facts(cik, self._read(FACTS.format(cik)))

    def submissions(self, cik: int) -> Submissions:
        return parse_submissions(cik, self._read(SUBMISSIONS.format(cik)))

    def document(self, filing: Filing) -> FilingDocument:
        body = self._download(filing.url, DOCUMENT_BYTES + 1)
        if re.search(
            rb"<title>\s*SEC\.gov\s*\|\s*Request Rate Threshold Exceeded",
            body[:4096],
            re.IGNORECASE,
        ):
            raise SourceError(SOURCE, "EDGAR rate limit reached.", 429, 60)
        blocks, truncated = reading_blocks(body)
        if not blocks:
            raise SourceError(
                SOURCE,
                "No readable text in this document. Open the original on EDGAR.",
                502,
            )
        return FilingDocument(
            filing=filing,
            blocks=blocks,
            truncated=truncated,
            source=SOURCE,
            asOf=datetime.now(UTC),
        )
