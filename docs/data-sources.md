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

## 2. Stooq — fallback quotes and daily history

- **Delivers:** free daily OHLCV CSV downloads, many global listings,
  indices, FX, commodities. End-of-day quality.
- **Auth:** none for CSV endpoints. **Limits:** be polite, cache 12 h.
- **Role:** automatic fallback when yfinance fails; primary for symbols
  Yahoo lacks. Intraday is not its strength — label EOD honestly.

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
