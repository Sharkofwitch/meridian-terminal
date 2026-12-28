import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from meridian.fundamentals import Fundamentals
from meridian.main import app
from meridian.models import Filings, MarketResponse, Quote, Statement, TickerIndex
from meridian.providers import SourceError

KEY = {"X-Meridian-Key": "test-secret"}


def test_fundamentals_contract_and_local_coverage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    with TestClient(app) as client:
        paths = client.get("/openapi.json", headers=KEY).json()["paths"]
        responses = paths["/fundamentals/{symbol}"]["get"]["responses"]
        assert {"200", "404", "422", "429", "502", "503", "504"} <= responses.keys()
        assert client.get("/fundamentals/!bad", headers=KEY).status_code == 422
        for symbol in ("SAP.DE", "%5EGSPC", "EURUSD%3DX"):
            result = client.get(f"/fundamentals/{symbol}", headers=KEY)
            assert result.status_code == 404
            assert "EDGAR coverage" in result.json()["error"]["message"]
        result = client.get("/fundamentals/aapl", headers=KEY)
        assert result.status_code == 503
        assert result.json()["error"]["code"] == "not_configured"
        assert "SEC_USER_AGENT" in result.json()["error"]["message"]
        assert result.json()["source"] == "SEC EDGAR" and result.json()["asOf"]
        assert client.get("/health").is_success


class Issuers:
    name = "Test EDGAR"
    now = datetime(2026, 3, 10, tzinfo=UTC)
    lookups = 0
    reads = 0
    offline = False
    multiple_listings = False

    def tickers(self) -> TickerIndex:
        self.lookups += 1
        if self.offline:
            raise SourceError(self.name, "Rate limited.", 429, 60)
        tickers = {"TEST": 1}
        if self.multiple_listings:
            tickers["TEST-B"] = 1
        return TickerIndex(source=self.name, asOf=self.now, byTicker=tickers)

    def facts(self, cik: int) -> Filings:
        self.reads += 1
        assert cik == 1
        statement = Statement(
            fy=2025,
            period="FY",
            start=date(2025, 1, 1),
            end=date(2025, 12, 31),
            filed=date(2026, 2, 1),
            accession="0000000001-26-000001",
            revenue=120,
            eps=4,
            shares=5,
            operatingCashFlow=45,
            capex=25,
        )
        return Filings(
            cik="0000000001",
            name="Test issuer",
            source=self.name,
            asOf=statement.filed,
            annual=[statement],
            quarterly=[],
            splitPeriodEnds=[],
        )


def snapshot(
    now: datetime, price: float, currency: str = "USD"
) -> MarketResponse[Quote]:
    return MarketResponse[Quote](
        source="Quotes",
        asOf=now,
        stale=False,
        expiresAt=now + timedelta(minutes=1),
        data=Quote(
            symbol="TEST",
            source="Quotes",
            currency=currency,
            price=price,
            asOf=now,
            delay="Delayed",
            change=None,
            changePct=None,
        ),
    )


@pytest.mark.parametrize("multiple", [True, False])
def test_unmatched_share_price_only_disables_valuation(
    tmp_path: Path, multiple: bool
) -> None:
    provider = Issuers()
    provider.multiple_listings = multiple

    async def quote(symbol: str, wait: bool) -> MarketResponse[Quote]:
        assert not multiple
        return snapshot(provider.now, 40, "EUR")

    async def exercise() -> None:
        service = Fundamentals(
            tmp_path / "cache.sqlite", provider, quote, lambda: provider.now
        )
        facts = (await service.get("TEST")).data
        assert ("Multiple listings" if multiple else "USD") in (
            facts.valuationNote or ""
        )
        assert facts.ratios["P/E"].value is None and facts.ratios["FCF"].value == 20
        if multiple:
            second = (await service.get("TEST-B")).data
            assert second.symbol == "TEST-B" and second.annual == facts.annual
            assert provider.reads == 1

    asyncio.run(exercise())


def test_quote_refresh_timeout_keeps_a_dated_stale_valuation(tmp_path: Path) -> None:
    provider = Issuers()
    old = snapshot(provider.now - timedelta(days=1), 40)
    old.stale = old.refreshing = True
    old.reason = "Refreshing."

    async def quote(symbol: str, wait: bool) -> MarketResponse[Quote]:
        if wait:
            raise TimeoutError
        return old

    async def exercise() -> None:
        service = Fundamentals(
            tmp_path / "cache.sqlite", provider, quote, lambda: provider.now
        )
        result = await service.get("TEST")
        assert not result.stale and result.data.ratios["P/E"].value == 10
        assert (
            result.data.quote
            and result.data.quote.stale
            and result.data.quote.asOf == old.asOf
        )
        assert result.expiresAt == provider.now + timedelta(minutes=1)

    asyncio.run(exercise())


def test_filing_ttl_independent_price_and_offline_recovery(tmp_path: Path) -> None:
    async def exercise() -> None:
        provider = Issuers()
        price: float | None = 40

        async def quote(symbol: str, wait: bool) -> MarketResponse[Quote]:
            if price is None:
                raise SourceError("Quotes", "Offline")
            return snapshot(provider.now, price)

        path = tmp_path / "cache.sqlite"
        service = Fundamentals(path, provider, quote, lambda: provider.now)
        results = await asyncio.gather(*(service.get("TEST") for _ in range(5)))
        assert all(r.data.ratios["P/E"].value == 10 for r in results)
        first = results[0]
        assert first.asOf == first.data.asOf == date(2026, 2, 1)
        assert first.data.quote and first.data.quote.asOf == provider.now
        assert first.expiresAt == provider.now + timedelta(minutes=1)
        assert provider.lookups == provider.reads == 1
        price = 44
        provider.now += timedelta(minutes=1)
        service = Fundamentals(path, provider, quote, lambda: provider.now)
        assert (await service.get("TEST")).data.ratios["P/E"].value == 11
        price = None
        provider.now += timedelta(minutes=1)
        result = await service.get("TEST")
        assert not result.stale and result.data.valuationNote and not result.data.quote
        assert result.data.ratios["P/E"].value is None
        assert result.data.ratios["FCF"].value == 20
        with pytest.raises(SourceError) as missing:
            await service.get("MISS")
        assert missing.value.status == 404 and provider.lookups == provider.reads == 1

        provider.offline = True
        provider.now += timedelta(hours=24)
        stale = await service.get("TEST")
        assert stale.stale and stale.refreshing and stale.asOf == first.asOf
        failed = await service.get("TEST", True)
        assert failed.stale and not failed.refreshing and failed.reason
        assert failed.data.annual == first.data.annual
        provider.offline = False
        provider.now += timedelta(seconds=61)
        assert not (await service.get("TEST", True)).stale

    asyncio.run(exercise())
