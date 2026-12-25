import gzip
import json
from datetime import date
from email.message import Message
from io import BytesIO
from pathlib import Path
from typing import Any, ClassVar
from urllib.error import HTTPError
from urllib.request import Request

import pytest

from meridian.providers import SourceError
from meridian.providers.edgar import Edgar, parse_facts, parse_tickers


@pytest.mark.parametrize("ticker", ["AAPL", "MSFT", "KO", "NVDA"])
def test_recorded_company_facts(ticker: str) -> None:
    # Selected, unmodified records from the SEC Company Facts feed, 2026-12-25.
    path = Path(__file__).parent / "fixtures" / "companyfacts.json"
    payload = json.loads(path.read_bytes())[ticker]
    saved = parse_facts(payload["cik"], payload)
    year = saved.annual[0]
    if ticker == "AAPL":
        fourth, third = saved.quarterly
        assert year.revenue == 478_834e6 and third.revenue == 109_417e6
        assert fourth.revenue == 114_477e6 and fourth.operatingCashFlow == 28_101e6
        assert fourth.eps is None and third.eps == 2.02
        assert fourth.derived == ["operatingCashFlow", "revenue"]
    elif ticker == "MSFT":
        assert year.depreciation == (34_300 + 4_700) * 1e6
    elif ticker == "KO":
        assert year.debt == (1_551 + 1_822 + 42_119) * 1e6
        assert year.shares == (7_040 - 2_738) * 1e6
    else:
        assert year.capex == 6_042e6
        assert saved.splitPeriodEnds == [date(2021, 7, 19), date(2024, 6, 30)]


def filing(
    fp: str, end: str, start: str | None, value: float, *, amended: bool = False
) -> dict[str, Any]:
    seq = {"Q1": "01", "Q2": "02", "Q3": "03", "FY": "04"}[fp]
    return {
        **({"start": start} if start else {}),
        "end": end,
        "val": value,
        "form": ("10-K" if fp == "FY" else "10-Q") + ("/A" if amended else ""),
        "fp": fp,
        "fy": 2025,
        "filed": {
            "Q1": "2024-12-01",
            "Q2": "2025-03-01",
            "Q3": "2025-06-01",
            "FY": "2025-09-01",
        }[fp]
        if not amended
        else "2025-09-12",
        "accn": "0000000001-25-0000" + ("05" if amended else seq),
    }


def facts(**tags: Any) -> dict[str, Any]:
    return {"cik": 1, "entityName": "Test issuer", "facts": {"us-gaap": tags}}


def concept(*rows: dict[str, Any], unit: str = "USD") -> dict[str, Any]:
    return {"units": {unit: list(rows)}}


def test_tickers_exact_keys_and_unique_issuer_identity() -> None:
    tickers = parse_tickers(
        {
            "0": {"cik_str": 1, "ticker": "TEST", "title": "Test issuer"},
            "1": {"cik_str": 2, "ticker": "TEST-B", "title": "Second issuer"},
        }
    )
    assert tickers.byTicker == {"TEST": 1, "TEST-B": 2}


@pytest.mark.parametrize("bad", [{}, [], {"0": {"ticker": "TEST", "cik_str": -1}}])
def test_malformed_ticker_file_is_not_empty_coverage(bad: object) -> None:
    with pytest.raises((ValueError, TypeError)):
        parse_tickers(bad)


def test_discrete_fiscal_quarters_amendments_and_mixed_units() -> None:
    q1, q2, q3, fy = "2024-10-31", "2025-01-31", "2025-04-30", "2025-07-31"
    start = "2024-08-01"
    rows = [
        filing("Q1", q1, start, 10),
        filing("Q2", q2, start, 25),
        filing("Q3", q3, start, 55),
        filing("FY", fy, start, 100),
    ]
    payload = facts(
        Revenues=concept(
            *rows,
            filing("FY", fy, start, 101, amended=True),
            filing("Q2", q2, "2024-11-01", 16),
            {**rows[-1], "form": "8-K", "val": 999, "filed": "2025-10-01"},
            {**rows[-1], "start": "2023-08-01", "end": "2024-07-31", "val": 97},
        ),
        Assets=concept(filing("Q2", q2, None, 123), filing("FY", fy, None, 500)),
        NetCashProvidedByUsedInOperatingActivities=concept(*rows),
        GrossProfit=concept(*rows, unit="EUR"),
        EarningsPerShareDiluted=concept(*rows, unit="USD/shares"),
        CommonStockSharesOutstanding=concept(filing("FY", fy, None, 20), unit="shares"),
        LongTermDebtCurrent=concept(filing("FY", fy, None, 10)),
        LongTermDebtNoncurrent=concept(filing("FY", fy, None, 50)),
        CommercialPaper=concept(filing("FY", fy, None, 5)),
    )
    saved = parse_facts(1, payload)
    assert saved.cik == "0000000001" and saved.asOf == date(2025, 9, 12)
    assert len(saved.annual) == 1
    latest = saved.annual[0]
    assert latest.revenue == 101 and latest.grossProfit is None
    assert latest.debt == 65 and latest.shares == 20
    assert latest.eps == 100
    assert [s.period for s in saved.quarterly] == ["Q4", "Q3", "Q2", "Q1"]
    assert [s.revenue for s in saved.quarterly] == [46, 30, 16, 10]
    assert [s.operatingCashFlow for s in saved.quarterly] == [45, 30, 15, 10]
    assert [s.assets for s in saved.quarterly] == [500, None, 123, None]
    assert [s.eps for s in saved.quarterly] == [None, None, None, 10]
    assert saved.quarterly[2].start == date(2024, 11, 1)


