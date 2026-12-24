# Model choice — GPT-6.3 Astra in the Plus plan

Stand: 24. Dezember 2026. Quellen unten; Stufenbezeichnungen ändern sich,
die Faustregel bleibt.

## Empfehlung in einem Satz

**GPT-6.3 Astra in Codex ist die richtige Wahl für den Initial-Build** —
kein anderes Plus-Modell ist für mehrstündiges, repo-weites Coding besser
geeignet; die Thinking-Stufe steuerst du nach Slice-Typ, nicht pauschal
auf Maximum.

## Was im Plus-Plan verfügbar ist (Stand 24.12.2026)

- GPT-6.3 Astra ist seit 11. Dezember 2026 für Plus (und Pro/Business/
  Enterprise/Edu) in Work und Codex ausgerollt, seit 14. Dezember auch im
  zusammengeführten Chat. Plus ist der günstigste Plan mit Astra.
- Thinking-Stufen auf Plus: im Slider **Light** und **Medium**; wer das
  Modell per Name auswählt, kann **Max** prüfen (eine Aufgabe, mehr
  Denkzeit). **Ultra** (parallele Agenten) ist Pro vorbehalten.
- Plus erhält laut OpenAI ca. 3× so viel inkludierte Astra-Nutzung wie
  zuvor bei GPT-6.2 Astra; Codex-Schätzung für Plus: grob 18–150 lokale
  Nachrichten pro 5 Stunden, je nach Stufe. Fast Mode verbraucht doppelt.
- Codex CLI mit ChatGPT-Login braucht Version 0.177.1+ für Astra 6.3.

## Stufe je Aufgabe

| Aufgabe | Stufe | Warum |
| --- | --- | --- |
| Slice 0+1 Initial-Build, Architektur-relevante Slices (2, 5) | **Max** (falls angeboten), sonst Medium | Einmalige, weitreichende Entscheidungen; Fehler hier kosten später Slices |
| Normale Folge-Slices (3, 4, 6, Stufe 2) | **Medium** | Gut spezifiziert durch roadmap/features; Medium ist der Qualitäts-/Quota-Sweet-Spot |
| Kleine Fixes, Doku, Umbenennungen | **Light** | Schnell, quota-schonend, Review fängt den Rest |
| Review-Prompt (frische Session) | **Medium bis Max** | Unabhängiger Blick profitiert von Denkzeit; einmal pro PR, nicht pro Commit |

Faustregel: höchste Stufe für Entscheidungen, die man nicht billig
rückgängig macht; mittlere für spezifizierte Umsetzung; niedrige für
Mechanik. Dauer-Max verbrennt das Plus-Kontingent ohne proportionalen
Qualitätsgewinn und verlangsamt die Feedback-Schleife — die ist laut
unseren Konventionen die eigentliche Geschwindigkeitsgrenze.

## Warum nicht ein anderes Plus-Modell?

GPT-6.2 Sol ist das Alltagsmodell (Instant/Medium/High im Slider) und für
Chat, Recherche und kleine Snippets fein — aber für einen mehrstündigen
Repo-Build mit Architektur-, Provider- und UI-Entscheidungen ist Astra in
Codex das dafür gebaute Werkzeug (längere autonome Läufe, Persistent Mode,
stärkere Terminal-/Coding-Benchmarks laut OpenAI). Sol lohnt sich als
Zweitmeinung im Review, wenn Astra-Quota knapp wird — nicht als Bau-Modell.

## Praktisch

- In Codex das Modell per Name wählen (GPT-6.3 Astra), dann Stufe setzen;
  der Default-Slider mischt sonst Sol und Astra.
- Fast Mode aus lassen (doppelter Verbrauch), Persistent Mode nur für
  Slice 0+1, wenn der Lauf sonst abbricht.
- Ein Slice pro Session (siehe prompt-fuer-gpt.md) — schont Quota und
  hält den Kontext sauber.

## Quellen (abgerufen 24.12.2026)

- OpenAI-Ankündigung und Modell-Guide zu GPT-6.3 Astra (11./14.12.2026),
  zusammengefasst in: plainaidaily.com/explained/gpt-6-3-astra-explained ·
  passvela.com/en/blog/gpt-6-3-astra-chatgpt-plus-codex ·
  smartscope.blog/en/blog/gpt-6-3-astra-chatgpt-api-plans-select-2026 ·
  contextarch.ai/blog/gpt-6-3-astra-3x-usage-chatgpt-codex ·
  enjoy.dev/blog/gpt-6-3-astra
- Angaben zu Stufen/Quota sind Momentaufnahmen des Rollouts; im Zweifel
  gilt, was Jakobs Account im Picker tatsächlich anbietet.
