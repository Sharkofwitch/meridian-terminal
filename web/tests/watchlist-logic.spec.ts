import { expect, test } from "@playwright/test";
import {
  addEntry,
  moveEntry,
  parseStored,
  parseWatchlistFile,
  serializeWatchlist,
  WATCHLIST_MAX,
  type WatchlistEntry,
} from "../lib/watchlist";

const entries: WatchlistEntry[] = [
  { symbol: "MSFT", addedAt: "2026-12-20T10:00:00.000Z" },
  { symbol: "SAP.DE", addedAt: "2026-12-21T10:00:00.000Z" },
  { symbol: "^GSPC", addedAt: "2026-12-22T10:00:00.000Z" },
];

test("export/import roundtrip preserves symbols, order and added dates", () => {
  const text = serializeWatchlist(entries, "2026-12-25T12:00:00.000Z");
  const parsed = parseWatchlistFile(text);
  expect(parsed).toEqual({ ok: true, entries });
  // A second roundtrip is byte-stable apart from the export stamp.
  if (parsed.ok) {
    expect(serializeWatchlist(parsed.entries, "2026-12-25T12:00:00.000Z")).toBe(text);
  }
});

test("import accepts a bare symbol list and dedupes keeping first order", () => {
  const parsed = parseWatchlistFile(JSON.stringify(["aapl", "MSFT", "AAPL"]));
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.entries.map((entry) => entry.symbol)).toEqual(["AAPL", "MSFT"]);
});

test("a bad import file is rejected whole, with a reason", () => {
  for (const [text, reason] of [
    ["not json", /not valid JSON/],
    [JSON.stringify({ version: 2, entries }), /version 1/],
    [JSON.stringify({ version: 1 }), /no entries/],
    [JSON.stringify(["AAPL", "not a ticker!"]), /not a valid ticker/],
    [JSON.stringify({ version: 1, entries: [{ symbol: "AAPL" }] }), /missing a valid symbol or date/],
    [JSON.stringify(Array.from({ length: WATCHLIST_MAX + 1 }, (_, i) => `T${i}`)), /at most/],
  ] as const) {
    const parsed = parseWatchlistFile(text);
    expect(parsed.ok, text).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(reason);
  }
});

test("add validates, dedupes and respects the cap; move stops at the edges", () => {
  expect(addEntry(entries, " aapl ", "2026-12-25T00:00:00.000Z").entries.at(-1)?.symbol).toBe("AAPL");
  expect(addEntry(entries, "MSFT", "2026-12-25T00:00:00.000Z").reason).toMatch(/already/);
  expect(addEntry(entries, "??", "2026-12-25T00:00:00.000Z").reason).toMatch(/Enter a ticker/);
  const full = Array.from({ length: WATCHLIST_MAX }, (_, i) => ({
    symbol: `T${i}`, addedAt: "2026-12-25T00:00:00.000Z",
  }));
  expect(addEntry(full, "AAPL", "2026-12-25T00:00:00.000Z").reason).toMatch(/at most/);

  expect(moveEntry(entries, "SAP.DE", -1).map((entry) => entry.symbol))
    .toEqual(["SAP.DE", "MSFT", "^GSPC"]);
  expect(moveEntry(entries, "MSFT", -1)).toEqual(entries);
  expect(moveEntry(entries, "^GSPC", 1)).toEqual(entries);
  expect(moveEntry(entries, "NOPE", 1)).toEqual(entries);
});

test("stored values survive corruption as an empty or cleaned list", () => {
  expect(parseStored(null)).toEqual([]);
  expect(parseStored("{broken")).toEqual([]);
  expect(parseStored(JSON.stringify({ nope: true }))).toEqual([]);
  expect(parseStored(JSON.stringify([...entries, entries[0], { symbol: "bad symbol", addedAt: "x" }])))
    .toEqual(entries);
});
