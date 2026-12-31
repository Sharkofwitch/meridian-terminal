# Architecture

## Decision

**Monorepo, two services, one cache.**

| Layer | Choice | Why |
| --- | --- | --- |
| Web UI | Next.js + TypeScript (App Router), Tailwind | Same stack family as szark.org; server components for panel shells, client components for charts/command bar; deployable to Vercel |
| Charts | Lightweight Charts (TradingView, Apache-2.0) | Purpose-built candlesticks/indicators, tiny, fast; no hand-rolled canvas charting |
| Data service | Python 3.12 + FastAPI | yfinance, EDGAR parsing, FRED client, FinBERT (transformers/torch) are Python-native; rewriting them in TS would be slop |
| Cache / store | SQLite | One disposable market cache and a separate private file for durable alert state |
| Local run | Docker Compose (web + api) or two dev servers | One command locally; services also run standalone |
| Optional hosting | Vercel (web) + small VPS / home server (api) | FinBERT and yfinance do not belong in serverless functions (size, cold start, ToS); the API stays where the user controls it |

Rejected alternatives, briefly: pure Python (Streamlit/Dash) — UI ceiling too
low for the design language and keyboard model. Pure TypeScript — FinBERT and
yfinance equivalents are worse or paid. Microservices beyond two — one user,
no. A database server — SQLite is the right size until proven otherwise.

## Shape

```text
Browser ──► Next.js web (UI, command bar, panels)
                │  typed JSON over HTTP, /api/* proxied
                ▼
            FastAPI data service
                ├─ providers/  yfinance · stooq · edgar · fred · news · finbert
                ├─ cache       SQLite: quotes, bars, facts, series, headlines
                ├─ alerts      private SQLite: rules, check state, event history
                └─ scheduler   background refresh, staleness policy per type
                        │
                        ▼
            Free external sources (see data-sources.md)
```

The web app never talks to external sources directly. All external access,
rate limiting, retries, and normalisation live behind provider interfaces in
the data service. If yfinance dies tomorrow, one provider file changes.

## Core types (name these first)

```text
Quote        { symbol, price, change, changePct, currency, asOf, delay, source }
Bar          { symbol, t, o, h, l, c, v }
Statement    { fy, period, start, end, filed, accession, derived[], financial fields… }
Filing       { accession, form, filed, reportDate?, url, readable }
FilingList   { symbol, name, items: Filing[], limit, omitted }
FilingDocument { filing, blocks: (heading | paragraph | table)[], truncated, asOf, source }
Ratio        { value, unit, formula, reason? }
CompanyFacts { cik, symbol, name, annual[], quarterly[], ratios{}, quote?, valuationNote?, asOf, source }
MacroSeries  { id, title, frequency, unit, points[{t, v?}], value, change?, previousAsOf?, nextRelease?, releaseNote?, note?, asOf, source }
MacroDashboard { series: (MarketResponse<MacroSeries> | MacroFailure)[], curve: MarketResponse<YieldCurve> | Failure }
Headline     { id, title, url, publisher, publishedAt, source, sentiment? }
SentimentScore { label, score, model, scoredAt }
NewsSnapshot { symbol?, topic?, windowStart, windowEnd, feeds[], headlines[], tone }
ScreenQuote  Quote + { low52?, high52?, dividendYield?, fromHigh?, fromLow?, rsi?, splitsFrom?, lastSplit? }
ScreenFacts  { fiscalEnd, marketCap?, pe?, netMargin?, revenueCagr?, netDebtEbitda?, valuationNote? }
ScreenRow    { symbol, market: MarketResponse<ScreenQuote> | Failure, facts: MarketResponse<ScreenFacts> | Failure }
ScreenerSnapshot { rows: ScreenRow[] }
IndexedHistory { currency, delay, adjustment, omitted, points[{ t, close, index }] }
ComparisonRow ScreenRow + { history: MarketResponse<IndexedHistory> | Failure }
ComparisonSnapshot { universe[], range, rows: [ComparisonRow, ComparisonRow] }
Earnings     { symbol, events[{ at, zone, session?, estimated? }], previous?: { day, surprisePct }, source, asOf }
ReleaseSchedule { title, zone, dates[], source, asOf, staleSince?, note? }
CalendarSnapshot { universe[], schedules: ReleaseSchedule[] }
Position     { symbol, quantity, costBasis? }
PositionValue { quote: MarketResponse<Quote>, value, dayChange?, gain?, gainPct? }
PortfolioRow Position + { valuation: PositionValue | Failure }
PortfolioTotal { currency, value, dayChange?, dayChangePct?, stale }
PortfolioSnapshot { rows: PortfolioRow[], totals: PortfolioTotal[] }
AlertRule    { symbol, kind, direction, threshold } | { symbol, kind: earnings, days } | { symbol, kind: filing, form? }
AlertReading { value, unit, source, asOf, delay }
AlertRow     { id, rule, state, checkedAt?, reading?, issue? }
AlertEvent   { id, rule, triggeredAt, reading }
AlertSnapshot { rules: AlertRow[], history: AlertEvent[], limit, historyLimit, intervalMinutes }
PanelState   { status: ok | stale | error | empty, data?, asOf?, reason? }
```

