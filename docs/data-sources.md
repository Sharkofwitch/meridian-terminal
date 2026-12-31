# Data sources

All free. Every provider sits behind an interface in the data service
(see `architecture.md`); this document is the contract each provider
implements: payload, limits, auth, fallback.

## 1. yfinance — quotes, history, options chains, calendars

- **Delivers:** delayed quotes, OHLCV history (intraday + daily), splits/
  dividends, options chains, earnings dates, analyst estimates (where Yahoo
  exposes them), FX, indices, crypto pairs.
- **Auth:** none. **Limits:** unofficial scraping of Yahoo endpoints;
  aggressive polling gets throttled/blocked. Poll each watchlist ticker at
  most once a minute, batch due symbols and cache results.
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
  denial, HTTP failure (including a 404 from the download endpoint) or
  malformed CSV is a source failure. A `No data`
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
  `www.sec.gov/files/company_tickers.json`,
  `www.sec.gov/Archives/edgar/data/{CIK}/{accession without dashes}/{primaryDocument}`.
- **Slice 2:** the API uses the ticker file and Company Facts only. Exact
  ticker lookup, ten-digit CIK, USD US GAAP facts in 10-K, 10-Q and
  amendments. Exchange-suffixed symbols such as `SAP.DE`, indices and FX
  receive a coverage message. Unsupported forms, currencies or missing
  concepts do not trigger a substitution from a price provider.
- **Requests:** the API shares a budget across both SEC hosts: 200 ms
  between starts, two concurrent calls, 4 s HTTP timeout, 7 s operation
  deadline and at most one transient retry after 500 ms. A 429 pauses
  requests for the indicated seconds (default 60); an access denial for
  5 min. Three consecutive failures open the circuit for 60 s. Store the
  contact in `.env`; only the API and direct live smoke check need it.

### Reading filings

Slice 11 uses the issuer’s `filings.recent` columns. It orders by filing
date, then acceptance time, retaining up to 25 per supported form in the
24-hour cache. The list returns the newest 25 across those rows or the
newest 25 for one exact form: 10-K, 10-Q, 8-K, DEF 14A or 4. Amendments
and older submission files are outside this window. EDGAR’s `reportDate`
can be absent or refer to an event or meeting; it is displayed as supplied.
Misaligned columns fail the lookup. Individually malformed records are
counted and omitted; if none of the matching records are usable the
source reports an error.

Only a selected primary HTML document or SEC-rendered Form 4
(`xslF345X…/*.xml`) is fetched. Unsupported paths link to the EDGAR
filing index. The reader uses `lxml`’s HTML parser with network access
disabled and discards scripts, styles, images, other embedded content
and hidden inline XBRL. It keeps text, simple headings and table cells
with bounded row and column spans. Nested layout tables are flattened.
The first limit reached ends the preview: 2 MiB of decompressed HTML,
120,000 text characters, 1,500 blocks or 6,000 cells. Check the original
for formatting, footnotes, graphics and the rest of a truncated filing.
The list remains usable if an individual document fails.

### Reading the statements

Up to six fiscal years and 24 quarters, newest first. Dates come from
the issuer’s fiscal periods, including 52/53-week calendars. The parser
selects current-period facts and later amendments to the same period.
Prior-year comparisons in newer filings do not restate the history.
Use period-end balances and directly reported quarterly flows first.
For additive flows only, `*` marks a matching year-to-date fact less
the preceding total for the same fiscal start and XBRL concept. This
includes FY less nine months for Q4. Never subtract EPS. A dash means
unavailable; zero is a reported or calculated zero.

Amounts are USD and share counts are shares in the API. The tables
round both to millions, except diluted EPS in USD. Calculations use
unrounded inputs. Equity and net income are attributable to the parent.
Debt combines noncurrent debt and current borrowings, using reported
totals ahead of components. Cash means cash and equivalents. D&A uses
reported depreciation and amortization (including depletion if combined)
or the sum of separately disclosed depreciation and intangible amortization.
Capex uses cash paid for property, plant and equipment, falling back to
productive assets, which can include software and other intangibles.

### Ratios

Use the latest completed fiscal year even when viewing quarterly statements.
Market cap here is a **valuation estimate**: latest USD quote × FY-end
common shares outstanding (or issued less treasury common shares).
Multiple listings sharing one CIK, a non-USD or missing quote, or a
reported split after year-end disable price ratios. Shares and EPS stay
on the original filing basis; split detection depends on SEC disclosures.

