# Meridian

A local, keyboard-driven market terminal in the [szark.org](https://szark.org)
design language. Display only. The dashboard opens with the session
strip — Tokyo, Frankfurt, London and New York regular hours as a
24-hour band on your local day — followed by your watchlist, a macro
summary and market headlines. Look up a company, inspect a delayed quote,
compare price and volume on a candlestick chart, check financial statements
and ratios against SEC filings and see how a local model classifies each
headline. `HELP` opens the function directory.

## Quickstart

With Docker and the Compose plugin, from a clean checkout:

```bash
git clone https://github.com/Sharkofwitch/meridian-terminal
cd meridian-terminal
cp .env.example .env
# Edit .env and set API_SHARED_SECRET (for example: openssl rand -hex 32).
# On small machines, set SENTIMENT_MODEL=off before building.
chmod 600 .env
docker compose up --build
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). `API_SHARED_SECRET` is
required: every API route except `/health` requires the matching
`X-Meridian-Key` header, and the Next.js proxy adds it server-side from its
environment. The key never reaches the browser. Compose reads the value
from the gitignored root `.env` and passes it to both the API and the web
proxy; never commit `.env`.

For **financial statements**, also set `SEC_USER_AGENT` in `.env`. Use the
application name followed by a space and your real contact email, in
quotes. EDGAR requires this identification. Run `docker compose up
--build` again after changing it. Without a contact the panel explains how
to configure one.

For **macro data**, put a [free FRED API key](https://fred.stlouisfed.org/docs/api/api_key.html)
in `FRED_API_KEY` in the same `.env` and recreate the API with
`docker compose up --build`. Only the API container receives the provider
key. With no key, both macro views explain how to enable them and the
API makes no macro requests. Other panels work independently.

**News works without provider keys or model weights.** `NEWS` opens the market
feed; `NEWS NVDA` opens a ticker feed. The dashboard and security pages
show the first four headlines. Each title opens the publisher’s story
in a new tab, sometimes via Google News. The panel timestamp is the
latest successful feed check; individual times are publication times.
Feeds are cached independently for 15 minutes.

For **local headline tone**, keep `SENTIMENT_MODEL=ProsusAI/finbert` in
`.env`. With the API image built, run this once from another terminal:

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

`/` or `Ctrl+K` focuses the command bar. Enter `AAPL`, `MSFT`, `SAP.DE`
or `^GSPC`, or type `Apple` and select a listing with the arrow keys
and Enter. `HELP` opens the directory; `?` shows shortcuts. `g d`,
`g w` and `g m` jump to dashboard, watchlist and macro.

The **session strip** shows regular Monday–Friday hours (Tokyo
09:00–11:30 and 12:30–15:30, Frankfurt/Xetra 09:00–17:30, London
08:00–16:30, New York 09:30–16:00, each in exchange-local time) drawn
on your local day, with open sessions in sage and the red point at now.
It is daylight-saving correct, and it says in its header what it does
not know: holidays and early closes are not included.

The **watchlist** (`WATCH`, or the dashboard panel) holds up to 50
tickers in this browser's local storage — nothing is uploaded. Add a
ticker in the panel or with **Add to watchlist** on a security page,
reorder with the ↑/↓ buttons, remove with ×; every control is reachable
by Tab. Each row shows the delayed price, day change and a one-month
sparkline from real daily closes, with source and timestamp per row,
and refreshes in batches while the panel is visible (quotes once a
minute, sparklines every 15 minutes; a stale or failed reading retries
after a minute, and a chunk already refreshing is re-read once with
`wait=true`). A stale row mutes and says since when; a dead source
errors in its row only. **Export JSON**
downloads `meridian-watchlist.json`; **Import JSON** validates the
whole file before replacing the list, so a bad file changes nothing.
The list survives reloads; clearing site data or **Clear** removes it.

Open **Macro** with `g m`, `MACRO`, or **Open macro** on the dashboard.
The full table shows policy rates, the US yield spread, inflation, labour
data, GDP, VIX and EUR/USD. Compare the latest two observations, scan
five-year histories and check the next scheduled release or policy
decision. Dates beside values identify the observation period. The
separate end-of-day yield curve uses six maturities from a single
Treasury publication. Missing readings leave gaps. Data refreshes every
six hours; a failed refresh marks the affected reading stale with its
original date and a retry control. See [sources, units and calendars](docs/data-sources.md#4-fred--macro-series).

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

Stop with `Ctrl+C` and run `docker compose down` to remove the containers.
The `market-data` volume retains the local SQLite cache across restarts.
Search terms and symbols go to the providers and are cached locally.

## Standalone development

Use Node.js 24, pnpm 10 (version in `web/package.json`) and uv. uv installs
Python 3.12 if needed. Copy `.env.example` to `.env` and set
`API_SHARED_SECRET` first. From the repository root in separate terminals:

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
export API_SHARED_SECRET API_URL
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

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
For personal verification against external providers:

```sh
# Omit --env-file .env to skip the direct SEC check without a contact.
uv run --env-file .env --project api --locked python scripts/smoke.py --live
LIVE_MARKET=1 pnpm --dir web test
# With SEC_USER_AGENT configured on the API:
LIVE_EDGAR=1 pnpm --dir web test tests/fundamentals.spec.ts
# Macro probes only: ECB and Treasury, plus FRED when configured.
uv run --env-file .env --project api --locked python scripts/smoke.py --live-macro
# With FRED_API_KEY configured on the API:
LIVE_FRED=1 pnpm --dir web test tests/macro.spec.ts
# Market and ticker RSS through the running API:
uv run --project api --locked python scripts/smoke.py --live-news
LIVE_NEWS=1 pnpm --dir web test tests/news.spec.ts
```

The script reports the result of a direct AAPL probe for each provider
and checks the proxied quote, history and search. A failed Stooq probe
is reported separately. The live browser test expects Yahoo coverage of
the four example symbols and checks an unknown ticker, all chart ranges
and indicators. With a contact configured, the script also resolves
Apple’s CIK and checks direct and proxied Company Facts. `LIVE_EDGAR`
exercises the histories and formulas for the three example issuers and
the coverage state for `SAP.DE`. `--live` includes the macro probes.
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

## Data sources in the roadmap

yfinance (quotes/history) · SEC EDGAR Company Facts (fundamentals) · FRED
(macro) · Yahoo/Google News RSS (headlines) · FinBERT via Hugging Face
(sentiment) · Stooq (fallback quotes) · ECB / Federal Reserve (rates,
calendar). Full matrix with limits and fallbacks:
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
