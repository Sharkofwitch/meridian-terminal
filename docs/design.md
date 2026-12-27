# Design — szark.org language, terminal density

## The name, and the thesis it carries

**Der ruhige Mittagskreis der Märkte** — the calm midday circle of the
markets. A *meridian* is three things at once, and the terminal is built
on all three:

- **The line of longitude, the zero point of time.** Every market keeps
  its own local noon; the sessions travel around the globe as a band,
  Tokyo to Frankfurt to London to New York, and the terminal's first
  question is not "what moved?" but "where is it midday right now?".
  Session and time-zone awareness is the establishment, ticker hurry
  is not.
- ***Meridies*: midday, the sun's highest point.** The calm apex of the
  day, not the opening bell's scramble. The dashboard opens with where
  the day stands — which sessions are open, which are at lunch, which
  are done — before it shows a single price.
- **The energy channels of Chinese medicine.** In the Yīnyáng reading,
  a meridian is a path along which something flows in an ordered
  circuit. The session strip draws exactly that: four channels, one
  circuit, the flow moving westward through the day. This is the
  bridge to Yīnyáng, Jakob's Chinese-learning product — the same
  ivory paper, serif voice, sage and single red point speak there;
  here they carry terminal density instead of lessons.

What the thesis forbids: countdown theatre, blinking "live" badges,
red/green shouting, a world map as decoration. The strip is a ruler,
not a globe. Colour encodes meaning, never decoration; the red point
appears at most once per view (on the dashboard it is the now-marker,
and the brand dot yields); figures are tabular everywhere.

## Alignment with Yīnyáng (and szark.org)

One family, three surfaces, separated identities. Yīnyáng supplies the
voice — calm, editorial, Chinese-medicine metaphor taken seriously as
structure, not ornament. Meridian keeps its own name and its terminal
density: panels, hairlines, tabular numbers, keyboard first. szark.org
remains the photography/poetry surface; its design language travels,
its name and content do not. Shared, by decision: ivory `--paper`,
serif display type, sage as the one accent, the single red point,
liquid glass for overlays only (command bar, menus, dialogs — never
panels), sentence-case headings, no emoji, no gradient hero. Not
shared: lesson layout, photography, academic identity links.

The reference is szark.org: ivory paper, serif display type, sage green,
one red dot, zeiPAD restraint, liquid glass. The terminal borrows the
*discipline* of Bloomberg (density, command bar, function codes, keyboard)
and none of its costume (no black/orange, no monospace-everything, no
blinking). Calm density: many numbers, zero shouting.

## Tokens (starting values — tune in the browser, record changes here)

```css
:root {
  --paper:        #FAF7F0;  /* ivory background */
  --paper-raised: #FFFFFF;
  --ink:          #1C1B17;  /* warm near-black */
  --ink-muted:    #6E6A5E;
  --sage:         #7D8C74;  /* primary accent */
  --sage-deep:    #55624E;
  --sage-tint:    #E9EDE3;  /* panel wash, selected rows */
  --signal:       #C8402A;  /* the red dot — sparing: live marker, alerts */
  --up:           #4C7A4F;  /* muted green, never neon */
  --down:         #B04A3A;  /* muted brick red */
  --line:         #E3DED2;  /* hairlines */
  --glass:        rgba(255,255,255,.55);
  --glass-line:   rgba(28,27,23,.08);
}
[data-theme="dark"] {
  --paper:        #161511;
  --paper-raised: #1F1E19;
  --ink:          #EDE8DC;
  --ink-muted:    #A39C8B;
  --sage:         #9DB08F;
  --sage-deep:    #B7C7A8;
  --sage-tint:    #262B21;
  --signal:       #E05B40;
  --up:           #7FAE7C;
  --down:         #D07A63;
  --line:         #2C2A23;
  --glass:        rgba(31,30,25,.55);
  --glass-line:   rgba(237,232,220,.10);
}
```

Rules: colour encodes meaning (up/down/stale/alert), never decoration.
The red dot appears once per view at most — brand mark or live indicator,
not both; on the dashboard the session strip's now-marker is that dot and
the brand dot is suppressed. Open sessions are sage, lunch is outlined
sage, closed and weekend mute toward `--ink-muted`. Stale data
desaturates toward `--ink-muted`; it never turns red (stale is not an
alarm).

## Typography

- **Display / headings:** a serif with editorial character (e.g. Newsreader
  or Source Serif 4), tight leading, sentence case. The terminal's voice.
- **UI / labels:** a quiet grotesque (e.g. Inter), small caps labels with
  letterspacing for panel headers.
- **Numbers:** tabular figures everywhere (`font-variant-numeric:
  tabular-nums`), right-aligned in tables, consistent decimals per column.
  A monospace only for tickers/function codes, used sparingly.
- Type scale is small and dense: 12–13 px data, 15 px body, serif 20–28 px
  for the few headings. Density comes from layout, not tiny type.

## Layout

- **Command bar** fixed at top: glass, blur, one input. `AAPL ⏎` opens the
  security page; `MACRO`, `NEWS NVDA`, `EARN`, `HELP` route to functions.
  Autocomplete shows symbol, name, exchange, last price. `/` or `Ctrl+K`
  focuses from anywhere; `Esc` returns.
- **Panels** on a hairline grid: raised paper, 1 px `--line` borders,
  12–16 px radius, glass only for overlays (command bar, menus, tooltips).
  Panel header: small-caps title, source + as-of right-aligned in muted
  type. That header is part of the design, not metadata chrome.
- **Security page:** header (name, ticker, price, change, delay label),
  chart panel dominant, then fundamentals / ratios / news+sentiment /
  filings in a two-column flow. One scroll, no tabs hiding core data.
- **Dashboard:** session strip first (Tokyo, Frankfurt/Xetra, London,
  New York as a 24-hour band on the viewer's local day, open sessions
  in sage, the now-marker the view's one red point), then the
  watchlist, macro strip (Fed and ECB rates, 10Y−2Y spread, CPI,
  unemployment, VIX), headlines with sentiment, calendar countdowns.
  The session strip states its limit in its header: regular hours, Monday
  to Friday; holidays and early closes are not modelled. The macro strip
  shows dated values and changes. `MACRO` opens the full table with
  five-year histories, upcoming dates and the Treasury yield curve.
- **Phone width:** single column, command bar sticky, tables become
  two-line rows; nothing essential requires horizontal scrolling.
- **Motion:** 150–250 ms ease-out fades/slides on panel state change;
  number changes tick via colour flash at most. No parallax, no animated
  backgrounds — this is an instrument. Respect `prefers-reduced-motion`.

## Keyboard model

| Key | Action |
| --- | --- |
| `/` or `Ctrl+K` | focus command bar |
| `AAPL ⏎` | open security |
| `MACRO` / `NEWS <t>` / `EARN` / `HELP` | function routing |
| `1`–`9` (in security page) | chart timeframe |
| `g d` / `g w` / `g m` | go dashboard / watchlist / macro |
| `?` | shortcut overlay |
| `Esc` | back / blur |

Every shortcut is listed in `HELP`; no hidden gestures.

## States

Loading = skeleton in panel shape, never spinner-only. Empty = one serif
sentence saying what would appear here and why it doesn't. Error = reason,
last-good timestamp if any, retry button. Stale = muted values + "stale
since HH:MM" in the header. Delayed = "15 min delayed" beside the price,
always, in the same size as the change figure.

## Don'ts

No black/orange. No neon green/red. No fake real-time blinking. No
gradient hero. No stock-photo finance imagery. No emoji in UI. No panel
without source + timestamp. No chart without labelled axes and units.
