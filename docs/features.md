# Features — prioritised, with acceptance criteria

Each feature names its data source and a checkable acceptance criterion.
"Powerful" means depth of honest analysis, not panel count. Stages map to
`roadmap.md` slices.

## MVP (stage 1) — a terminal you can actually use daily

### F1 Command bar & routing
Source: local + `/search`. Criterion: typing a ticker, company name, or
function code (`MACRO`, `NEWS NVDA`, `HELP`) routes correctly with
autocomplete; keyboard-only path from launch to any panel; unknown input
yields a designed "not found" with near matches. Use `$DASH` to open the
listing and `DASH` for the dashboard. `NEWS DASH` takes the raw ticker.
An unavailable search has a distinct message and allows a direct ticker.

### F2 Security page: quote + chart
Source: yfinance (Stooq fallback). Criterion: price, change, delay label,
source + as-of in header; candlestick chart 1D/1W/1M/6M/1Y/5Y/MAX with
volume, crosshair OHLC readout, split/dividend-adjusted daily bars;
indicators SMA 50/200, EMA 20, RSI 14, MACD toggleable; phone width clean.

### F3 Fundamentals & ratios
Source: SEC EDGAR Company Facts. Criterion: income/balance/cash-flow
tables (annual + quarterly, 5+ years), computed P/E, P/S, EV/EBITDA,
gross/operating/net margin, FCF + FCF yield, net debt/EBITDA, ROE, ROIC,
revenue/EPS CAGR; every ratio shows its formula on hover/tap; non-EDGAR
symbols get an honest coverage state.

### F4 Watchlist
Source: quotes provider; storage local. Criterion: add/remove/reorder,
persisted locally, live-ish refresh while visible, day change + sparkline
per row, stale rows visibly muted; export/import JSON. Built in slice 3:
the list lives in browser local storage (max 50 symbols), sparklines are
one-month daily closes with source + as-of per row, export is a versioned
JSON file and import validates the whole file before replacing the list.
Files over 64 KiB, invalid entries and conflicts with a more recent edit
leave the saved copy intact. Blocked or corrupt storage disables edits
and offers Retry. Quote and history failures retain their own timestamps.
The dashboard adds the session strip: regular hours for Tokyo,
Frankfurt (Xetra), London and New York on a 24-hour band in the viewer's
time zone, DST-correct via IANA zones, labelled as excluding holidays
and early closes.

### F5 Macro dashboard
Source: FRED + ECB + US Treasury. Criterion: `MACRO` shows policy rates
(Fed/ECB), 2Y/10Y + 10Y–2Y spread, CPI YoY, unemployment, payrolls, GDP,
VIX and EUR/USD, each with a value, change, 5Y sparkline and next release
or decision date, plus the dated par yield curve. A missing FRED key
shows a configuration state and leaves the rest of the terminal usable.
The dashboard summarises dated values and changes for Fed and ECB rates,
the spread, CPI, unemployment and VIX, with a link to `MACRO`. A
missing release date has an explanation; a missing observation or
maturity leaves a gap. Each reading and the curve can fail independently.

### F6 News + sentiment
Source: Yahoo Finance RSS, Google News RSS and local FinBERT. Criterion:
`NEWS` and `NEWS NVDA` open market and ticker feeds. The dashboard and
security page link from their first four stories to the full input list.
Every headline names the publisher or article host and publication time
and links out. The model labels each scored title with its most probable
class and probability. The gauge names the model, scored count, total
headlines, seven-day window and distribution. The same title reuses its
saved score after restart. A missing model or `SENTIMENT_MODEL=off`
leaves headlines readable. A failed feed keeps its last successful
reading and reports the failure independently of the other feed.

### F7 Design system & states
Source: `design.md`. Criterion: light/dark, tokens implemented as CSS
variables, PanelState (ok/stale/error/empty) rendered for every panel,
keyboard model complete, `HELP` directory lists every function/shortcut.
The `?` sheet opens at the top and restores focus on close. Verify visible
keyboard focus, readable contrast, reduced motion and error recovery in
both themes, including phone widths. The dashboard’s single red marker
clears the session labels.

## Stage 2 — depth

