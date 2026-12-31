import asyncio
import json
import logging
import os
import sqlite3
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter, ValidationError
from starlette.exceptions import HTTPException
from starlette.responses import Response

from . import exports
from .alerts import Alerts
from .calendar import calendar
from .compare import compare
from .filings import FilingReader
from .fundamentals import Fundamentals
from .macro import SERIES, Macro
from .market import Market
from .models import (
    Accession,
    AlertSnapshot,
    CalendarSnapshot,
    CompanyFacts,
    ComparisonRange,
    ComparisonSnapshot,
    CreateAlert,
    Earnings,
    Envelope,
    Failure,
    FilingDocument,
    FilingForm,
    FilingList,
    Health,
    History,
    Interval,
    MacroDashboard,
    MacroSeries,
    ManageAlert,
    MarketResponse,
    NewsSnapshot,
    NewsTopic,
    PortfolioSnapshot,
    Quote,
    Range,
    ScreenerSnapshot,
    SearchResults,
    Symbol,
)
from .news import News
from .portfolio import portfolio
from .providers import SourceError, failure, read_or_failure
from .providers.edgar import Edgar
from .providers.finbert import MODEL, FinBERT
from .providers.macro import MacroSources
from .providers.news import GoogleRSS, YahooRSS
from .providers.stooq import Stooq
from .providers.yahoo import Yahoo
from .screener import UNIVERSE, screener
from .security import (
    COARSE_RATE_LIMIT,
    EdgeLimiter,
    authorized,
    client_address,
    cloudflare_trusted,
    unique_fields,
)
from .sentiment import Sentiment


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    directory = Path(os.getenv("DATA_DIR") or "data")
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "market.sqlite"
    app.state.market = Market(path, Yahoo(directory), Stooq())
    edgar = Edgar()
    app.state.fundamentals = Fundamentals(path, edgar, app.state.market.quote)
    app.state.filings = FilingReader(path, edgar, app.state.fundamentals)
    setting = os.getenv("SENTIMENT_MODEL", MODEL).strip()
    if setting not in (MODEL, "off"):
        logging.getLogger(__name__).warning(
            "Unsupported SENTIMENT_MODEL. Scoring disabled. Set %s or off.", MODEL
        )
    sentiment = Sentiment(path, FinBERT(directory) if setting == MODEL else None)
    app.state.news = News(path, (YahooRSS(), GoogleRSS()), sentiment)
    app.state.coarse_limiter = EdgeLimiter(limit=COARSE_RATE_LIMIT)
    app.state.limiter = EdgeLimiter()
    key = os.getenv("FRED_API_KEY", "").strip()
    macro = Macro(path, MacroSources(key)) if key else None
    app.state.macro = macro
    alerts = (
        Alerts(directory / "alerts.sqlite", app.state.market, app.state.filings)
        if os.getenv("ALERTS_WEB") == "private" and os.getenv("API_SHARED_SECRET")
        else None
    )
    app.state.alerts = alerts
    tasks = [
        asyncio.create_task(service.schedule())
        for service in (macro, alerts)
        if service
    ]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task
        if sentiment.job:
            with suppress(TimeoutError):
                async with asyncio.timeout(10):
                    await sentiment.job


app = FastAPI(title="Meridian", version="1", lifespan=lifespan)


def edge_error(
    status: int, message: str, retry_after: int | None = None
) -> JSONResponse:
    result = failure(SourceError("Meridian API", message, status, retry_after))
    headers = {"Cache-Control": "private, no-store"}
    if retry_after:
        headers["Retry-After"] = str(retry_after)
    return JSONResponse(
        result.model_dump(mode="json", exclude_none=True),
        status_code=status,
        headers=headers,
    )