Every payload carries `asOf` and `source`. The UI renders them; it never
invents freshness. `PanelState` is the only way panels receive data, so
stale/error/empty are designed states, not exceptions.

## Data flow and staleness policy

| Data | Refresh | Cache TTL | Stale behaviour |
| --- | --- | --- | --- |
| Yahoo quotes | on view + refresh while visible | 60 s | show last, dim, "stale since …" |
| Screener market metrics | on view + refresh while visible | 15 min per batch | date and dim affected rows; retain independent filings |
| Earnings dates and previous EPS surprise | on calendar view and expiry | 6 h per ticker | dim affected tickers, keep the last dated result |
| Intraday bars | on view | 5 min | same |
| Daily bars / history | on view | 12 h | same |
| Stooq daily prices and quotes | on fallback | 12 h | same |
| Symbol / company search | on query | 1 h | label stale |
| Fundamentals (EDGAR) | on view | 24 h (filings change rarely) | same |
| EDGAR submissions and primary documents | on view / on selection | 24 h per input | date and dim the affected panel, keep the EDGAR link |
| Macro observations, calendars, Treasury table | on startup, every 6 h and on view | 6 h | retain each last good reading and mark its own expiry |
| Headlines | on view | 15 min | same |
| Sentiment | scored once per exact title and model revision | permanent | n/a |

Rules: cache-first reads with background revalidation; a failed refresh
never evicts last-good data; every provider call has timeout, bounded retry
with backoff, and a circuit breaker after repeated failures. Rate limits
per source are documented in `data-sources.md` and enforced in the provider,
not hoped for.

In Slice 1, the API stores validated responses in `market.sqlite` by
source, window and symbol (or search term). Identical concurrent reads
share a refresh. Older source timestamps cannot overwrite a newer cache
entry. Expiry and observation time are independent: `expiresAt` controls
revalidation, while `asOf` describes the source reading, or the lookup
time for search. Expired entries return immediately as stale with
`refreshing: true`; the client follows with `wait=true` to join the same
refresh. A failed refresh retains the original `asOf` and adds a reason.
After a failure the API backs off per key as well as per source.

