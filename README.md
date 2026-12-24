# Meridian

A personal market terminal in the szark.org design language — free data, serious analysis.

A Bloomberg Terminal costs roughly $30,000 a year. Most of what an individual
investor actually uses — quotes, charts, filings, fundamentals, macro series,
headlines, sentiment — is available from free, legal data sources. This
project assembles those sources into one calm, keyboard-driven terminal that
looks like [szark.org](https://szark.org), not like a trading floor in 1985:
ivory paper, serif type, sage green, one red dot, liquid glass — with the
density and command bar of a real terminal.

## What it is

- **Quotes & charts** — candlesticks with indicators, multiple timeframes,
  delayed data clearly labelled as delayed.
- **Fundamentals** — income statement, balance sheet, cash flow, and the
  ratios that matter (P/E, margins, FCF, leverage, ROE/ROIC), straight from
  SEC filings.
- **Macro dashboard** — rates, inflation, labour market, yield curve, from
  FRED and central-bank sources.
- **News & sentiment** — headlines per ticker and topic, scored with FinBERT,
  aggregated into a transparent sentiment gauge (never a black box signal).
- **Watchlist & portfolio view** — display only. No trading, no broker
  connection, no orders. Ever.
- **Command bar** — type a ticker, a function code, or a question; the
  terminal routes you. Keyboard first, mouse second.

## What it is not

- **Not investment advice.** It displays data and computes ratios. Decisions
  stay with the human.
- **Not real-time.** Free sources are delayed (typically 15 minutes or
  end-of-day). Every panel shows its data timestamp and source.
- **Not a Bloomberg clone.** No black/orange cliché, no fake real-time
  blinking, no feature that exists only to look impressive.

## Quickstart (target state)

```bash
git clone https://github.com/Sharkofwitch/meridian-terminal
cd meridian-terminal
cp .env.example .env        # FRED_API_KEY, SEC_USER_AGENT — see docs/data-sources.md
docker compose up           # or: pnpm dev (web) + uv run api (data service)
open http://localhost:3000
```

Type `AAPL`, press Enter. Type `MACRO`, `NEWS NVDA`, `HELP` for the function
directory.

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

## Data sources (all free)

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
- **Delayed data.** Intraday decisions on 15-minute-delayed quotes are a
  category error; the UI says so.
- **Sentiment is a toy with a lab coat.** FinBERT scores headline tone, not
  truth, not future returns. Shown with its inputs, never as a signal.
- **Coverage is US-centric** (EDGAR/FRED). European listings have thinner
  free fundamentals; the design must degrade gracefully, not pretend.

## License

MIT — see [LICENSE](LICENSE). Data remains subject to each source's terms.