def test_missing_nine_month_totals_never_turn_years_into_quarters() -> None:
    annual = filing("FY", "2025-07-31", "2024-08-01", 55)
    partial = filing("Q3", "2025-04-30", "2024-08-01", 40)
    saved = parse_facts(
        1,
        facts(
            Revenues=concept(annual, partial),
            PaymentsToAcquirePropertyPlantAndEquipment=concept(annual),
            NetCashProvidedByUsedInInvestingActivities=concept(
                annual, {**partial, "start": "2024-07-20"}
            ),
        ),
    )
    q4 = saved.quarterly[0]
    assert q4.period == "Q4" and q4.revenue == 15
    assert q4.investingCashFlow is None and q4.capex is None


def test_direct_quarter_does_not_require_a_matching_ytd_total() -> None:
    q2 = filing("Q2", "2025-01-31", "2024-11-01", 16)
    saved = parse_facts(1, facts(Revenues=concept(q2)))
    assert not saved.annual
    assert [(s.period, s.revenue, s.derived) for s in saved.quarterly] == [
        ("Q2", 16, [])
    ]


def test_incompatible_flow_tags_and_consolidated_profit_are_not_substitutes() -> None:
    q3 = filing("Q3", "2025-04-30", "2024-08-01", 30)
    fy = filing("FY", "2025-07-31", "2024-08-01", 100)
    saved = parse_facts(
        1,
        facts(
            Revenues=concept(q3, fy),
            ProfitLoss=concept(fy),
            PaymentsToAcquirePropertyPlantAndEquipment=concept(q3),
            PaymentsToAcquireProductiveAssets=concept(fy),
        ),
    )
    assert saved.annual[0].netIncome is None
    assert saved.quarterly[0].revenue == 70 and saved.quarterly[0].capex is None


def test_reported_totals_win_over_components() -> None:
    fy = filing("FY", "2025-07-31", "2024-08-01", 100)
    balance = filing("FY", "2025-07-31", None, 10)
    saved = parse_facts(
        1,
        facts(
            DepreciationDepletionAndAmortization=concept(fy),
            Depreciation=concept(fy),
            AmortizationOfIntangibleAssets=concept(fy),
            CommonStockSharesOutstanding=concept(balance, unit="shares"),
            CommonStockSharesIssued=concept(balance, unit="shares"),
            TreasuryStockCommonShares=concept(balance, unit="shares"),
            DebtCurrent=concept(balance),
            LongTermDebtCurrent=concept(balance),
            LongTermDebtNoncurrent=concept(balance),
            CommercialPaper=concept(balance),
        ),
    )
    year = saved.annual[0]
    assert year.depreciation == 100 and year.shares == 10 and year.debt == 20


def test_reject_wrong_cik_and_explain_unsupported_taxonomy() -> None:
    with pytest.raises(ValueError):
        parse_facts(2, facts())
    with pytest.raises(SourceError) as problem:
        parse_facts(1, {"cik": 1, "entityName": "Test", "facts": {"ifrs-full": {}}})
    assert problem.value.status == 404


def test_unused_component_alone_cannot_create_empty_statements() -> None:
    alone = concept(filing("FY", "2025-07-31", "2024-08-01", 100))
    with pytest.raises(SourceError) as problem:
        parse_facts(1, facts(Depreciation=alone))
    assert problem.value.status == 404


def test_edgar_contact_gzip_and_padded_cik(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = "Meridian tests contact@meridian.test"
    monkeypatch.setenv("SEC_USER_AGENT", agent)
    calls = []

    class Response(BytesIO):
        headers: ClassVar = {"Content-Encoding": "gzip"}

    def request(req: Request, timeout: int) -> Response:
        assert req.get_header("User-agent") == agent and timeout == 4
        assert req.get_header("Accept-encoding") == "gzip"
        calls.append(req.full_url)
        payload = (
            {"0": {"ticker": "TEST", "cik_str": 1}}
            if len(calls) == 1
            else facts(Revenues=concept(filing("FY", "2025-07-31", "2024-08-01", 100)))
        )
        return Response(gzip.compress(json.dumps(payload).encode()))

    monkeypatch.setattr("meridian.providers.edgar.urlopen", request)
    provider = Edgar()
    result = provider.facts(provider.tickers().byTicker["TEST"])
    assert result.annual[0].revenue == 100
    assert calls == [
        "https://www.sec.gov/files/company_tickers.json",
        "https://data.sec.gov/api/xbrl/companyfacts/CIK0000000001.json",
    ]


@pytest.mark.parametrize(("http", "status"), [(404, 502), (403, 503), (429, 429)])
def test_ticker_request_failure_is_not_unknown_symbol(
    http: int, status: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SEC_USER_AGENT", "Meridian tests contact@meridian.test")

    def request(req: Request, timeout: int) -> None:
        headers = Message()
        headers["Retry-After"] = "120"
        raise HTTPError(req.full_url, http, "private details", headers, None)

    monkeypatch.setattr("meridian.providers.edgar.urlopen", request)
    with pytest.raises(SourceError) as error:
        Edgar().tickers()
    assert error.value.status == status and "private" not in error.value.message
    if http == 429:
        assert error.value.retry_after == 120
