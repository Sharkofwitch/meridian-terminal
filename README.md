# Meridian

A local, keyboard-driven market terminal in the [szark.org](https://szark.org)
design language. Display only. Look up a company, inspect a delayed quote
and compare price, volume and indicators on a candlestick chart. The
dashboard and `HELP` directory also link to the other functions, which
explain what is missing until their [roadmap](docs/roadmap.md) slices.

## Quickstart

With Docker and the Compose plugin, from a clean checkout:

```bash
git clone https://github.com/Sharkofwitch/meridian-terminal
cd meridian-terminal
docker compose up --build
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). No `.env` or keys required.
`/` or `Ctrl+K` focuses the command bar. Enter `AAPL`, `MSFT`, `SAP.DE`
or `^GSPC`, or type `Apple` and select a listing with the arrow keys
and Enter. `HELP` opens the directory; `?` shows shortcuts.

Use `1`–`7` for **1D, 1W, 1M, 6M, 1Y, 5Y, MAX**. Toggle SMA 50/200,
EMA 20, RSI 14 and MACD with the buttons. Hover or tap a candle to see
its values, or Tab to the plot and use the arrow keys, Home and End.
Each panel shows the source and time of its own reading. If a refresh
fails, the last saved values remain visible with a stale label and Retry.

Stop with `Ctrl+C` and run `docker compose down` to remove the containers.
The `market-data` volume retains the local SQLite cache across restarts.
Search terms and symbols go to the providers and are cached locally.

## Standalone development

Use Node.js 24, pnpm 10 (version in `web/package.json`) and uv. uv installs
Python 3.12 if needed. From the repository root in separate terminals:

```sh
# API on 127.0.0.1:8000
uv run --project api --locked uvicorn meridian.main:app --app-dir api --reload --reload-dir api
```

```sh
# Web on 127.0.0.1:3000
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

`/health` checks the web app. `/api/health` reaches FastAPI through the
same-origin proxy (`API_URL`, default `http://127.0.0.1:8000`). The schema
is at [127.0.0.1:8000/openapi.json](http://127.0.0.1:8000/openapi.json).
Standalone data defaults to `./data/`. To supply `DATA_DIR` or an optional
`STOOQ_API_KEY`, copy `.env.example` to `.env` and add `--env-file .env`
after `uv run` for the API and live smoke commands. Compose reads the
key from `.env` and always uses its named volume.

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
uv run --project api --locked python scripts/smoke.py --live
LIVE_MARKET=1 pnpm --dir web test
```

The script reports the result of a direct AAPL probe for each provider
and checks the proxied quote, history and search. A failed Stooq probe
is reported separately. The live browser test expects Yahoo coverage of
the four example symbols and checks an unknown ticker, all chart ranges
and indicators. Screenshots go to `web/test-results/`.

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
- **Sentiment is a toy with a lab coat.** FinBERT scores headline tone, not
  truth, not future returns. Shown with its inputs, never as a signal.
- **Coverage is US-centric** (EDGAR/FRED). European listings have thinner
  free fundamentals; the design must degrade gracefully, not pretend.

## License

MIT — see [LICENSE](LICENSE). Data remains subject to each source's terms.