| Metric | Calculation |
| --- | --- |
| P/E, P/S | Price ÷ diluted EPS; market cap ÷ revenue |
| EV/EBITDA | (Market cap + debt − cash) ÷ (operating income + D&A) |
| Gross, operating, net margin | Corresponding profit ÷ revenue |
| Free cash flow (FCF), yield | Operating cash flow − capex; FCF ÷ market cap |
| Net debt/EBITDA | (Debt − cash) ÷ (operating income + D&A) |
| ROE | Net income ÷ average opening and closing equity |
| ROIC | Operating income × (1 − tax ÷ pretax income) ÷ average opening and closing invested capital (equity + debt − cash) |
| Revenue and diluted EPS CAGR | (Latest ÷ five years earlier) raised to 1/5, minus one |

Denominators and both balances for averages must be positive. Growth
requires six consecutive years with positive endpoints. Any reported
split between those endpoints makes as-filed EPS growth unavailable,
even if another split occurs after year-end. Missing results retain
the formula and explain what is needed.

### Screener coverage and calculations

`SCREEN` uses a fixed sample of USD listings in
[`UNIVERSE`](../api/meridian/screener.py): AAPL, AMD, AMGN, COST, DIS,
HD, KO, MCD, MSFT and NVDA. Selection favours available Yahoo history
and comparable US GAAP annual filings. This sample does not track an
index or represent the whole market. Coverage can change at the next
filing. Run `scripts/smoke.py --live-screener` against the local services
to see the number of available values per metric.

- One Yahoo history operation per due symbol requests two years of daily
  prices and corporate actions. Price is the latest USD close, which can
  still move during the session. Day change compares it with the previous
  close. Both use Yahoo's split-adjusted, dividend-unadjusted prices.
- Yield is the sum of reported cash dividends in the trailing 365 days
  divided by price, as a percentage. A reported series of zeros gives
  zero; a missing distribution column leaves a gap. Special dividends
  count.
- Distances are `100 × (price / extreme − 1)`, using daily highs and lows
  over the trailing 52 weeks through the latest session. The high distance
  is nonpositive and the low distance nonnegative. Both windows exclude
  their starting date. Require history back to the cutoff and at least
  240 observations in the 52-week window for distances and yield.
- RSI 14 uses dividend- and split-adjusted daily closes, the mean gains
  and losses of the first 14 changes, then Wilder smoothing. An entirely
  flat series reads 50. A gap over seven calendar days restarts the price
  history used for calculations. Shorter gaps may include missing sessions.