Slice 2 caches the SEC ticker index and normalized filings per CIK separately
for 24 h. `FundamentalsProvider` supplies those two inputs. The API joins
the current quote from the existing market cache and computes ratios on
read. Updating a price never refetches unexpired filings. An expired SEC
input marks the filing response stale. `asOf` is the latest filing date;
the nested quote carries its own source, delay, timestamp and stale state.
The web app dates the ratios by the annual filing and shows the valuation
price separately. A missing price leaves the statements and price-independent
ratios usable. See [EDGAR conventions](data-sources.md#3-sec-edgar--fundamentals-filings-insider-data).

Slice 4 uses one `MacroProvider` for observations, release calendars and
dated Treasury yields. SQLite stores each series, each distinct release
calendar and the Treasury table separately. With `FRED_API_KEY` set,
the API lifespan starts a background refresh and cancels it on shutdown.
Foreground reads share those jobs. If assembly fails, the scheduler logs
only the exception type and keeps the next run. Without the key there is
no scheduler or upstream macro traffic; both routes return `503 not_configured`.
Only the curated IDs in `meridian/macro.py` are accepted. Unknown IDs
return `404`, even without a key.

`/macro/dashboard` assembles a snapshot on read. Its `asOf` is assembly
time; series and curve `asOf` values are observation dates. The spread
uses the same two readings returned alongside it. Each row has its own
freshness or error; the client joins a pending refresh once with
`wait=true`. The next read is due at the earliest expiry or calendar day
boundary, within a minute on partial failure. A calendar outage affects
only the date column. If the API itself goes away, the browser keeps the
last snapshot and marks both panels stale. See [macro sources](data-sources.md#4-fred--macro-series).

Slice 5 returns the same snapshot at `/news` and `/sentiment` so a
distribution always travels with its exact inputs. The default topic
is `market`; supply either a ticker or a curated topic (`market` or
`rates`). The rates topic is API-only: `NEWS` opens market headlines
and `NEWS <symbol>` always interprets its argument as a ticker.
Two `NewsProvider` reads run concurrently and share the RSS
cache across both endpoints. Each source supplies its own check time,
expiry and failure state. The snapshot `asOf` and window end are the
latest successful check. If every source fails without a saved result,
the request returns a failure envelope.

The API reads saved scores after merging and selecting the newest
headlines. The `sentiment` table in `market.sqlite` keys each result by
model revision and a digest of the exact input title. This shares work
across symbols, topics and restarts, while changed titles get new scores.
The standard single API worker runs one local scoring batch at a time,
outside the event loop. It rechecks the cache before inference and
commits results in one transaction. A pending view checks back after
three seconds without bypassing the RSS cache. Failures back off for
five minutes. The off setting skips all model and score reads.

Slice 7 assembles `/screener` on demand for a fixed universe. The only
parameter is `wait` (default `false`). A dedicated SQLite key per symbol
stores the derived market readings from one daily history. The screener
shares the Yahoo budget with quotes, charts and search, and reuses the
fundamentals ticker index, filing cache and ratio calculations. It makes
no additional valuation quote request. The snapshot `asOf` is assembly
time. Each row dates its own price and annual filing. Cap and P/E depend
on both inputs. A late retry joins the current batch expiry, so one
delayed symbol cannot drift into its own refresh schedule. See
[coverage and calculations](data-sources.md#screener-coverage-and-calculations).

The browser joins a pending refresh once with `wait=true`. The next read
is due at the earliest fresh expiry, a minute after stale inputs, or a retry
for temporarily failed inputs (at least a minute, longer `retryAfter` values
respected).
A definitive missing filing, ticker or SEC configuration without a retry
time waits for the next fresh expiry instead of polling every minute.
Per-key and provider cooldowns still apply on manual retry.
If neither source has any usable rows the API returns `503` with a retry
time. A lost API connection leaves the last snapshot visible as stale.
Filtering and sorting stay in the current view.

Slice 8 assembles `/calendar` from the fixed screener universe, curated
release schedules and optional FRED calendars shared with `MACRO`.
The browser merges this snapshot with `/earnings` batches. It gives
watchlist symbols priority, deduplicates overlaps and retains membership
locally. A cold watchlist of 50 plus ten other screener symbols takes
12 successive five-symbol requests. The two endpoints share the
existing timestamp, error and `wait` conventions. The browser checks the
Berlin date and countdown each minute and when the page becomes visible.
See [calendar sources and precision](data-sources.md#9-calendars).

Slice 10 reads the [same screener inputs and daily histories](data-sources.md#comparison)
in parallel. `GET /compare` requires two distinct normalized symbols,
preserves their order and includes the screener list for the pickers.
The browser reads watchlist choices from local storage. Both rows keep
their own history, quote and filing timestamps. One missing symbol leaves
the other row usable; fewer than two shared dates gives empty point lists.
With no usable data, two unknown listings return `404`; an outage returns
`503` and a retry time. The snapshot follows the screener refresh policy,
including history expiry. Changing the range slices the shared daily cache.

Slice 11 shares the fundamentals ticker index and SEC request budget.
`FilingsProvider` supplies a normalized recent index per CIK and a
bounded document per archive path. Both use `market.sqlite`. The list
and reader inherit the earliest expiry and stale state of their inputs.
Their `asOf` is the retrieval time; `filed` and `reportDate` belong to
the filing. A document request accepts an accession present in the
issuer’s cached selection. The server constructs the archive URL from
validated SEC metadata, declines redirects and returns only structured
reading blocks. The browser renders these with native text and table
elements. See [reading limits](data-sources.md#reading-filings).

## API surface (data service, v1)

```text
GET /health
GET /quote/{symbol}            GET /quotes?symbols=AAPL,MSFT
GET /bars/{symbol}?range=1y&interval=1d
                               GET /bars?symbols=AAPL,MSFT&range=1m
GET /fundamentals/{symbol}     statements + computed ratios
GET /filings/{symbol}          optional ?form=10-K and wait
GET /filing/{symbol}/{accession}  primary document, optional ?wait=true
GET /screener                  fixed US universe, optional ?wait=true
GET /compare?symbols=AAPL,MSFT&range=3m    1m, 3m (default), 1y; optional wait
GET /export/compare.csv?symbols=AAPL,MSFT&range=3m
GET /export/watchlist.csv?symbols=AAPL,MSFT
GET /export/screener.csv       optional ordered subset via ?symbols=…
GET /export/portfolio.csv      private opt-in required on both services
GET /calendar                  screener universe and release schedules
GET /portfolio                 private positions and quote-based totals
GET /alerts                    private local rules, check status and events
POST /alerts                   private rule management only; see below
GET /earnings?symbols=AAPL,MSFT
GET /macro/{series_id}         GET /macro/dashboard   (curated set)
GET /news?symbol=NVDA          GET /news?topic=market  (also rates)
GET /sentiment?symbol=NVDA     same headlines, scores and distribution
GET /search?q=apple            symbol/company resolution
```

JSON responses: `{ data, asOf, source, stale }` envelope. Errors:
`{ error: { code, message, retryAfter? } }` with honest HTTP status.
OpenAPI schema generated by FastAPI is the contract; the web app generates
its client types from it. No hand-maintained duplicate types.

The browser uses the `/api` prefix. Its proxy allows only `/health`,
`/quote/{symbol}`, `/quotes`, `/bars/{symbol}`, `/bars`, `/search`,
`/fundamentals/{symbol}`, `/filings/{symbol}`, `/filing/{symbol}/{accession}`,
`/macro/dashboard`, `/macro/{series_id}`,
`/news`, `/sentiment`, `/screener`, `/compare`, `/calendar`, `/earnings`,
the three public-data CSV paths above and, on an explicitly enabled
private frontend, `/portfolio`, `/export/portfolio.csv` and `/alerts`.
It rejects other paths locally with 404,
including `/openapi.json`; access the schema directly on the data
service with the shared-key header. Market responses add `expiresAt`,
`refreshing` and an optional `reason`. Errors also carry `asOf` and
`source`. Batch responses preserve the order of up to ten distinct
symbols and carry a separate response or failure for each.

CSV downloads request a new snapshot with `wait=true` semantics. Only
symbols and the comparison range travel in query parameters; the API
calculates all numbers. `symbols=` on the watchlist or screener gives
an empty table with its header. Omit `symbols` on the screener for the
entire fixed universe. The browser sends the filtered, sorted subset.
For long watchlists it fetches up to five successive ten-symbol batches
and keeps one header with the last assembly time. A failed request cancels
the file; individual missing readings keep their symbol and issue.

Success uses `text/csv` (UTF-8, comma, CRLF), a fixed attachment name,
`private, no-store` and `nosniff`. The first two lines are `# source:`
and `# asOf:`. The following header names per-input provenance, delay,
stale times and issues. Missing values are empty fields. Text starting
with a spreadsheet formula marker after whitespace gets an apostrophe;
negative numbers remain numeric. Failures use the same JSON envelope
as other routes. The proxy never forwards arbitrary attachment headers.

Every API route except `/health` requires `X-Meridian-Key` equal to
`API_SHARED_SECRET` (constant-time comparison in `api/meridian/security.py`).
Missing or wrong keys receive a designed `401`; an unset secret fails closed
with `503`. The Next.js route handler adds the header server-side from its
environment and never exposes the key to the browser or in client response
headers. `/health` stays open and returns only the status envelope.

A coarse fixed-window per-IP budget of 600 requests per 60 s runs before auth
and covers every path, including `/health` and rejected `401`s. After auth, a
second fixed-window budget allows 60 requests per 60 s per client IP. Excess
requests get `429` with `Retry-After` and `retryAfter`; upstream provider
budgets apply separately (Yahoo 350 ms, Stooq 1 s, EDGAR 200 ms,
FRED 500 ms, ECB, Treasury and each RSS endpoint 1 s each). The Next.js
proxy derives the client IP from the first validated `X-Forwarded-For` hop
supplied by its hosting edge and overwrites the server-side-only
`X-Meridian-Client-IP` header, dropping any browser-supplied copy. The API
trusts that header only on a request with the valid shared key; otherwise it
uses a validated `CF-Connecting-IP` only when `TRUST_CF_CONNECTING_IP` is
enabled or the peer resolves to the Compose `cloudflared` service, then falls
back to the peer address. `CF-Connecting-IP` is not trusted by default. Tune
the constants in `api/meridian/security.py` if needed; see
[homelab.md](homelab.md) for the deployment runbook and trust assumptions.

`/bars` accepts `1d`/`1w` (5-minute bars) and `1m`/`3m`/`6m`/`1y`/`5y`/`max`
(daily). `interval` is optional and must agree with the range. For
indicator warm-up, the response includes up to 250 preceding closes.
The browser uses simple-mean seeds for EMA, Wilder smoothing for RSI and
12/26-period EMAs with a 9-period signal for MACD. Periods count bars at
the selected interval. Missing history leaves a gap in the line.

## Configuration

`sh scripts/init-env.sh` creates a private, gitignored `.env` from
`.env.example` and fills the shared secret. It refuses to overwrite a file.

```text
FRED_API_KEY=            # free key, fred.stlouisfed.org
STOOQ_API_KEY=           # optional, Stooq daily CSV access
SEC_USER_AGENT=          # "meridian-terminal your@email" — EDGAR requires it
API_SHARED_SECRET=       # required: openssl rand -hex 32; API + web proxy
PORTFOLIO_WEB=           # private on web for viewing; web + API for CSV
ALERTS_WEB=              # private on both services for local rules and history
TRUST_CF_CONNECTING_IP=  # optional: trust CF-Connecting-IP from any peer
CLOUDFLARE_TUNNEL_TOKEN= # optional: compose --profile tunnel connector
ALPHA_VANTAGE_KEY=       # optional, stage 2
DATA_DIR=./data          # SQLite + model cache
SENTIMENT_MODEL=ProsusAI/finbert   # or "off" on small machines
```

No key, no crash: a missing FRED key disables macro panels with a clear
"configure FRED_API_KEY" state. Same pattern for every optional source.

## Testing seams

- Provider parsers: recorded EDGAR and FRED examples, plus synthetic RSS
  items. Keep live feed captures and publisher headlines private.
- Ratio math: pure functions, table-driven tests with hand-checked values.
- API contract: schema tests against the OpenAPI document.
- UI: behaviour tests for command bar routing and PanelState rendering;
  visual checks at desktop + phone width in PR evidence.
- Live smoke script (`scripts/smoke.py`): hits each provider once with a
  known symbol/series and reports — run before every PR that touches
  providers, output pasted into the PR.

## Watchlist and sessions (slice 3)

The browser stores up to 50 `{ symbol, addedAt }` entries under
`meridian.watchlist.v1`. Tabs reread the list on storage events. Only an
absent key starts a new list. An unreadable or damaged copy disables edits
until a successful read. Each edit compares the saved text against the
snapshot it started from and reports success only after writing. This
catches edits during a file read; the comparison and write are separate
local storage operations, so simultaneous tab writes can still race.

Import accepts a versioned JSON export (`{ version: 1, exportedAt, entries }`)
or a bare array of ticker strings. Check the 64 KiB file size before reading
and the 50-entry cap before deduplication. Retain the first occurrence of
each ticker. Invalid dates, symbols or unknown fields reject the whole
import. Only the most recently selected file can replace the list.

Symbol lookups go to the API. The browser groups due readings by kind
(`GET /quotes?symbols=…`, `GET /bars?symbols=…&range=1m`), at most ten per
request. It checks batch length and ticker order before assigning any
prices, and ignores late replies for removed or re-added entries. Fifty
symbols due together take five requests per kind. Quotes are due after
one minute, one-month daily sparklines after 15 minutes. A pending
refresh gets one follow-up with `wait=true`. Stale readings and transient
failures retry after a minute or a longer `retryAfter`. Manual retry
requests only the affected readings in that row. Last known company
names are cached beside the list for offline starts.

The session strip is a pure function of an instant
(`web/lib/sessions.ts`): regular Monday–Friday hours per exchange in
its IANA time zone (Tokyo 09:00–11:30 and 12:30–15:30 Asia/Tokyo,
Frankfurt/Xetra 09:00–17:30 Europe/Berlin, London 08:00–16:30
Europe/London, New York 09:30–16:00 America/New_York), converted with
the platform tz database so DST transitions — including the gap weeks
when the US and Europe move on different dates — are correct by
construction. Holidays and early closes are not modelled and the panel
says so. No API call is involved; the strip recomputes locally.

## Portfolio

`GET /portfolio` reads [config/portfolio.json](../README.md#private-portfolio)
relative to the API working directory. A missing file or `[]` gives an
empty snapshot. Invalid or unreadable files return a dated error without
the contents. The API exposes no portfolio write route. The web proxy requires
`PORTFOLIO_WEB=private` on that frontend. This is an operator opt-in;
the installation must already restrict access to the intended viewer.
Direct API clients with the shared key can read the JSON snapshot.
Portfolio CSV additionally requires `PORTFOLIO_WEB=private` on the API
before the file is opened, including for direct authenticated requests.
Compose passes the same setting to both services.

One request covers at most ten symbols, the same limit as `/quotes`.
The server calls `Market.quote` with each symbol, sharing its SQLite
entries, in-flight work, Yahoo budget and Stooq fallback. Only tickers go
to providers. Quantities, costs and computed values travel to the viewer
in a `no-store` response. They stay out of request URLs, the market
cache and browser storage. The snapshot time is assembly time; each
quote retains its own delay, source and observation time. The visible
view rereads the snapshot every minute and joins pending refreshes once
with `wait=true`. A failed price refresh marks that row and its total
stale; a lost connection marks the whole last snapshot stale.

- Value = quantity × price. Day change = quantity × change since the
  previous close. Session dates may differ across exchanges.
- Unrealised gain = quantity × (price − unit cost); percent = 100 ×
  (price − unit cost) / unit cost. Omit both without a cost.
- Sum before display rounding, separately per quote unit. Daily percent
  = 100 × summed change / summed previous value. A missing prior close
  suppresses that unit's daily change. Missing prices stay visible as
  failures and turn totals into subtotals. No prices means no total.
  No currency conversion, dividends, fees, tax or transaction history.

## Local alerts

The API starts one scheduler when `ALERTS_WEB=private` and a shared
key are configured. The frontend checks its own opt-in independently.
Anyone admitted to an enabled frontend shares its rules. Keep access
restricted. Both requests use `X-Meridian-Alerts: 1` at the proxy and
return `private, no-store`. The proxy checks the origin on writes and
adds the API key itself. Direct API clients need the same shared key.
There are no query parameters. `GET /alerts` reads stored state without
calling providers. `POST /alerts` accepts a JSON body up to 4096 bytes:

```json
{"action":"create","rule":{"symbol":"AAPL","kind":"earnings","days":7}}
```

`price`, `change` and `rsi` take `direction` (`atLeast` or `atMost`) and
a numeric `threshold`. `filing` accepts an optional `form`. For `pause`,
`resume` and `delete` send the action and positive integer `id` alone.
Success returns the new snapshot. Duplicate rules and the ten-rule cap
return `409`. Deletion removes the rule and its events in one transaction.

The scheduler wakes on edits and checks only due rules. A new or resumed
rule is due immediately, then five minutes after each completed check.
Provider calls use the existing caches, in-flight jobs and budgets
with `wait=true`. See [inputs and cutoffs](data-sources.md#local-alerts).
The UI reports unavailable data and overdue checks, preserving the last
valid observation. A failed check cannot rearm a threshold.

`alerts.sqlite` in `DATA_DIR` keeps rules and events independent of
market-cache removal. The API runs short transactions off the event loop,
with no network access inside them. A revision check discards results
racing with an edit or another check. State and any events commit
together. Rule IDs and event IDs are never reused in the file. The newest
50 events remain visible; deduplication survives history rotation:

- Price and RSI record the start of each matching run of valid samples.
- Daily change remembers the last matching quote day. Earnings remember
  announced Berlin dates through the end of each day.
- The first complete filing index after creation or resume sets the
  baseline. The newest filing day and its observed accessions identify
  subsequent additions. A complete empty index can precede a first filing.

An enabled tab reads local snapshots once per minute, every three
seconds while a first check is pending, and on return to the tab.
The first snapshot establishes the notification baseline. Later events
produce one generic in-app notice per batch. With explicit permission,
the browser can also issue a local notification. A Web Lock protects
one numeric cursor in local storage across tabs. Neither the notice
nor the cursor contains a rule. No service worker or delivery service
is involved. A closed or suspended browser can catch up via history.

## Deployment notes

Local-first is the product. The API runs in Docker on a self-hosted
homelab server, published over HTTPS through Cloudflare Tunnel with the
shared secret header on port `127.0.0.1:8000` and SQLite on the
`market-data` named volume. The web frontend stays local for now; a later
Vercel frontend uses the same `API_URL` + `API_SHARED_SECRET` server-side
contract. See [homelab.md](homelab.md). The watchlist stays in browser
storage. Portfolio positions come from the API host's private file.
Public multi-user hosting is explicitly out of scope
(data licensing, see README honest limits).