@app.middleware("http")
async def protect(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    expected = os.getenv("API_SHARED_SECRET")
    supplied = request.headers.get("x-meridian-key")
    key_ok = bool(expected) and authorized(supplied, expected)
    peer = request.client.host if request.client else None
    cloudflare = request.headers.get("cf-connecting-ip")
    # Only the server-side proxy holds the key, so unauthenticated callers cannot
    # spoof its client-IP header to dodge the pre-auth budget.
    address = client_address(
        peer,
        request.headers.get("x-meridian-client-ip") if key_ok else None,
        cloudflare,
        trust_cloudflare=bool(cloudflare)
        and cloudflare_trusted(peer, os.getenv("TRUST_CF_CONNECTING_IP")),
    )
    coarse: EdgeLimiter = request.app.state.coarse_limiter
    wait = coarse.check(address)
    if wait:
        return edge_error(429, "Too many requests.", wait)
    if request.url.path != "/health":
        if not expected:
            return edge_error(503, "API_SHARED_SECRET is not configured.")
        if not key_ok:
            return edge_error(401, "Missing or invalid X-Meridian-Key.")
        limiter: EdgeLimiter = request.app.state.limiter
        wait = limiter.check(address)
        if wait:
            return edge_error(429, "Too many requests.", wait)
    if request.url.path == "/alerts" and request.method == "POST":
        media = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if media != "application/json":
            return edge_error(415, "Send the alert settings as JSON.")
        size = request.headers.get("content-length", "")
        if not size.isdecimal() or len(size) > 4 or int(size) > 4096:
            return edge_error(413, "Send at most 4096 bytes of JSON.")
        raw = await request.body()
        if len(raw) != int(size):
            return edge_error(413, "Invalid alert payload size.")
        try:
            # The default JSON decoder silently keeps the last action or rule ID.
            json.loads(raw.decode(), object_pairs_hook=unique_fields)
        except (ValueError, RecursionError, OverflowError):
            return edge_error(422, "Check the alert settings.")
    response = await call_next(request)
    if request.url.path in ("/portfolio", "/alerts") or request.url.path.startswith(
        "/export/"
    ):
        response.headers["Cache-Control"] = "private, no-store"
    return response


@app.exception_handler(SourceError)
async def source_error(_: Request, exc: SourceError) -> JSONResponse:
    return JSONResponse(
        failure(exc).model_dump(mode="json", exclude_none=True),
        status_code=exc.status,
        headers={"Retry-After": str(exc.retry_after)} if exc.retry_after else None,
    )


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException) -> JSONResponse:
    problem = SourceError("Meridian API", exc.detail, exc.status_code)
    return JSONResponse(
        failure(problem).model_dump(mode="json", exclude_none=True),
        status_code=exc.status_code,
        headers=exc.headers,
    )


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, _: RequestValidationError) -> JSONResponse:
    if request.url.path == "/alerts":
        return await http_error(
            request, HTTPException(422, "Check the alert settings.")
        )
    return await http_error(
        request, HTTPException(422, "Check the symbol, range or search query.")
    )


@app.exception_handler(sqlite3.Error)
async def cache_error(request: Request, _: sqlite3.Error) -> JSONResponse:
    return await http_error(
        request, HTTPException(503, "Local data cache unavailable.")
    )


@app.get("/health")
def health() -> Envelope[Health]:
    return Envelope(
        data=Health(status="ok"),
        asOf=datetime.now(UTC),
        source="Meridian API",
        stale=False,
    )


async def market(request: Request) -> Market:
    service: Market = request.app.state.market
    return service


def normalize(symbol: str) -> str:
    try:
        return symbol_type.validate_python(symbol.strip().upper())
    except ValidationError as exc:
        raise HTTPException(422, "Enter a valid ticker.") from exc


Service = Annotated[Market, Depends(market)]
symbol_type: TypeAdapter[str] = TypeAdapter(Symbol)
routes = APIRouter(
    responses={status: {"model": Failure} for status in (404, 422, 429, 502, 503, 504)}
)


@routes.get("/quote/{symbol}")
async def quote(
    service: Service, symbol: str, wait: bool = False
) -> MarketResponse[Quote]:
    return await service.quote(normalize(symbol), wait)