### F8 Screener
Source: delayed Yahoo daily prices and distributions, SEC EDGAR annual
filings. `SCREEN` or `g s` opens the [fixed US sample](data-sources.md#screener-coverage-and-calculations).
Criterion: filter and sort by price, day change, estimated market cap,
P/E, dividend yield, distance from each 52-week extreme, RSI 14, net
margin, five-year revenue CAGR and net debt/EBITDA. Ranges intersect,
include both bounds and use unrounded values. Missing values sort last in
either direction and fail a range on that metric. Ticker breaks ties.
Filtering and sorting require no network requests. Clear one or all
ranges, open a ticker, and reach all columns on a phone. Show the
universe, delay, source, price date and filing basis, including stale or
failed inputs even if filters hide the affected rows. No recommendations.

### F9 Earnings & calendar
Source: [Yahoo earnings via yfinance, FRED releases and curated Fed,
ECB and BLS schedules](data-sources.md#9-calendars). `CAL` or `g c` opens
today and the next 13 Berlin dates. Criterion: show upcoming earnings
for the local watchlist and screener, marking watched tickers once,
alongside rate decisions, US CPI and the US employment situation.
Filter by earnings, watchlist, screener or macro without a fetch. Link
tickers to their security pages. Keep the original time and zone beside
Berlin time. Preserve date-only entries, before-open and after-close
markers, and distinguish estimated dates. Show a quiet countdown and
the previous reported EPS surprise with its date where supplied.

Expose source, check time, delay, expired coverage and per-source failures,
including on an empty or filtered list. Missing watchlist storage, an
absent FRED key or one failed ticker leaves other schedules usable.
Test Berlin midnight, daylight saving gaps and refresh while open.

### F10 Portfolio view (display only)
Source: [private API-host file](../README.md#private-portfolio) and the
existing quote cache. `PORT` and `g p` follow the function and initial
pattern of `WATCH` and `g w`. `$PORT` still opens the ticker.
Criterion: show symbol, available name, units, delayed or end-of-day
price with source and time, value and absolute and percentage day change.
An optional cost per unit enables unrealised gain/loss and its percentage.
Show value and daily change by currency. Distinguish missing quotes,
stale inputs, missing prior closes, unavailable configuration and an
empty file. No demo positions, editor, import UI or broker integration.

### F11 Filings reader
Slice 11: `FILE`, `FILE MSFT` or `g f` opens recent EDGAR submissions.
Link from each watchlist row, screener row and security page. Show the
newest 25 matches for all supported forms or one of 10-K, 10-Q, 8-K,
DEF 14A and Form 4. Include accession, filing date, reported period
when available and an EDGAR link. Keep list and document retrieval
times, delay, stale reasons and recovery visible independently.

On request, render the primary document as text, headings and tables.
Label truncated previews and preserve the original link on failure.
Exercise keyboard access, light and dark themes, narrow screens and
live filings. Form 4 is a document only. Insider analysis, full-text
search and a 13F viewer are outside this slice.

### F12 Comparison & export
Slice 10: `COMP` (`g v`, for versus) compares exactly two tickers from
the watchlist, screener or free entry. The local URL retains the pair and
1M, 3M or 1Y. Plot two distinguishable lines and expose both values at
the cursor. Use 100 at the first shared close, without filling missing
sessions or converting currencies. Keep the table usable with fewer
than two shared dates. Show all [F8](#f8-screener) measures plus the 52-week
range, with independent price, history and filing coverage.

**Export CSV** or `e` downloads watchlist quotes, the ordered screener
selection, comparison measures and indexed closes, or privately enabled
portfolio positions. Preserve source, observation time, delay, missing
values and stale reasons. A failed batch must not save a partial file.
Test gated access, keyboard use and downloads on desktop and phone.
Larger comparisons, arbitrary table exports and additional JSON formats
remain outside this slice.

### F13 Alerts (local)
`ALERT` and `g a` open the [private alert view](../README.md#local-alerts).
Create, pause, resume or delete up to ten local rules. Choose an inclusive
price, signed daily percentage change or RSI 14 threshold, new SEC filings
or a 1–30 day earnings window. Each check identifies its time and any
unavailable input. Each event identifies the rule, trigger time, observed
value, source, source time and delay. Keep the newest 50 events.

Check due rules every five minutes in the running API. Reuse the same
caches and rate limits as interactive reads. Verify one event per match
through repeated checks, failures, restarts and concurrent edits.
Neither stale nor unavailable inputs can create or reset a match. Show
new activity in the terminal and offer local browser notifications with
explicit permission. Keep rule management and history private by default.

## Stage 3 — power, if the base earns it

### F14 Options viewer
Source: yfinance chains. Criterion: chain table with IV, open interest,
Greeks computed locally (Black–Scholes, assumptions shown); delayed-data
warning prominent. Honest limit: free options data is thin and delayed —
display and education, not execution-grade.

### F15 Backtest-lite
Criterion: rule-based strategy on daily bars (e.g. SMA crossover) with
fees/slippage inputs, equity curve, drawdown, trade list; survivorship
and lookahead warnings built into the UI. Education tool, labelled so.

### F16 Macro regime panel
Criterion: curated FRED composites (curve, spreads, labour, inflation
trend) as small multiples with plain-language "what this measures" notes;
no recession-probability theatre without methodology shown.

### F17 AI briefing (optional, local-first)
Criterion: optional summary of the day's watchlist headlines/filings via a
user-configured model endpoint; sources cited per sentence; off by
default; never advice-shaped output. Only if F1–F13 are solid.

## Explicitly out of scope

Trading/order entry · broker APIs · real-time data claims · social feeds ·
accounts/multi-user · price predictions · "AI signals" · public hosting on
scraped data.
