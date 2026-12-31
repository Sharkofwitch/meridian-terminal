# Meridian

A local, keyboard-driven market terminal in the [szark.org](https://szark.org)
design language. Display only. Slice 12 adds local alerts, the final
feature of Stage 2, following the [SEC filings reader](https://github.com/Sharkofwitch/meridian-terminal/pull/14).
See the [roadmap](docs/roadmap.md) for the slice history.

| Open | View |
| --- | --- |
| `DASH` | Dashboard with local trading hours, watchlist, macro summary and headlines |
| `WATCH` | Browser-local watchlist with delayed quotes and one-month sparklines |
| `PORT` | [Read-only portfolio](#private-portfolio) with daily changes and totals by currency |
| `AAPL` or a company name | Security, candlestick chart, indicators, SEC statements and ratios |
| `MACRO` | Rates, economic series, release dates and Treasury yield curve |
| `NEWS` or `NEWS NVDA` | Market or ticker headlines with optional local sentiment analysis |
| `SCREEN` | Screener with eleven sortable, filterable metrics for ten US stocks |
| `COMP` or `COMP AAPL MSFT 3M` | [Two listings](#comparison-and-csv) with indexed closes and side-by-side metrics |
| `FILE` or `FILE MSFT` | [Recent SEC filings](#sec-filings) by form, with a text reader and EDGAR originals |
| `CAL` | Earnings and economic calendar for the next 14 Berlin dates |
| `ALERT` | [Private local alerts](#local-alerts) for prices, day changes, RSI, filings and earnings |
| `HELP` | Function directory and keyboard shortcuts |

## Quickstart

You need Git, a POSIX shell, OpenSSL and Docker with the Compose plugin
(`docker compose up --wait`). Start Docker, then run:

```bash
git clone https://github.com/Sharkofwitch/meridian-terminal
cd meridian-terminal
sh scripts/init-env.sh
# On small machines, set SENTIMENT_MODEL=off before building.
docker compose up --build --wait
```

Open [Meridian](http://127.0.0.1:3000) when the command returns. Check the
session strip and **Meridian API reachable** in the footer. Press `/`,
type `AAPL` and press Enter for a delayed quote and chart. `HELP` opens
the directory. You can use these views and `NEWS` without provider keys.

The setup script creates a private `.env` from `.env.example`, generates
`API_SHARED_SECRET` and refuses to overwrite an existing file. Run it once.
Compose passes the secret to the API and the web proxy. The proxy adds
`X-Meridian-Key` server-side; the key never reaches the browser. Keep
`.env` out of version control.

The services run in the background. Use `docker compose ps` to check
their health, `docker compose logs` for startup errors and `docker compose down`
to stop and remove the containers. The `market-data` volume keeps the cache,
downloaded model and any local alert rules and history. Run
`docker compose up --build --wait` to start again or apply changes to `.env`.

## Optional data sources

For **financial statements and filings**, set `SEC_USER_AGENT` in `.env`. Use the
application name followed by a space and your real contact email, in
quotes. EDGAR requires this identification. Without it the panel explains
how to configure a contact.

For **macro data**, put a [free FRED API key](https://fred.stlouisfed.org/docs/api/api_key.html)
in `FRED_API_KEY` in the same `.env`. Only the API container receives the provider
key. With no key, both macro views explain how to enable them and the
API makes no macro requests. Other panels work independently.

**News works without provider keys or model weights.** `NEWS` opens the market
feed; `NEWS NVDA` opens a ticker feed. The dashboard and security pages
show the first four headlines. Each title opens the publisher’s story
in a new tab, sometimes via Google News. The panel timestamp is the
latest successful feed check; individual times are publication times.
Feeds are cached independently for 15 minutes.

For **local headline tone**, keep `SENTIMENT_MODEL=ProsusAI/finbert` in
`.env`. With the API image built, run this once:

```sh
docker compose run --rm --no-deps api .venv/bin/python -m meridian.providers.finbert
```

This downloads [FinBERT](https://huggingface.co/ProsusAI/finbert)
(about 438 MB of weights, personal non-commercial use) into the local
volume and checks an example. Reopen `NEWS` to see the scores. Model
loading and inference run in the background. The feed stays readable
during setup and failures. `SENTIMENT_MODEL=off` skips the runtime at
build time and hides any saved scores; rebuild after changing the setting.

Each label shows the model’s probability for its most likely class.
The distribution counts only scored titles among the newest 20 distinct
headlines in the seven days ending at the last feed check. Read the
inputs alongside the counts. See [coverage and limitations](docs/data-sources.md#6-news--yahoo-finance-rss--google-news-rss).

The homelab API deployment behind Cloudflare Tunnel is documented in
[docs/homelab.md](docs/homelab.md).

## Using Meridian

`/` or `Ctrl+K` (`⌘ K` on Mac) focuses the command bar. Enter `AAPL`,
`MSFT`, `SAP.DE` or `^GSPC`, or type `Apple` and select a listing with the arrow keys
and Enter. A function takes precedence over a ticker: `DASH` opens the
dashboard, `$DASH` opens the listing and `NEWS DASH` opens its headlines.
Outside a text field, press `?` for shortcuts or `g` followed by `d`, `w`,
`p`, `s`, `v`, `f`, `m`, `c`, `n`, `a` or `h` for dashboard, watchlist, portfolio,
screener, comparison, filings, macro, calendar, headlines, alerts or help.
Escape dismisses the current overlay, exits a field or returns to the dashboard.

The **session strip** shows regular Monday–Friday hours (Tokyo
09:00–11:30 and 12:30–15:30, Frankfurt/Xetra 09:00–17:30, London
08:00–16:30, New York 09:30–16:00, each in exchange-local time) drawn
on your local day, with open sessions in sage and the red point at now.
It is daylight-saving correct, and it says in its header what it does
not know: holidays and early closes are not included.

The **watchlist** (`WATCH`, or the dashboard panel) holds up to 50
tickers in this browser's local storage. Symbols and search terms go to
the API and data providers for lookups. The saved list and its added dates
stay in this browser. Add a ticker in the panel or with **Add to watchlist**
on a security page. Reorder with ↑/↓ and remove with ×. Each row shows
the delayed price, day change and a one-month
sparkline from real daily closes, with source and timestamp per row,
and refreshes in batches while the panel is visible (quotes once a
minute, sparklines every 15 minutes). The API caches daily bars for 12 hours.
A stale reading or transient failure retries after a minute or a longer
provider cooldown. Only the affected price or sparkline dims. A previous
session's close can still be the latest reading. One close alone cannot
make a sparkline.

In `WATCH`, **Export JSON** downloads `meridian-watchlist.json`.
**Import JSON** replaces the list with a Meridian export or a ticker array
such as `["AAPL","SAP.DE"]` (up to 64 KiB and 50 entries). The first copy of
each symbol wins. An empty array clears the list. An invalid file or an
edit detected during import leaves the saved list intact. If storage is
blocked, allow site storage and choose **Retry**. A damaged list stays
untouched. **Clear** asks for confirmation; clearing site data also removes
the list. Keep an export for recovery.

Open the **screener** with `SCREEN` or `g s`. The fixed sample covers
ten US stocks. Select a metric, enter a minimum, a maximum or both and
choose **Apply**. For example, filter for a price up to 200 USD and a
dividend yield of at least 1%. Each additional range narrows the result.
Select an applied range to remove it, or use **Clear filters**. Choose
a column heading to sort, then choose it again to reverse. On a phone,
use **Sort by**, the direction arrow and **All metrics**. Select a ticker
to open its security page.

Prices are delayed and cached for 15 minutes. Set `SEC_USER_AGENT` for
annual figures, cached for 24 hours. The market columns work without it.
**Universe and calculations** explains the sample and missing values.
See [sources and limits](docs/data-sources.md#screener-coverage-and-calculations).

Open **Macro** with `g m`, `MACRO`, or **Open macro** on the dashboard.
The full table shows policy rates, the US yield spread, inflation, labour
data, GDP, VIX and EUR/USD. Compare the latest two observations, scan
five-year histories and check the next scheduled release or policy
decision. Dates beside values identify the observation period. The
separate end-of-day yield curve uses six maturities from a single
Treasury publication. Missing readings leave gaps. Data refreshes every
six hours; a failed refresh marks the affected reading stale with its
original date and a retry control. See [sources, units and calendars](docs/data-sources.md#4-fred--macro-series).

`CAL` or `g c` opens the **calendar** for today and the next 13 days in
Europe/Berlin. Filter locally by earnings, watchlist, screener or macro.
Select a ticker to open its security page (`$CAL` for the listing).
Times include the original zone. `≈` marks a before-open or after-close
session with no precise publication time. Estimated dates are labelled.
**Sources and coverage** lists each next known date, even beyond the
window. Fed, ECB, US CPI and employment schedules work without an API
key. A configured FRED key refreshes the US release dates. See
[calendar coverage and expiry](docs/data-sources.md#9-calendars).

Use `1`–`7` for **1D, 1W, 1M, 6M, 1Y, 5Y, MAX**. Toggle SMA 50/200,
EMA 20, RSI 14 and MACD with the buttons. Hover or tap a candle to see
its values, or Tab to the plot and use the arrow keys, Home and End.
Each panel shows the source and time of its own reading. If a refresh
fails, the last saved values remain visible with a stale label and Retry.

For a covered issuer such as `AAPL`, `MSFT` or `KO`, scroll below the
chart. Switch between **Annual** and **Quarterly**, use **Older** and
**Newer** to page through all three tables, and follow a dated filing link
to EDGAR. Hover, focus or tap a ratio to see its formula and any missing
inputs. Ratios stay on the latest completed fiscal year. [Coverage and
calculation rules](docs/data-sources.md#3-sec-edgar--fundamentals-filings-insider-data)
explain the year-end share count, five-year growth and split handling.

## Local alerts

**Off by default.** Enable alerts only on a private installation. Everyone
who can reach that frontend can read, create, pause and delete the same
rules. The API key identifies the web service. There are no individual
accounts. Set `ALERTS_WEB=private` in `.env` and run
`docker compose up --build --wait`. Standalone installations need that
setting on both services. `PORTFOLIO_WEB` is independent.

Enter `ALERT` or press `g a` (`$ALERT` opens the ticker). Enter a ticker,
choose a rule and select **Add alert**. For example, choose an earnings
window of 7 days to include today and the next seven Berlin dates.
Up to ten rules fit, including paused rules. **Pause** stops checks;
**Resume** schedules a new check. Confirming **Delete** also removes
that rule’s history.

| Rule | When an entry appears in the history |
| --- | --- |
| Price | At or above / at or below your threshold in the listing’s quoted unit. |
| Day change | Signed percent from the previous close, at most once per UTC quote date. Use a negative threshold for a drop. |
| RSI 14 | At or above / at or below your value from 0 to 100, using the screener’s daily series. |
| New filing | A new EDGAR accession after the first complete check or the first after resume. Select one supported form or all five. Requires `SEC_USER_AGENT`. |
| Earnings | Once per upcoming date, through the next 1–30 days. An estimate may move. |

Price and RSI can match on the first check. Another match requires a
valid reading on the other side of the threshold in between. A missing
or stale input shows **Cannot check** and leaves earlier matches intact.
Price, day change and RSI require a reading dated today in UTC, so closed
markets can be unavailable. See [source timing and limits](docs/data-sources.md#local-alerts).

The running API checks new or resumed rules promptly, then every five
minutes, even with no browser open. This leaves room in the shared
provider budgets. **Data is delayed**: the interval does not shorten
cache lifetimes, and events between checks can be missed. The history
shows the newest 50 entries with the trigger time, rule, value, source,
observation or retrieval time and delay. Rules and history live in
`DATA_DIR/alerts.sqlite`, separate from `market.sqlite`. Keep that file
and its volume private. Disabling alerts stops checks and preserves the file.

An open tab checks for new entries every minute and shows a notice.
**Enable browser notifications** also allows a generic local message on
supported browsers after permission. Keep a tab open; background tabs
can be throttled. No email, push service or external notification account
is involved. Only normal provider lookups leave the installation.

## SEC filings

Enter `FILE MSFT` or follow **Filings** on a security page, in the watchlist
or in the screener. `FILE` and `g f` use the current security when opened
from its page and default to AAPL elsewhere. Change the ticker in the panel
and press Enter. Use `$FILE` to look up a listing that shares the command.

Choose **All five** or filter by 10-K, 10-Q, 8-K, DEF 14A or Form 4. The
list shows up to 25 matches, newest first, from EDGAR’s recent submissions.
Filing date and report date are separate; a dash means no report date was
provided. The panel time is the last successful retrieval. The list and
documents can each lag by 24 hours; stale data carries its own warning.

Choose **Read** for the primary document. **Back to filings** returns focus
to the selected entry. Open **Document headings** to jump within long
reports. Headings and tables use Meridian’s typography.
Wide tables scroll within the reader. A **Truncated preview** stops at the
first [reading limit](docs/data-sources.md#reading-filings). Use the EDGAR
link for the full primary document or the filing index for unsupported
formats. Exhibits are outside the reader.
Form 4 is displayed as filed, without transaction analysis.

## Comparison and CSV

Open `COMP` or press `g v` (versus; `g c` opens the calendar). The initial
pair is AAPL and MSFT over three months. Type two different tickers or use
**Lists** beside either field to choose from this browser’s watchlist or
the screener. Choose **Compare**, then **1M**, **3M** or **1Y**. The URL
keeps the applied pair and range. You can also enter `COMP SAP.DE AAPL 1Y`
directly. `$COMP` opens the ticker.

The solid and dashed lines both start at 100 on the first shared trading
date. Each subsequent level is `100 × close / starting close` in that
listing’s own currency. Only dates with both closes are plotted. Tab to
the chart and use ←/→, Home or End to read both values. **No currency
conversion.** Trading hours, holidays, quote times and price adjustments
can differ. Yahoo daily history is split and dividend adjusted; the Stooq
fallback is end of day with unverified adjustments. The table uses the
[screener’s price and filing rules](docs/data-sources.md#screener-coverage-and-calculations)
and shows the 52-week range. Delayed prices can move during the session.
Missing filings or short histories leave gaps.

Choose **Export CSV** or press `e` outside a field or dialog:

| View | Contents |
| --- | --- |
| `WATCH` | Quotes and day changes in watchlist order. Keep **Export JSON** for restoring the list. |
| `SCREEN` | All metrics for the filtered rows in their current sort order, including columns collapsed on phones. |
| `COMP` | Two `metrics` rows and `close` rows with date, source close and `index100`. A `history` row explains missing series. |
| `PORT` | Positions, unit costs and valuations, only with [private access](#private-portfolio). Keep the downloaded file private. |

Exports read the same caches again. A refresh can change values between
display and download. The first two lines give `# source:` and `# asOf:`
for assembly. Skip these lines when importing as a comma-separated UTF-8
table. Each reading has its own source, date and delay. Empty cells mean
unavailable; `staleSince` and `issue` retain warnings. Percentages use
percentage units, and market cap is in USD before display scaling.

## Private portfolio

`PORT` or `g p` opens the portfolio. `$PORT` opens the listing. The panel
starts empty and has no editor. The API reads a local file on each request.

**Keep access private.** Anyone who can reach an enabled web service can
read the positions. The shared API key protects the API connection; it
does not identify the person at the keyboard. Leave `PORTFOLIO_WEB` unset
on shared or public frontends. Anyone with the API key can read the file's
positions directly, even when web access is off.

1. On the API host, copy [config/portfolio.example.json](config/portfolio.example.json)
   to `config/portfolio.json`. The latter is gitignored. Compose mounts
   `config/` read-only. Restrict access to the owner and the API process
   (the container runs as `nobody`). Keep unrelated files out of this directory.
2. Replace the placeholders. Use a JSON array with one object per
   listing, up to ten distinct tickers in one quote batch, UTF-8, 64 KiB
   maximum. Use `[]` for an empty list.

   | Field | Format |
   | --- | --- |
   | `symbol` | Uppercase ticker string, including the listing suffix where needed |
   | `quantity` | Positive JSON number of units; fractions allowed |
   | `costBasis` | Optional positive JSON number: average cost **per unit**, in the quote's currency and unit |

   Remove the quotes around numeric placeholders. Omit `costBasis` if
   unknown. Both numbers must be between `0.00000001` and `1000000000000`.
   Duplicate tickers, repeated or unknown fields and invalid numbers
   reject the whole file. Keep quantities and unit costs adjusted for splits.
3. Only on a private installation, set `PORTFOLIO_WEB=private` in `.env`
   and apply it with `docker compose up --build --wait`. For standalone
   use, set it on the web process for viewing and on both web and API for
   CSV. The API also requires this opt-in for direct CSV requests. File edits
   appear at the next visible refresh or on reopening `PORT`. Removing the
   file clears the view.

Each row shows the delayed or end-of-day quote with its own source and
time. Day change compares each listing with its previous close. Gain/loss
uses the optional unit cost and excludes dividends, fees and taxes.
Values stay in the quoted unit. Missing prices yield labelled subtotals;
a missing previous close leaves the corresponding daily total blank.
See [calculations and privacy](docs/architecture.md#portfolio).

## Standalone development

Use Node.js 24, pnpm 10 (version in `web/package.json`) and uv. uv installs
Python 3.12 if needed. In a fresh checkout run `sh scripts/init-env.sh`
once as above. If you already have `.env`, keep it and check that
`API_SHARED_SECRET` is set. Stop any running Compose stack first.
From the repository root in separate terminals:

```sh
# API on 127.0.0.1:8000
uv run --env-file .env --project api --locked uvicorn meridian.main:app --app-dir api --reload --reload-dir api
```

For scoring in standalone mode, use these commands **instead of the API
command above**. The first is a one-time download. Both commands use the
same `DATA_DIR` and install the optional CPU runtime.

```sh
PYTHONPATH=api uv run --env-file .env --project api --locked --extra sentiment python -m meridian.providers.finbert
uv run --env-file .env --project api --locked --extra sentiment uvicorn meridian.main:app --app-dir api --reload --reload-dir api
```

```sh
# Web: export only the proxy settings from root .env
. ./.env
export API_SHARED_SECRET API_URL PORTFOLIO_WEB ALERTS_WEB
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

Open the same [local dashboard](http://127.0.0.1:3000). Stop each dev
server with `Ctrl+C`.

`/health` checks the web app. `/api/health` reaches FastAPI through the
same-origin proxy (`API_URL`, default `http://127.0.0.1:8000`), which adds
`X-Meridian-Key` from `API_SHARED_SECRET` server-side. Direct API calls
need that header; without it every route except `/health` returns `401`.
The schema at `127.0.0.1:8000/openapi.json` requires the header too:
`curl -H "X-Meridian-Key: $API_SHARED_SECRET" http://127.0.0.1:8000/openapi.json`.
Standalone data defaults to `./data/`. To supply `DATA_DIR`,
`SEC_USER_AGENT`, `STOOQ_API_KEY`, `FRED_API_KEY`, `SENTIMENT_MODEL` or `API_SHARED_SECRET`, use
`.env.example` as a template and `--env-file .env` (API/live smoke) or
source `.env` and export the proxy settings (web). Compose passes provider
settings to the API, shares the proxy secret and uses its named volume.

## Checks

With the services running and web dependencies installed:

```sh
uv run --directory api --locked ruff check . ../scripts
uv run --directory api --locked ruff format --check . ../scripts
uv run --directory api --locked mypy
uv run --directory api --locked pytest -q
uv run --project api --locked python scripts/smoke.py
pnpm --dir web generate    # refresh lib/api.d.ts from FastAPI
pnpm --dir web lint
pnpm --dir web typecheck
pnpm --dir web exec playwright install chromium webkit
pnpm --dir web test
```

The browser suite uses Chromium at desktop and phone widths and WebKit at
phone width. CI checks the generated types for drift, builds both images
and exercises Compose. Default checks use local fixtures for market data.
For personal verification against external providers, run the probes
separately. Browser examples use `desktop`; repeat with `phone` and
`webkit-phone` in separate minutes to stay within the API limit of
60 authenticated requests per minute per client.

```sh
# Omit --env-file .env to skip the direct SEC check without a contact.
uv run --env-file .env --project api --locked python scripts/smoke.py --live
LIVE_MARKET=1 pnpm --dir web test tests/market.spec.ts --project=desktop --grep 'live '
# With SEC_USER_AGENT configured on the API:
LIVE_EDGAR=1 pnpm --dir web test tests/fundamentals.spec.ts --project=desktop --grep 'live '
uv run --project api --locked python scripts/smoke.py --live-filings
LIVE_FILINGS=1 pnpm --dir web test tests/filings.spec.ts --project=desktop --grep 'live '
# Isolated empty test installation only, ALERTS_WEB=private on both services:
LIVE_ALERTS=1 pnpm --dir web test tests/alerts.spec.ts --project=desktop --grep 'live '
uv run --env-file .env --project api --locked python scripts/smoke.py --live-screener
LIVE_SCREENER=1 pnpm --dir web test tests/screener.spec.ts --project=desktop --grep 'live '
uv run --env-file .env --project api --locked python scripts/smoke.py --live-compare
LIVE_COMPARE=1 pnpm --dir web test tests/compare.spec.ts --project=desktop --grep 'live '
# Calendar and Yahoo earnings; no key required:
uv run --project api --locked python scripts/smoke.py --live-calendar
LIVE_CALENDAR=1 pnpm --dir web test tests/calendar.spec.ts --project=desktop --grep 'live '
# Macro probes only: ECB and Treasury, plus FRED when configured.
uv run --env-file .env --project api --locked python scripts/smoke.py --live-macro
# With FRED_API_KEY configured on the API:
LIVE_FRED=1 pnpm --dir web test tests/macro.spec.ts --project=desktop --grep 'live '
# Market and ticker RSS through the running API:
uv run --project api --locked python scripts/smoke.py --live-news
LIVE_NEWS=1 pnpm --dir web test tests/news.spec.ts --project=desktop --grep 'live '
```

The script reports the result of a direct AAPL probe for each provider
and checks the proxied quote, history and search. A failed Stooq probe
is reported separately. The live browser test expects Yahoo coverage of
the four example symbols and checks an unknown ticker, all chart ranges
and indicators. With a contact configured, the script also resolves
Apple’s CIK and checks direct and proxied Company Facts. `LIVE_EDGAR`
exercises the histories and formulas for the three example issuers and
the coverage state for `SAP.DE`. The separate `--live-filings` probe checks
the five filtered AAPL lists and their newest documents through the proxy.
`LIVE_FILINGS` exercises the same forms in the browser. `LIVE_ALERTS`
requires an empty, disposable `DATA_DIR`. It adds a BTC-USD rule, checks
the notice in `HELP`, verifies the Yahoo reading after reload and deletes
the test rule and its event. A failed run can leave the rule active.
`--live` includes the screener and macro
probes. `--live-screener` reports coverage per metric without printing
prices. `LIVE_SCREENER` checks the same universe and applies a P/E filter.
`--live-calendar` (included in `--live`) counts schedules, upcoming earnings
dates, estimates and past EPS surprises. `LIVE_CALENDAR` opens the calendar
with a sample watchlist and checks coverage and the watchlist filter.
`--live-macro` checks the public ECB and Treasury sources directly.
With a key in `.env`, it also checks FRED and all rows through the proxy.
`LIVE_FRED` exercises the configured browser view. `--live` also includes
`--live-news`, which checks both RSS sources, publication times, unique
inputs and the scoring state. Screenshots go to `web/test-results/`.
Keep live captures private.

## Architecture in one paragraph

Two services in one repo: a **Next.js / TypeScript** web app (the terminal
UI, deployable to Vercel) and a **Python / FastAPI** data service (yfinance,
SEC EDGAR, FRED, news RSS, FinBERT — all Python-native), with a **SQLite**
cache between the data service and the outside world so rate limits and
latency stay boring. Details and reasoning: [docs/architecture.md](docs/architecture.md).

## Documentation

| Document | Contents |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Working instructions for the model building this |
| [docs/architecture.md](docs/architecture.md) | Stack, data flow, caching, failure states |
| [docs/data-sources.md](docs/data-sources.md) | Every source: payload, limits, auth, fallback |
| [docs/design.md](docs/design.md) | szark.org design language as terminal tokens |
| [docs/features.md](docs/features.md) | Prioritised feature list with acceptance criteria |
| [docs/roadmap.md](docs/roadmap.md) | Build order in verifiable units |
| [docs/homelab.md](docs/homelab.md) | Homelab API: Cloudflare Tunnel, backup, rotation, troubleshooting |
| [docs/prompt-fuer-gpt.md](docs/prompt-fuer-gpt.md) | Copy-paste prompts for the building model |
| [docs/model-choice.md](docs/model-choice.md) | Which model / thinking level, and why |

## Data sources

yfinance (quotes, history, earnings) · SEC EDGAR (Company Facts, submissions and documents) · FRED
(macro) · Yahoo/Google News RSS (headlines) · FinBERT via Hugging Face
(sentiment) · Stooq (daily fallback) · Treasury (yields) · ECB / Federal
Reserve (rates, calendar) · BLS (release dates). Full matrix with limits and fallbacks:
[docs/data-sources.md](docs/data-sources.md).

## Honest limits

- **yfinance is a grey zone.** It scrapes Yahoo Finance endpoints; Yahoo's
  terms do not bless redistribution. Fine for personal, local use; do not
  build a public product on it without a licensed source. Stooq is the
  documented fallback.
- **Delay varies.** Yahoo can omit an exact delay. Stooq supplies end-of-day
  data only and may require verification or a free key. The terminal keeps
  the last good reading if both sources fail. See [coverage and timing](docs/data-sources.md).
- **Headline tone is model output.** A classifier can miss context or
  misread neutral language. Its probabilities describe the title alone.
  RSS search can also match unrelated companies, especially short tickers.
  Keep the feeds and model for personal, non-commercial use.
- **Fundamentals cover USD US GAAP 10-K and 10-Q data.** Only reported or
  reproducible values appear. Missing cells show a dash. Foreign listings,
  indices and unsupported filings can still have prices and charts.

## License

MIT — see [LICENSE](LICENSE). Data remains subject to each source's terms.

This product uses the FRED® API but is not endorsed or certified by the
Federal Reserve Bank of St. Louis. By using Meridian with FRED enabled,
you agree to the [FRED® API Terms of Use](https://fred.stlouisfed.org/docs/api/terms_of_use.html).
Series owners may restrict redistribution. Use your own key for personal use.