def tickers(symbols: str) -> list[str]:
    unique = list(dict.fromkeys(normalize(raw) for raw in symbols.split(",")))
    if len(unique) > 10:
        raise HTTPException(422, "Request at most ten symbols at a time.")
    return unique


async def batch[T: Quote | History | Earnings](
    symbols: list[str], fetch: Callable[[str], Awaitable[MarketResponse[T]]]
) -> Envelope[list[MarketResponse[T] | Failure]]:
    """Keep failures in request order so callers can identify missing symbols."""
    data = await asyncio.gather(*(read_or_failure(fetch(symbol)) for symbol in symbols))
    return Envelope(
        data=data,
        source="Meridian API",
        asOf=datetime.now(UTC),
        stale=any(isinstance(item, MarketResponse) and item.stale for item in data),
    )


@routes.get("/quotes")
async def quotes(
    service: Service, symbols: str, wait: bool = False
) -> Envelope[list[MarketResponse[Quote] | Failure]]:
    return await batch(tickers(symbols), lambda symbol: service.quote(symbol, wait))


@routes.get("/earnings")
async def earnings(
    service: Service, symbols: str, wait: bool = False
) -> Envelope[list[MarketResponse[Earnings] | Failure]]:
    return await batch(tickers(symbols), lambda symbol: service.earnings(symbol, wait))


@routes.get("/bars")
async def bars_batch(
    service: Service,
    symbols: str,
    period: Annotated[Range, Query(alias="range")] = "1m",
    wait: bool = False,
) -> Envelope[list[MarketResponse[History] | Failure]]:
    return await batch(
        tickers(symbols), lambda symbol: service.bars(symbol, period, wait)
    )


@routes.get("/bars/{symbol}")
async def bars(
    service: Service,
    symbol: str,
    period: Annotated[Range, Query(alias="range")] = "1y",
    interval: Interval | None = None,
    wait: bool = False,
) -> MarketResponse[History]:
    if interval and interval != ("5m" if period in ("1d", "1w") else "1d"):
        raise HTTPException(422, "Use 5m for 1d/1w and 1d for longer ranges.")
    return await service.bars(normalize(symbol), period, wait)


@routes.get("/fundamentals/{symbol}")
async def fundamentals(
    request: Request, symbol: str, wait: bool = False
) -> MarketResponse[CompanyFacts]:
    service: Fundamentals = request.app.state.fundamentals
    return await service.get(normalize(symbol), wait)


@routes.get("/filings/{symbol}")
async def filings(
    request: Request, symbol: str, form: FilingForm | None = None, wait: bool = False
) -> MarketResponse[FilingList]:
    reader: FilingReader = request.app.state.filings
    return await reader.listing(normalize(symbol), form, wait)


@routes.get("/filing/{symbol}/{accession}")
async def filing(
    request: Request, symbol: str, accession: Accession, wait: bool = False
) -> MarketResponse[FilingDocument]:
    reader: FilingReader = request.app.state.filings
    return await reader.document(normalize(symbol), accession, wait)


@routes.get("/screener")
async def screen(
    request: Request, service: Service, wait: bool = False
) -> MarketResponse[ScreenerSnapshot]:
    return await screener(service, request.app.state.fundamentals, wait)


def pair(symbols: str) -> tuple[str, str]:
    items = tickers(symbols)
    if symbols.count(",") != 1 or len(items) != 2:
        raise HTTPException(422, "Enter two different tickers.")
    return items[0], items[1]


@routes.get("/compare")
async def comparison(
    request: Request,
    service: Service,
    symbols: str,
    period: Annotated[ComparisonRange, Query(alias="range")] = "3m",
    wait: bool = False,
) -> MarketResponse[ComparisonSnapshot]:
    return await compare(
        service, request.app.state.fundamentals, pair(symbols), period, wait
    )


@routes.get("/export/compare.csv", response_class=exports.CSVResponse)
async def export_compare(
    request: Request,
    service: Service,
    symbols: str,
    period: Annotated[ComparisonRange, Query(alias="range")] = "3m",
) -> exports.CSVResponse:
    return exports.compare(await comparison(request, service, symbols, period, True))


