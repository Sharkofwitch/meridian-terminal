# AGENTS.md — working instructions for the building model

You are building **Meridian**: a personal market terminal in the
szark.org design language, from free data sources. Read `README.md` and all
of `docs/` before writing code. This file is your contract; where it conflicts
with your habits, this file wins.

## Goal and finish condition

Goal: the most powerful honest version of this terminal that free data
supports, built in verifiable slices (see `docs/roadmap.md`).

A slice is finished only when **all** of these hold:

1. It runs locally from a clean clone with the documented commands.
2. Every feature it promises has been exercised on the real surface
   (browser, desktop and phone width), not just unit-tested.
3. Data panels show source + timestamp; delayed data is labelled delayed.
4. Failure states are designed (source down, rate-limited, unknown ticker,
   empty result) — no infinite spinners, no silent blanks.
5. The PR carries its own evidence: summary, screenshots or recordings of
   the exercised paths, test output, blast radius, what was *not* verified.

"It compiles" is not done. A green test suite beside unexercised core paths
is not done.

## Process

- **Branch + PR, always.** Never commit to `main`. Branch names:
  `feat/<slice>`, `fix/<thing>`, `docs/<thing>`.
- **Merge gate:** Jakob merges. You open the PR, attach evidence, and stop.
  Never merge, never deploy, never force-push, without his explicit word.
- **One slice per PR.** Small, reviewable, revertible. If a slice grows,
  split it and say so in the PR.
- **Goal + finish condition first** in every PR body, before the diff.
- **Data shape before logic.** Name the core types (Quote, Bar, Filing,
  Series, Headline, SentimentScore) and their boundaries before writing
  handlers. Validate at system boundaries (external APIs), trust internal
  types. Make illegal states unrepresentable where the language allows.

## Coding conventions

- **Less code wins.** Smallest diff that meets the goal. Subtract dead
  weight before adding. No speculative abstractions, no one-caller wrappers
  kept "for later", no compatibility shims for code only you wrote.
- **Deep modules.** Much behaviour behind a small interface at a clean seam
  (e.g. `QuoteProvider`, `FundamentalsProvider`), testable through that
  interface. Providers are swappable because free sources die.
- **Root causes.** Trace a symptom to the first place the system went
  wrong and fix it there. A guard is a fix only when the state it handles
  is legitimate. After two failed fixes sharing one premise, write the
  premise down and test it directly before a third.
- **No slop.** No comments that narrate code; comments explain *why*.
  Documentation travels with the change in the same PR. No placeholder
  panels, no fake data presented as real, no "coming soon" UI.
- **Feedback loop before the change.** Types, tests, or a reproduction
  that goes red first. Test behaviour users can observe, at seams agreed
  in `docs/features.md` acceptance criteria — not implementation details.
- **Prove it works** against the real artifact: real tickers, real EDGAR
  responses, real FRED series. Fixtures for tests, live smoke checks for
  the PR evidence.
- **Numbers need provenance.** Every figure on screen names its source,
  timestamp, and delay. Every number in a PR (latency, bundle size, cache
  hit rate) names how it was measured.
- **Secrets stay out.** API keys only via `.env` (gitignored) and
  `.env.example` with placeholders. No personal data, no portfolio data,
  no account identifiers in code, fixtures, or screenshots.
- **Second occurrence becomes structure.** The same correction twice →
  lint rule, test, or script, not more prose.

## Product rules (non-negotiable)

- **Display only.** No trading, no broker APIs, no order entry, no
  "buy/sell" language. Watchlist and portfolio views are read-only math on
  numbers the user typed in, stored locally.
- **No advice.** No recommendations, price targets presented as ours,
  or signals. Sentiment is labelled as headline tone with inputs shown.
- **Honest latency.** Delayed/EOD data is labelled where it appears, in
  the panel header, not in a footnote.
- **Graceful degradation.** A dead source dims its panel with a reason and
  last-good timestamp; the rest of the terminal keeps working.
- **Keyboard first.** Command bar (`/` or `Ctrl+K`), ticker entry, panel
  navigation, `HELP` directory. Everything reachable without a mouse.
- **Design:** follow `docs/design.md` exactly. Calm density, not
  Bloomberg cosplay.

## Review

Review is two-axis and independent of the author where possible:
**Standards** (these conventions + smell baseline) and **Spec** (does it
faithfully implement the slice in `docs/roadmap.md`?). Judge every review
comment on its merits; fix root causes, not comment threads.

## When unsure

Reversible and clear → proceed and show the result in the PR. Ambiguous
goal or scope → state assumptions and edge cases in the PR body, choose the
smallest interpretation, flag the fork. Irreversible (merge, deploy,
delete, publish) → stop and ask Jakob.
