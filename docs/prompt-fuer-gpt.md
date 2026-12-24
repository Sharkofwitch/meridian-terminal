# Prompts für das bauende Modell

Für Jakob: Prompt 1 in Codex (GPT-6.3 Astra) einfügen, Repo verbinden,
laufen lassen. Danach je Slice ein Folge-Prompt. Modell-/Thinking-Wahl:
[model-choice.md](model-choice.md).

## Prompt 1 — Initial-Build (Slice 0 + 1)

```text
You are building Meridian in the repository
https://github.com/Sharkofwitch/meridian-terminal

First read README.md, AGENTS.md, and everything in docs/ completely.
AGENTS.md is your contract: branch + PR, never commit to main, never
merge or deploy — I merge. Goal and checkable finish condition first.

Build Slice 0 (skeleton that runs) and Slice 1 (quotes & chart) from
docs/roadmap.md, as two separate branches/PRs if your environment allows,
otherwise one PR with clearly separated commits. Follow
docs/architecture.md (Next.js/TypeScript web + Python/FastAPI data
service + SQLite cache), docs/design.md tokens exactly, and the provider
contract in docs/data-sources.md (yfinance primary, Stooq fallback,
cache-first, asOf + source on every payload, delayed data labelled).

Finish condition: from a clean clone, the documented commands start the
terminal; AAPL, SAP.DE, ^GSPC and a nonsense ticker all behave correctly
including stale/error states; every promised feature exercised in the
browser at desktop and phone width. Attach evidence to the PR:
screenshots, test output, smoke-script output, and an honest list of
what you did not verify. No placeholders, no fake data, no trading or
advice language anywhere.
```

## Prompt 2 — Folge-Slices (jeweils einen einsetzen)

```text
Continue Meridian. Read AGENTS.md and docs/roadmap.md again.
Build Slice <N> (<name>) on a fresh branch from current main.
Same contract: goal + finish condition in the PR body, smallest diff,
root causes, feedback loop before the change, exercise every promised
feature on the real surface (desktop + phone), evidence in the PR,
docs updated in the same PR. Do not merge. If the slice cannot meet its
finish condition, say so in the PR instead of shrinking it silently.
```

Slice-Reihenfolge: 2 Fundamentals (EDGAR) → 3 Watchlist → 4 Macro (FRED)
→ 5 News + FinBERT → 6 MVP-Härtung. Danach Stufe 2 nach Jakobs Auswahl.

## Prompt 3 — Review-Prompt (unabhängiger Blick, frische Session)

```text
Review the open PR in https://github.com/Sharkofwitch/meridian-terminal
against AGENTS.md and the slice definition in docs/roadmap.md.
Two axes, separately: (1) Standards — conventions, smallest diff, root
causes, no slop, secrets/personal data, provider contract. (2) Spec —
does it faithfully implement the slice, including failure states,
delay labelling, source + timestamp on every panel, keyboard path?
Exercise the running app if you can; do not trust the PR description.
List defects by severity with file/line or reproduction steps. Do not
fix anything; report only.
```

## Prompt 4 — Fix-Prompt (nach Review oder Jakobs Feedback)

```text
In Meridian, fix the following defects on the existing PR branch:
<paste list>. Root causes, not symptom patches. Reproduce each defect
first, fix, regression-test, re-exercise the affected paths in the
browser, and update the PR evidence. Smallest diff; no unrelated
refactoring. Do not merge.
```

## Hinweise für Jakob

- Ein Slice pro Session hält Kontext und Qualität hoch; Slice 0+1 ist die
  einzige Ausnahme, weil das Gerüst ohne echte Daten nichts beweist.
- Nach jedem PR: Preview/lokal ansehen, dann Merge-Wort geben oder
  Fix-Prompt mit konkreter Defektliste schicken. Kairos patcht Feinheiten
  danach auf demselben Branch/PR.
- FRED-Key vorher holen (kostenlos, fred.stlouisfed.org) und lokal in
  `.env` legen — nie in den Chat, nie ins Repo.