- Annual values use the [ratio rules](#ratios) above. The screen also
  withholds estimated market cap and P/E when Yahoo reports a later split,
  split history falls short of year-end, or the price predates the filing
  date. The filing date has day precision. P/E uses positive diluted FY
  earnings; cap uses FY-end shares and is displayed in billions of USD.
  When a price is stale, cap and P/E remain last-good estimates from that
  price; the row is dimmed and the market warning stays visible.

The browser requests one snapshot. On an empty cache the ten symbols
share one SEC ticker lookup, with at most ten Company Facts lookups and
ten Yahoo history operations before retries. These are provider operations;
the underlying client may issue more HTTP requests. Both queues use the
existing spacing, concurrency, retries and circuit breakers above. Yahoo
entries share one expiry, 15 minutes after the batch starts; a late
retry joins the current batch instead of starting another schedule.
EDGAR retains its shared 24-hour caches. There is no Stooq substitution:
the fallback lacks the required action history and verified price basis.
A failed refresh keeps the last good reading, marked stale with its own
dates and reason. Missing
market data still allows filing-only measures; missing SEC coverage still
allows market measures. See [refresh behaviour](architecture.md#data-flow-and-staleness-policy).

### Comparison

`COMP` uses the same Yahoo and EDGAR measures for two requested listings.
It shows the actual high and low behind the 52-week distances and preserves
the quoted currency or index unit. `SCREEN` still requires USD. Estimated
cap and P/E require USD prices and covered US filings. Dividend yield
requires an equity, ETF or mutual fund. Yahoo also returns zero-filled
dividend columns for instruments such as currency pairs. Those cells
stay empty. A price without filings still supports market measures.

For the chart each ticker also uses the existing two-year daily bar cache
(12 h). The comparison clips each series to 1, 3 or 12 calendar months
back from its last session, intersects the exchange-local dates and
requires two shared dates. No close is copied across a holiday or gap.
For each listing `index(t) = 100 × (close(t) / first shared close)`. This
aligns dates, not times of day. There is no FX conversion. Yahoo closes
include split and dividend adjustments; the Stooq end-of-day fallback
has unverified adjustments. Both price bases are labelled separately.
The table and last common observation can differ in time and basis.

Comparison CSV carries each indicator once per symbol (`kind=metrics`)
and each plotted input and index (`kind=close`). `omitted` counts invalid
bars removed from that source history before slicing. A missing line gets
a `history` record with its reason. Exports follow the same provider limits,
fallbacks and caches as [the API views](architecture.md#api-surface-data-service-v1).

## 4. FRED — macro series

`FRED_API_KEY` enables the macro views. Set a [free personal key](https://fred.stlouisfed.org/docs/api/api_key.html)
in `.env`. The API requests [five years of observations](https://fred.stlouisfed.org/docs/api/fred/series_observations.html)
and [published release dates](https://fred.stlouisfed.org/docs/api/fred/release_dates.html)
including dates with no data yet. A release schedule does not guarantee
availability on FRED. The IDs below are the entire public series set.

| ID | Reading | Schedule |
| --- | --- | --- |
| `DFEDTARU` | Upper bound of the Fed target range, % | FOMC decisions |
| `ECBDFR` | ECB deposit facility, % (direct ECB) | ECB decisions |
| `DFF` | Effective federal funds rate, % | H.15, release 18 |
| `DGS2`, `DGS10` | 2- and 10-year US constant maturity yields, % | H.15, 18 |
| `T10Y2Y` | Locally calculated 10Y minus 2Y, percentage points | H.15, 18 |
| `CPIAUCNS` | Monthly US CPI-U, unadjusted, year-over-year % (`units=pc1`) | CPI, 10 |
| `UNRATE`, `PAYEMS` | Monthly unemployment rate (%) and nonfarm employment (thousands of jobs), seasonally adjusted | Employment Situation, 50 |
| `GDP` | Quarterly nominal US GDP, seasonally adjusted annual rate, billions of dollars | GDP, 53 |
| `VIXCLS` | Cboe VIX close, points | Cboe, 200 |
| `DEXUSEU` | US dollars per euro | H.10, 17 |

Change is the latest actual reading less the previous actual reading
before display rounding. Changes in rates and inflation are percentage
points. Monthly and quarterly dates denote periods. A missing FRED value
(`.`) stays null. Explicit gaps always break the line. A Friday-to-Monday
step is continuous for yields, the spread, VIX and FX; calendar-day
rates also expect weekend observations. A missing latest reading is
identified alongside the last available value. The spread requires the
same observation date on both sides. A mismatch leaves it unavailable.

The [US Treasury par yield table](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve)
supplies the end-of-day curve. Maturities are categories (3M, 1Y, 2Y,
5Y, 10Y, 30Y) from a single row. No maturity is backfilled. If FRED
fails for 2Y or 10Y, that table also supplies the dated history when
it covers at least the last cached date. The source change is labelled.

**Local budgets:** SQLite cache and scheduled refresh every six hours.
One queue for all FRED series and calendars (500 ms between starts,
12 s operation deadline); ECB and Treasury have separate queues (1 s
between starts, 12 s and 7 s deadlines respectively). The five-year
ECB CSV has a 10 s network timeout. FRED and Treasury use 5 s. Each
allows two concurrent calls and at most one transient retry after 500 ms
within its deadline. A 429 pauses the source for at least 60 s, respecting
longer `Retry-After` seconds.
Three consecutive failures pause it for 60 s. A FRED access rejection
backs off for five minutes. Errors exclude upstream URLs and bodies.

This product uses the FRED® API but is not endorsed or certified by the
Federal Reserve Bank of St. Louis. See the [FRED® API Terms of Use](https://fred.stlouisfed.org/docs/api/terms_of_use.html)
and individual series restrictions, particularly Cboe data.

## 5. ECB / Federal Reserve — euro rates and calendars

The [ECB Data Portal](https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.DFR.LEV)
supplies daily deposit facility rates directly by SDMX CSV, without a key.
`api/meridian/decisions.json` lists the scheduled announcement dates from
the [Federal Reserve](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm)
through January 2028 and [ECB](https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html)
through December 2028. The [revised FOMC schedule](https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm)
excludes the strategy-only October 2027 meeting from policy decisions.
Review the file annually and on schedule changes. The UI explains when
the published schedule runs out.

Next date means strictly after the calendar's local day (New York for
FOMC, Frankfurt for ECB, US Central for FRED). Today's event is shown
separately. Dates can change and a decision can precede its effective rate.

## 6. News — Yahoo Finance RSS + Google News RSS

- **Coverage:** the API reads Yahoo Finance’s `rss/2.0/headline` and Google
  News’s US English RSS search. Ticker queries pair the Yahoo symbol with
  a quoted ticker and “stock” on Google. Market coverage pairs the S&P 500,
  Nasdaq Composite and Dow index feeds with “stock market”. The `rates`
  topic uses `^TNX`, `^IRX` and “interest rates”. These are search results.
  A match does not establish an issuer relationship; short symbols and
  non-US listings can produce noise or no coverage.
- **Attribution:** display the published title, link, publisher and time.
  Remove Google’s trailing attribution when it matches the source field.
  Where a direct link lacks a publisher, show the article’s host. Omit
  unattributed Google redirects and quote-page placeholders. Publication
  times come from timezone-aware RSS dates. The API never fetches article
  bodies. Google links may redirect through the aggregator. Both feeds
  are for a private personal reader; do not redistribute their content.
- **Budget:** no keys. Each endpoint has its own one-second spacing,
  seven-second request budget and one transient retry. A `429` pauses the
  source for `Retry-After` seconds or until its HTTP date, with a minimum
  of one minute and a maximum of seven days. Cache each source and query
  for 15 minutes. The header shows the last successful check; publishers
  and aggregators can introduce additional lag. A second view shares the
  same refresh. A failed refresh retains the last good items with their
  original check time; a missing source leaves the other usable. If
  neither has a saved result and both fail, the reader retries when
  the first source is due, using one minute for an unspecified delay.
  Each provider keeps its own cooldown.
- **Selection:** use the seven days through the most recent successful
  feed check. Keep the newest item for a matching article URL (ignoring
  tracking) or equal title tokens after normalizing case and punctuation.
  Keep signed numbers, currency symbols and percentages distinct. Show up
  to 20 inputs. Rewrites may survive deduplication. No coverage and an
  unreachable feed have different states.

## 7. FinBERT — headline sentiment

- **Model:** [ProsusAI/finbert](https://huggingface.co/ProsusAI/finbert/tree/0bc2ac10dda6929bcb1f77ccc43c7ec5c424f031),
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
  Setup downloads only the pinned configuration, vocabulary, tokenizer
  metadata and safetensors weights. The API verifies the weights against
  the published SHA-256 and checks the label order on first load. The
  weights remain on the host. See [setup](../README.md#optional-data-sources).
- **Runtime:** the `sentiment` extra installs Transformers and CPU
  PyTorch. Only explicit setup downloads the model. Inference uses local
  files and the displayed title alone. A missing model, failed batch or
  `SENTIMENT_MODEL=off` leaves the feed usable. There is no substitute
  classifier. The off setting also suppresses cached scores.
- **Interpretation:** positive, neutral and negative describe headline
  tone. Each probability is the highest of three softmax outputs; low
  confidence can still win. The distribution counts labels, giving each
  scored title equal weight. Unscored items stay visible and contribute
  to no class. These estimates cannot establish accuracy or predict a
  return. The underlying inputs stay accessible alongside the gauge.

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

### Earnings

`GET /earnings?symbols=AAPL,MSFT` accepts up to ten distinct normalized
symbols and returns one reading or error per symbol in request order.
The calendar checks the union of the local watchlist and the fixed
[screener sample](#screener-coverage-and-calculations), in serial groups
of five. Only the symbols go to the API. Unsent batches wait while the
tab is hidden.

Each cold lookup reads one [Yahoo Finance earnings page](https://finance.yahoo.com/calendar/earnings?symbol=AAPL)
through the pinned yfinance transport (`YfData.get`, eight rows). The
rendered table rounds times to hours and drops session and estimate
flags. The embedded `SP_EARNINGS` document supplies these fields and the
source offset. The adapter checks the document, column IDs, row shape,
ticker and timestamp. It bypasses the helper's undated page cache.
This is an unofficial format and the client interface is internal to
yfinance. A page change can break coverage. Personal use only.

- Unreported dates carry Yahoo's `dateisestimate` flag. “Scheduled”
  means Yahoo did not flag an estimate; issuer confirmation is unknown.
  `BMO` and `AMC` mean before open and after close. `≈` marks the feed's
  session reference time, which can differ from publication. `TAS`
  carries a time; `TNS` and unrecognised timing codes keep the original
  local date only. Missing timing or estimate flags stay unknown.
  An older report can lack actual EPS. The adapter excludes expired
  entries at lookup, collapses duplicate events and rejects conflicting
  details for the same timestamp.
- The previous EPS surprise is Yahoo's `epssurprisepct`, rounded to two
  decimal places for display alongside the source-local report date. Only
  the latest past row with a reported EPS qualifies. Missing percentages
  stay blank. Zero is valid. Forward EPS estimates and macro forecasts
  are omitted.
- A valid page may have no earnings, particularly for funds, indices
  and non-US listings. There is no extrapolation from past quarters.
  SQLite stores successful results, including empty ones, per symbol for
  six hours. `asOf` is lookup time. The existing [Yahoo queue](#request-limits-for-prices-and-search)
  also serves quotes, bars, search and screening: 350 ms between starts,
  two slots, four-second request timeout, seven seconds including queue
  time, one transient retry, 60-second rate-limit cooldown.

### Economic releases

`GET /calendar` returns the screener universe and four release schedules.
Each curated schedule's `asOf` is its review date (28 December 2026).
Review the source pages annually and whenever a timetable changes:

- The [Fed and ECB decision dates](#5-ecb--federal-reserve--euro-rates-and-calendars)
  use [14:00 New York](https://www.federalreserve.gov/newsevents/pressreleases/monetary20250905a.htm)
  and [14:15 Frankfurt](https://www.ecb.europa.eu/press/govcdec/mopo/html/index.en.html).
  They mark policy statements. Press conferences and rate effective
  dates can differ.
- [`bls.json`](../api/meridian/bls.json) records the 2027 US
  [CPI](https://www.bls.gov/schedule/news_release/cpi.htm) and
  [Employment Situation](https://www.bls.gov/schedule/news_release/empsit.htm)
  publication dates at [08:30 New York time](https://www.bls.gov/about-bls/dissemination.htm).
  These are published dates, including exceptions to regular patterns.
  Without `FRED_API_KEY`, all four schedules work locally.
- When configured, `FRED` release IDs `10` and `50` share the six-hour
  SQLite cache, in-flight jobs and budget of `MACRO`. FRED dates take
  precedence; only matching BLS dates receive a clock time. FRED's
  `asOf` is the calendar lookup time. If a successful FRED lookup has
  no usable dates left, the calendar shows the dated BLS schedule under
  its own name. An empty lookup needs no retry warning. The UI still
  flags failed refreshes and schedules with no remaining published date.

Both endpoints support `wait=true`. Expired readings keep the last
successful data, its original timestamp and a separate stale-since time.
The browser joins a pending refresh once. Failed readings retry after
a minute or a longer reported cooldown; the provider's cooldown also
applies to manual retries. Filters and countdowns run locally. Exact
times leave the list after the scheduled minute; session markers and
dates with no time stay through the displayed day. The calendar uses
14 civil days in `Europe/Berlin`, including today. A date without a
time stays on its source day.

## Local alerts

Checks join existing provider refreshes. The five-minute interval is
the minimum gap after a completed check. It leaves the shorter Yahoo
quote budget available to interactive views and reuses slower datasets.
No data provider receives a rule, threshold, local ID or history.

| Rule | Existing input | Limits |
| --- | --- | --- |
| Price / day change | [Yahoo quote](#1-yfinance--quotes-history-options-chains-calendars) (60 s) or Stooq daily (12 h) | Signed percentage since the previous close; no comparison without that close. A change of quoted unit stops price comparisons. |
| RSI 14 | [Screener market series](#screener-coverage-and-calculations) (15 min) | Daily closes, Yahoo only. No value with insufficient history. |
| Filing | [EDGAR submissions](#reading-filings) and ticker index (24 h each) | Up to 25 latest matches for one form or all five. No document download. An incomplete list cannot establish a baseline. |
| Earnings | [Yahoo calendar](#earnings) (6 h) | Inclusive Berlin dates, with the calendar’s precision and estimate rules. A new date may represent a rescheduling. |

Reject expired, refreshing, stale, future or regressing observations.
For prices, day changes and RSI the observation must be from the current
UTC date. Date-only observations keep the provider’s day. This conservative
cutoff can exclude an earlier session across midnight, weekends or holidays.
For filings and earnings, `asOf` is retrieval time, bounded by the cache
duration. A filing’s own date or the announced earnings date appears
in the event value. Source delays, changes between samples, late filings
older than the latest filing day and entries outside the provider’s
recent window can leave gaps.

## Provider contract (every source)

Timeout, bounded retry with backoff, circuit breaker, cache-first reads,
last-good retention, `asOf` + `source` on every payload, honest error codes.
A provider that cannot meet the contract does not ship.
