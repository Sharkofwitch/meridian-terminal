from collections.abc import Sequence
from datetime import date
from itertools import pairwise
from math import isfinite

from .models import Ratio, RatioUnit, Statement

type Amount = float | None


def _difference(a: Amount, b: Amount) -> Amount:
    return a - b if a is not None and b is not None else None


def _average(a: Amount, b: Amount) -> Amount:
    if a is None or b is None or min(a, b) <= 0:
        return None
    return (a + b) / 2


def _capital(s: Statement) -> Amount:
    net = _difference(s.debt, s.cash)
    return s.equity + net if s.equity is not None and net is not None else None


def _divide(a: Amount, b: Amount) -> Amount:
    if a is None or b is None or b <= 0:
        return None
    return a / b


def _growth(latest: Amount, base: Amount) -> Amount:
    change = _divide(latest, base)
    return change**0.2 - 1 if change is not None and change > 0 else None


def market_cap(fy: Statement, price: Amount) -> Amount:
    return price * fy.shares if price and fy.shares and fy.shares > 0 else None


def ratios(
    annual: list[Statement], price: Amount, splits: Sequence[date] = ()
) -> dict[str, Ratio]:
    """Newest FY first. Inputs are in dollars, shares and dollars per share."""
    if not annual:
        return {}
    fy = annual[0]
    consecutive = 1
    for new, old in pairwise(annual):
        if new.fy != old.fy + 1 or (new.start - old.end).days != 1:
            break
        consecutive += 1
    prior = annual[1] if consecutive >= 2 else None
    base = annual[5] if consecutive >= 6 else None

    split_note = None
    if any(split > fy.end for split in splits):
        price = None
        split_note = "A stock split after year-end changed the price basis."
    cap = market_cap(fy, price)
    net = _difference(fy.debt, fy.cash)
    ev = cap + net if cap is not None and net is not None else None
    ebitda = None
    if fy.operatingIncome is not None and fy.depreciation is not None:
        ebitda = fy.operatingIncome + fy.depreciation
    fcf = _difference(fy.operatingCashFlow, fy.capex)
    tax_rate = _divide(fy.tax, fy.pretaxIncome)
    nopat = None
    if fy.operatingIncome is not None and tax_rate is not None:
        nopat = fy.operatingIncome * (1 - tax_rate)
    equity = _average(fy.equity, prior.equity) if prior else None
    capital = _average(_capital(fy), _capital(prior)) if prior else None

    result: dict[str, Ratio] = {}

    def add(
        name: str, unit: RatioUnit, value: Amount, formula: str, reason: str
    ) -> None:
        if value is not None and unit == "%":
            value *= 100
        if value is not None and not isfinite(value):
            value = None
        result[name] = Ratio(
            unit=unit,
            value=value,
            formula=formula,
            reason=reason if value is None else None,
        )

    market = "Market cap = price × FY-end shares."
    multiple = "EBITDA = operating income + D&A."
    add(
        "P/E",
        "×",
        _divide(price, fy.eps),
        "Price ÷ diluted EPS.",
        split_note or "Requires a USD price and positive diluted EPS.",
    )
    add(
        "P/S",
        "×",
        _divide(cap, fy.revenue),
        f"Market cap ÷ revenue. {market}",
        split_note or "Requires a USD price, FY-end shares and positive revenue.",
    )
    add(
        "EV/EBITDA",
        "×",
        _divide(ev, ebitda),
        f"(Market cap + debt − cash) ÷ EBITDA. {market} {multiple}",
        split_note or "Requires market cap, debt, cash and positive EBITDA.",
    )
    add(
        "Gross margin",
        "%",
        _divide(fy.grossProfit, fy.revenue),
        "Gross profit ÷ revenue.",
        "Requires gross profit and positive revenue.",
    )
    add(
        "Operating margin",
        "%",
        _divide(fy.operatingIncome, fy.revenue),
        "Operating income ÷ revenue.",
        "Requires operating income and positive revenue.",
    )
    add(
        "Net margin",
        "%",
        _divide(fy.netIncome, fy.revenue),
        "Net income ÷ revenue.",
        "Requires net income and positive revenue.",
    )
    add(
        "FCF",
        "USD",
        fcf,
        "Operating cash flow − capital expenditures.",
        "Requires operating cash flow and capital expenditures.",
    )
    add(
        "FCF yield",
        "%",
        _divide(fcf, cap),
        f"FCF ÷ market cap. {market}",
        split_note or "Requires FCF, a USD price and FY-end shares.",
    )
    add(
        "Net debt/EBITDA",
        "×",
        _divide(net, ebitda),
        f"(Debt − cash) ÷ EBITDA. {multiple}",
        "Requires debt, cash and positive EBITDA.",
    )
    add(
        "ROE",
        "%",
        _divide(fy.netIncome, equity),
        "Net income ÷ average of opening and closing equity.",
        "Requires net income and two positive consecutive equity balances.",
    )
    add(
        "ROIC",
        "%",
        _divide(nopat, capital),
        "Operating income × (1 − tax ÷ pretax income) ÷ average opening and closing "
        "invested capital. Invested capital = equity + debt − cash.",
        "Requires tax, operating income, positive pretax income and two positive capital balances.",
    )
    for label, item, value, start in (
        ("Revenue", "revenue", fy.revenue, base.revenue if base else None),
        ("EPS", "diluted EPS", fy.eps, base.eps if base else None),
    ):
        mixed = (
            label == "EPS"
            and base is not None
            and any(base.end < split <= fy.end for split in splits)
        )
        add(
            f"{label} CAGR",
            "%",
            None if mixed else _growth(value, start),
            f"(Latest {item} ÷ {item} five years earlier) ^ (1/5) − 1.",
            "A stock split makes the as-filed EPS figures incomparable."
            if mixed
            else f"Requires six consecutive fiscal years with positive {item} at both ends.",
        )
    return result