@routes.get("/export/watchlist.csv", response_class=exports.CSVResponse)
async def export_watchlist(service: Service, symbols: str) -> exports.CSVResponse:
    selected = tickers(symbols) if symbols else []
    data = await batch(selected, lambda symbol: service.quote(symbol, True))
    return exports.watchlist(selected, data)


@routes.get("/export/screener.csv", response_class=exports.CSVResponse)
async def export_screener(
    request: Request, service: Service, symbols: str | None = None
) -> exports.CSVResponse:
    selected = list(UNIVERSE)
    if symbols is not None:
        selected = tickers(symbols) if symbols else []
    if not set(selected).issubset(UNIVERSE):
        raise HTTPException(422, "Select only tickers from the screener.")
    return exports.screener(
        await screener(service, request.app.state.fundamentals, True, selected)
    )


@routes.get("/export/portfolio.csv", response_class=exports.CSVResponse)
async def export_portfolio(service: Service) -> exports.CSVResponse:
    if os.getenv("PORTFOLIO_WEB") != "private":
        raise SourceError(
            "Meridian API", "Portfolio export is off.", code="not_configured"
        )
    return exports.portfolio(await portfolio(service, True))


@routes.get("/calendar")
async def events(
    request: Request, wait: bool = False
) -> MarketResponse[CalendarSnapshot]:
    return await calendar(request.app.state.macro, wait)


@routes.get("/portfolio")
async def holdings(
    service: Service, wait: bool = False
) -> MarketResponse[PortfolioSnapshot]:
    return await portfolio(service, wait)


def alerts(request: Request) -> Alerts:
    service: Alerts | None = request.app.state.alerts
    if not service:
        raise SourceError(
            "Meridian API",
            "Alert access is off. Set ALERTS_WEB=private on both services for a private installation.",
            code="not_configured",
        )
    if request.url.query:
        raise HTTPException(422, "Alerts do not accept query parameters.")
    return service


@routes.get("/alerts")
async def local_alerts(request: Request) -> Envelope[AlertSnapshot]:
    return await alerts(request).snapshot()


@routes.post(
    "/alerts", responses={status: {"model": Failure} for status in (409, 413, 415)}
)
async def manage_alerts(
    request: Request, edit: CreateAlert | ManageAlert
) -> Envelope[AlertSnapshot]:
    return await alerts(request).snapshot(edit)


def macro(request: Request) -> Macro:
    service: Macro | None = request.app.state.macro
    if not service:
        raise SourceError(
            "FRED",
            "Set FRED_API_KEY in .env and restart the API to enable macro data.",
            code="not_configured",
        )
    return service


@routes.get("/macro/dashboard")
async def dashboard(
    request: Request, wait: bool = False
) -> MarketResponse[MacroDashboard]:
    return await macro(request).dashboard(wait)


@routes.get("/macro/{series_id}")
async def series(
    request: Request, series_id: str, wait: bool = False
) -> MarketResponse[MacroSeries]:
    if series_id not in SERIES:
        raise HTTPException(404, "Unknown macro series.")
    return await macro(request).series(series_id, wait)


@routes.get("/search")
async def search(
    service: Service, q: Annotated[str, Query(max_length=80)], wait: bool = False
) -> MarketResponse[SearchResults]:
    if not q.strip():
        raise HTTPException(422, "Enter a symbol or company name.")
    return await service.search(q.strip(), wait)


@routes.get("/news")
@routes.get("/sentiment")
async def news(
    request: Request,
    symbol: str | None = None,
    topic: NewsTopic | None = None,
    wait: bool = False,
) -> MarketResponse[NewsSnapshot]:
    if symbol is not None and topic is not None:
        raise HTTPException(422, "Choose either a ticker or a news topic.")
    service: News = request.app.state.news
    return await service.get(
        normalize(symbol) if symbol is not None else None, topic or "market", wait
    )


app.include_router(routes)
