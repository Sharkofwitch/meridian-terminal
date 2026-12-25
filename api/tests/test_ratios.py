from datetime import date

import pytest

from meridian.models import Statement
from meridian.ratios import ratios


def year(year: int) -> Statement:
    return Statement(
        fy=year,
        period="FY",
        start=date(year, 1, 1),
        end=date(year, 12, 31),
        filed=date(year + 1, 2, 1),
        accession=f"0000000001-{year % 100 + 1:02}-000001",
        revenue=200,
        grossProfit=80,
        operatingIncome=40,
        pretaxIncome=30,
        tax=6,
        netIncome=24,
        eps=2.4,
        shares=10,
        debt=35,
        cash=5,
        equity=90,
        depreciation=10,
        operatingCashFlow=45,
        capex=15,
    )


annual = [year(y) for y in range(2025, 2019, -1)]
annual[1] = annual[1].model_copy(update={"debt": 25, "cash": 15, "equity": 70})
annual[-1] = annual[-1].model_copy(update={"revenue": 100, "eps": 1.8})


@pytest.mark.parametrize(
    ("name", "expected", "unit"),
    [
        ("P/E", 12.5, "×"),
        ("P/S", 1.5, "×"),
        ("EV/EBITDA", 6.6, "×"),
        ("Gross margin", 40, "%"),
        ("Operating margin", 20, "%"),
        ("Net margin", 12, "%"),
        ("FCF", 30, "USD"),
        ("FCF yield", 10, "%"),
        ("Net debt/EBITDA", 0.6, "×"),
        ("ROE", 30, "%"),
        ("ROIC", 32, "%"),
        ("Revenue CAGR", 14.8698355, "%"),
        ("EPS CAGR", 5.9223841, "%"),
    ],
)
def test_fiscal_year_ratios(name: str, expected: float, unit: str) -> None:
    metric = ratios(annual, 30)[name]
    assert metric.value == pytest.approx(expected)
    assert metric.unit == unit and metric.formula and not metric.reason


@pytest.mark.parametrize(
    ("changes", "missing"),
    [
        ({"eps": -1}, ["P/E", "EPS CAGR"]),
        ({"shares": None}, ["P/S", "EV/EBITDA", "FCF yield"]),
        ({"capex": None}, ["FCF", "FCF yield"]),
        ({"operatingIncome": -10}, ["EV/EBITDA", "Net debt/EBITDA"]),
        ({"equity": -100}, ["ROE", "ROIC"]),
        ({"pretaxIncome": 0}, ["ROIC"]),
        ({"debt": None}, ["EV/EBITDA", "Net debt/EBITDA", "ROIC"]),
        ({"revenue": 0}, ["P/S", "Gross margin", "Revenue CAGR"]),
    ],
)
def test_unavailable_is_explained(
    changes: dict[str, int | None], missing: list[str]
) -> None:
    result = ratios([annual[0].model_copy(update=changes), *annual[1:]], 30)
    for key in missing:
        assert result[key].value is None and result[key].reason and result[key].formula


def test_no_price_or_comparables_still_has_cash_flows_and_margins() -> None:
    result = ratios([annual[0], *annual[2:]], None)
    for key in (
        "P/E",
        "P/S",
        "EV/EBITDA",
        "FCF yield",
        "ROE",
        "ROIC",
        "Revenue CAGR",
        "EPS CAGR",
    ):
        assert result[key].value is None and result[key].reason
    assert result["FCF"].value == 30 and result["Gross margin"].value == 40
    assert result["Net debt/EBITDA"].value == 0.6


def test_zero_and_negative_results_are_meaningful() -> None:
    latest = annual[0].model_copy(update={"debt": 0, "capex": 50, "netIncome": 0})
    result = ratios([latest, *annual[1:]], 30)
    assert result["FCF"].value == -5
    assert result["Net margin"].value == 0
    assert result["Net debt/EBITDA"].value == -0.1


def test_do_not_compare_eps_across_a_split_on_as_filed_basis() -> None:
    result = ratios(annual, 30, [date(2024, 6, 30)])
    assert result["EPS CAGR"].value is None and "split" in (
        result["EPS CAGR"].reason or ""
    )
    assert result["Revenue CAGR"].value and result["P/E"].value == 12.5


def test_split_after_year_end_precludes_using_current_prices() -> None:
    result = ratios(annual, 30, [date(2026, 1, 15)])
    for metric in ("P/E", "P/S", "EV/EBITDA", "FCF yield"):
        assert result[metric].value is None and "split" in (result[metric].reason or "")
    assert result["Net margin"].value == 12
    assert result["EPS CAGR"].value == pytest.approx(5.9223841)


def test_post_year_end_split_does_not_hide_an_earlier_split() -> None:
    result = ratios(annual, 30, [date(2021, 7, 19), date(2026, 1, 15)])
    assert result["P/E"].value is None and result["EPS CAGR"].value is None
    assert result["Revenue CAGR"].value == pytest.approx(14.8698355)
