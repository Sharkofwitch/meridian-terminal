# Roadmap — verifiable units, in order

Each slice ends in a check, is verified before the next begins, and ships
as its own branch + PR with evidence (see `AGENTS.md`). Do not start a
slice whose predecessor's finish condition is unmet. Feature IDs refer to
`features.md`.

## Slice 0 — Skeleton that runs
Monorepo layout (`web/`, `api/`, `docs/`), Docker Compose + dev commands,
`.env.example`, health endpoints, CI (typecheck, lint, tests for both
services), design tokens + PanelState primitives, empty dashboard shell
with command bar routing to placeholder-free stub panels that render real
empty states.
**Done when:** clean clone → one command → terminal shell in browser,
light/dark, phone width clean, CI green, PR evidence attached.

## Slice 1 — Quotes & chart (F2, F1 core)
yfinance provider + Stooq fallback behind `QuoteProvider`, SQLite cache
with TTL/staleness, `/quote`, `/bars`, `/search`; security page with
header (delay label, source, as-of) and candlestick chart + timeframes +
SMA/EMA/RSI/MACD.
**Done when:** `AAPL`, `MSFT`, a European listing (e.g. `SAP.DE`), an index
(`^GSPC`), and a nonsense ticker all behave correctly, including provider
failure (kill network → stale state, not crash); smoke script output in PR.

## Slice 2 — Fundamentals (F3)
EDGAR provider (tickers↔CIK, Company Facts), statement tables, ratio
engine as pure functions with table-driven tests, formula tooltips,
coverage state for non-EDGAR symbols.
**Done when:** ratios for three known companies hand-checked against
filings and recorded in PR; quarterly/annual toggle; 5+ years render.

## Slice 3 — Watchlist + dashboard (F4)
Local persistence, refresh-while-visible, sparklines, reorder,
export/import; dashboard composition with macro strip placeholders wired
to real panels in slice 4.
**Deviation, approved by Jakob on 25 Dec 2026** (he explicitly asked for
the design to be rethought): instead of macro strip placeholders, the
dashboard carries the session strip (Tokyo, Frankfurt/Xetra, London,
New York regular hours as a 24-hour band, DST-correct, holidays
explicitly not modelled). No placeholder panels ship; the macro strip
arrives whole in slice 4. The original wording above stands as the
record of what was planned.
**Done when:** watchlist survives reload, stale rows mute, keyboard path
complete, JSON roundtrip tested.

## Slice 4 — Macro (F5)
FRED provider + curated series set, ECB rates, yield curve, release
dates, missing-key configuration state.
**Done when:** dashboard macro panel live with real key, graceful without;
curve chart correct against published yields on a known date.

## Slice 5 — News + sentiment (F6)
RSS providers with dedupe, FinBERT scoring pipeline (stored once),
per-headline labels, aggregate gauge with distribution, model-off
degradation.
**Done when:** ticker news page shows scored headlines with inputs visible;
cold start without model download still serves unscored headlines.

## Slice 6 — MVP hardening (F7 complete)
HELP directory, shortcut overlay, error/empty/stale audit across panels,
accessibility pass (focus order, contrast, reduced motion), README
quickstart verified from clean clone by following it literally.
**Done when:** a stranger can clone, run, and use it from README alone;
defect list from exercised paths is empty or explicitly accepted.

MVP complete. Stage 2 continues in individual pull requests.

## Stage 2 slices (order by Jakob's pull, one PR each)
7. Screener (F8), [merged in #10](https://github.com/Sharkofwitch/meridian-terminal/pull/10).
   `SCREEN` or `g s` opens a curated list of ten US stocks with
   delayed market readings and cached annual filings.
   **Done when:** all eleven metrics in [F8](features.md#f8-screener)
   filter and sort locally; results open securities; source, delay,
   observation and filing dates stay visible. Exercise empty results,
   partial coverage, expiry, outage and recovery, including keyboard
   navigation and a 320 px viewport. Check coverage on the live sources.
8. Earnings & calendar (F9), [merged in #11](https://github.com/Sharkofwitch/meridian-terminal/pull/11).
   `CAL` or `g c` opens a rolling 14-day list
   for watchlist and screener earnings, Fed and ECB decisions, US CPI
   and employment releases.
   **Done when:** events sort by Berlin day and time with original zones,
   session markers, estimates, countdowns and prior EPS surprises where
   available. Check [F9](features.md#f9-earnings--calendar) filters,
   keyboard navigation, empty and stale data, partial outages, recovery
   and US/EU clock changes. Verify live coverage and both themes on
   desktop and phone, including 320 px.
9. Portfolio view, display only (F10), [merged in #12](https://github.com/Sharkofwitch/meridian-terminal/pull/12).
   `PORT` or `g p` shows locally
   configured positions and totals by quote currency.
   **Done when:** [F10](features.md#f10-portfolio-view-display-only)
   covers empty, invalid, priced and partially priced files. Check the
   keyboard path, stale data and recovery on desktop and phone, plus
   the private web opt-in and shared quote cache. Verify the calendar
   fallback and independent watchlist quote and sparkline states.
10. Comparison & CSV export ([F12](features.md#f12-comparison--export)),
    [merged in #13](https://github.com/Sharkofwitch/meridian-terminal/pull/13).
    `COMP` or `g v` compares two listings. `e` downloads the current table.
    **Done when:** watchlist, screener and typed choices work; 1M, 3M and
    1Y use a common starting close; all screener metrics and the 52-week
    range have dated sources. Exercise missing, stale and mixed-currency
    inputs. Check CSV contents, order, provenance and private portfolio
    gating through the API and browser, including at phone width.
11. SEC filings reader ([F11](features.md#f11-filings-reader)),
    [merged in #14](https://github.com/Sharkofwitch/meridian-terminal/pull/14).
    `FILE MSFT` or `g f` opens recent submissions for a ticker.
    **Done when:** filter before taking the newest 25, open all five forms
    in a bounded text reader and keep the original accessible. Exercise
    stale and unavailable lists and documents independently, verify the
    shared SEC budget and check keyboard navigation from the watchlist,
    screener and security page at desktop and phone widths. Form 4 stays
    a filing; transaction analysis is outside this slice.
12. Local alerts ([F13](features.md#f13-alerts-local)), final Stage 2 slice.
    `ALERT` or `g a` opens rule management and the latest 50 events.
    **Done when:** create, pause, resume and delete rules for price,
    daily change, RSI 14, new filings and upcoming earnings. Prove that
    the API checks while the browser is closed, reuses provider budgets,
    retains event identity through outages and restarts, and suppresses
    stale inputs. Verify the separate private opt-in, authenticated writes,
    dated history, in-app notices and optional local browser notifications.
    Exercise both themes, keyboard controls, desktop and phone including 320 px.

Stage 2 ends with slice 12. Stage 3 requires a separate decision.

## Stage 3 slices (only on explicit go)
13. Options viewer (F14) with Greeks + assumptions shown.
14. Backtest-lite (F15) with bias warnings in UI.
15. Macro regime panel (F16).
16. Optional AI briefing (F17), off by default, cited sources.

## Standing rules per slice
Branch + PR · goal + finish condition in PR body · exercised on real
surface (desktop + phone) · evidence attached · docs updated in same PR ·
Jakob merges. A slice that cannot meet its finish condition says so in the
PR instead of quietly shrinking.
