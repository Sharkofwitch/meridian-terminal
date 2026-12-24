# Data sources

All free. Every provider sits behind an interface in the data service
(see `architecture.md`); this document is the contract each provider
implements: payload, limits, auth, fallback.

## 1. yfinance — quotes, history, options chains, calendars

- **Delivers:** delayed quotes, OHLCV history (intraday + daily), splits/
  dividends, options chains, earnings dates, analyst estimates (where Yahoo
  exposes them), FX, indices, crypto pairs.
- **Auth:** none. **Limits:** unofficial scraping of Yahoo endpoints;
  aggressive polling gets throttled/blocked. Poll watchlist ≤ 1/min, batch
  symbols, cache hard.
- **Legal:** grey zone. Yahoo's terms do not license redistribution.
  Personal/local use only; never the basis of a public product.
- **Fallback:** Stooq (below) for daily bars/quotes; UI labels the switch.
- **Slice 1:** Yahoo search returns listing names, symbols and exchanges.
  The command bar requests prices for up to three suggestions. Quotes use
  the latest daily close and the preceding session's close with dividend
  adjustment off. If only one close exists, change is unavailable.
  A quote is independent of the candle's open, high, low and volume.
- **History:** five-minute bars for the latest session or five sessions;
  daily bars with split and dividend adjustment for longer windows. The
  API validates positive finite prices, OHLC bounds and bar order. Invalid
  older candles are omitted and counted; an invalid latest candle fails
  the refresh. One representable step of floating-point adjustment
  roundoff at a high or low is tolerated.
- **Time:** quotes and daily history use the reported trade time when it
  matches the last session, otherwise the session date. Intraday times
  identify the start of the bar. The UI shows UTC for instants, preserves
  dates without inventing a time and labels unknown lag `Delayed · lag varies`.
  Quotes and history have separate refresh schedules; a daily candle
  fetched during a session can differ from a later quote.

## 2. Stooq — fallback quotes and daily history

- **Delivers:** free daily OHLCV CSV downloads, many global listings,
  indices, FX, commodities. End-of-day quality.
- **Access:** `https://stooq.com/q/d/l/` can require verification or a
  key. Set `STOOQ_API_KEY` in `.env` if available. A challenge page,
  denial, HTTP failure or malformed CSV is a source failure. A `No data`
  CSV response means the listing has no coverage.
- **Slice 1:** automatic fallback for quotes and daily history. The CSV
  supplies dates only, so the UI labels it `End of day` and marks the
  adjustment basis unverified. A single daily download is shared across
  quotes and ranges for 12 h. No intraday or search substitution.
  Currency comes from a limited symbol mapping: US tickers → `.us` (USD),
  `.DE` → `.de` (EUR), `^GSPC` → `^spx` (index points). Unmapped tickers
  retain the Yahoo result or error.

### Request limits for prices and search

The local API spaces calls to Yahoo by at least 350 ms and Stooq by
1 s, with up to two concurrent calls per provider. These are local
budgets, independent of upstream quotas. A provider operation has a 7 s
deadline including queue time, a 4 s request timeout and at most one
retry after 500 ms for transient failures. An explicit rate limit pauses
that provider; three consecutive failures open the circuit for 60 s.
An unknown ticker does not count toward the breaker.

## 3. SEC EDGAR — fundamentals, filings, insider data

- **Delivers:** Company Facts API (all XBRL facts per company: revenue, net
  income, assets, liabilities, cash flow, shares…), submissions/filing
  index, full-text search, Form 4 insider transactions, 13F holdings
  (quarterly, lagged), company tickers↔CIK mapping.
- **Auth:** none, but a descriptive `User-Agent` with contact is mandatory
  (`SEC_USER_AGENT` env). **Limits:** fair access — max 10 requests/second,
  cache aggressively (fundamentals TTL 24 h), gzip accepted.
- **Endpoints:** `data.sec.gov/api/xbrl/companyfacts/CIK##########.json`,
  `data.sec.gov/submissions/CIK##########.json`,
  `www.sec.gov/files/company_tickers.json`.
- **Fallback:** none needed; EDGAR is the primary source of truth for US
  fundamentals. Non-US listings: show "no EDGAR coverage" state, optionally
  yfinance financials labelled as such.

## 4. FRED — macro series

- **Delivers:** 800k+ series: policy rates (DFF, FEDFUNDS), Treasury yields
  (DGS2/DGS10, T10Y2Y curve), CPI/PCE inflation, unemployment (UNRATE),
  payrolls (PAYEMS), GDP, M2, credit spreads (BAMLH0A0HYM2), VIX (VIXCLS).
- **Auth:** free API key (`FRED_API_KEY`). **Limits:** generous for personal
  use; cache 6 h, scheduled refresh.
- **Fallback:** ECB Data Portal for euro-area series (below); direct
  Treasury/Fed CSVs for yields if FRED is down.

## 5. ECB / Federal Reserve — euro rates and calendars

- **Delivers:** ECB key rates, €STR, euro yield curve, HICP; Fed meeting
  calendar, FOMC dates, SEP projections (manual/curated).
- **Auth:** none (ECB SDMX API). **Role:** European macro panel so the
  terminal is not US-only; meeting countdowns on the dashboard.

## 6. News — Yahoo Finance RSS + Google News RSS

- **Delivers:** per-ticker headlines (Yahoo RSS `rss2` finance feeds),
  topic headlines (Google News RSS search feeds). Title, publisher, link,
  timestamp. No full text — link out, always.
- **Auth:** none. **Limits:** cache 15 min, dedupe by URL/title similarity,
  respect publisher attribution.
- **Fallback:** each feed backs up the other; empty state is designed.

## 7. FinBERT — headline sentiment

- **Model:** `ProsusAI/finbert` on Hugging Face (~440 MB), fine-tuned for
  financial text; outputs positive/negative/neutral with probabilities.
- **Runtime:** transformers + torch in the data service, CPU is fine for
  headline volume; score once, store forever. `SENTIMENT_MODEL=off`
  disables it on small machines; panels degrade to unscored headlines.
- **Alternatives:** smaller distilled financial models, or lexicon scoring
  (VADER/Loughran-McDonald) as a zero-download fallback — label which one
  produced a score, always.
- **Honesty rule:** sentiment = headline tone, shown with the headlines
  that produced it. Never a signal, never aggregated into "buy".

## 8. Optional free tiers (stage 2+, only if a gap is proven)

| Source | Adds | Free limits (verify at build time) |
| --- | --- | --- |
| Alpha Vantage | quotes, FX, technicals, earnings | ~25 req/day free — cache or skip |
| Tiingo | EOD prices, news | limited symbols/hour on free |
| Financial Modeling Prep | statements, ratios, DCF inputs | limited calls/day free |
| Polygon.io free | delayed aggregates | 5 req/min, delayed |
| Twelve Data free | quotes/time series | daily credit cap |

Rule: a paid-tier-shaped dependency enters only behind the provider
interface, with the free path still working when the key is absent.

## 9. Calendars

Earnings dates (yfinance / Nasdaq calendar), economic releases (FRED
release calendar), central-bank meetings (Fed/ECB published dates, curated
JSON in-repo, updated per year). Countdown + "what moved last time" beats
a bare date list.

## Provider contract (every source)

Timeout, bounded retry with backoff, circuit breaker, cache-first reads,
last-good retention, `asOf` + `source` on every payload, honest error codes.
A provider that cannot meet the contract does not ship.
