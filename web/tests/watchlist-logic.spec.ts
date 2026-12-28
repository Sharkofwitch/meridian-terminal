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
    [JSON.stringify({ version: 2, exportedAt: "2026-12-25T12:00:00.000Z", entries }), /version 1/],
    [JSON.stringify({ version: 1, exportedAt: "2026-12-25T12:00:00.000Z" }), /no entries/],
    [JSON.stringify(["AAPL", "not a ticker!"]), /not a valid ticker/],
    [JSON.stringify({ version: 1, exportedAt: "2026-12-25T12:00:00.000Z", entries: [{ symbol: "AAPL" }] }), /missing a valid symbol or date/],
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

test("a missing list is empty; a damaged one cannot be silently rewritten", () => {
  expect(parseStored(null)).toEqual([]);
  expect(parseStored("[]")).toEqual([]);
  expect(parseStored("{broken")).toBeNull();
  expect(parseStored(JSON.stringify({ nope: true }))).toBeNull();
  expect(parseStored(JSON.stringify([...entries, { symbol: "bad symbol", addedAt: "x" }]))).toBeNull();
  expect(parseStored(JSON.stringify([...entries, entries[0]]))).toEqual(entries);
});

test("import validation is strict and browser-independent", () => {
  const exportedAt = "2026-12-25T12:00:00.000Z";
  const file = (value: unknown) => JSON.stringify(value);
  for (const [text, reason] of [
    // 31 April does not exist, whatever Date.parse in this browser says.
    [file({ version: 1, exportedAt, entries: [{ symbol: "AAPL", addedAt: "2026-04-31T00:00:00.000Z" }] }), /valid symbol or date/],
    [file({ version: 1, exportedAt: "2026-04-31T00:00:00.000Z", entries }), /exportedAt/],
    [file({ version: 1, exportedAt, entries: [{ symbol: "AAPL", addedAt: `2026-04-01T00:00:00.${"0".repeat(900)}Z` }] }), /valid symbol or date/],
    [file({ version: 1, entries }), /exportedAt/],
    [file({ version: 1, exportedAt: "yesterday", entries }), /exportedAt/],
    // A leap second and out-of-range UTC offsets parse differently per
    // engine; the format rejects them outright instead.
    [file({ version: 1, exportedAt, entries: [{ symbol: "AAPL", addedAt: "2026-12-25T23:59:60.000Z" }] }), /valid symbol or date/],
    [file({ version: 1, exportedAt: "2026-12-25T12:00:00+24:00", entries }), /exportedAt/],
    [file({ version: 1, exportedAt: "2026-12-25T12:00:00+05:60", entries }), /exportedAt/],
    // Unknown fields are rejected, not carried through a roundtrip: a
    // future format must bump the version instead of smuggling fields.
    [file({ version: 1, exportedAt, entries: [{ ...entries[0], note: "hi" }] }), /unknown field/],
    [file({ version: 1, exportedAt, entries, note: "hi" }), /unknown field/],
    // The export shape holds entry objects; the bare list holds strings.
    [file({ version: 1, exportedAt, entries: ["AAPL"] }), /valid symbol or date/],
    [file([{ symbol: "AAPL", addedAt: exportedAt }]), /valid ticker/],
    [file([{ toString: null }]), /valid ticker/],
    [file({ version: "1", exportedAt, entries }), /version 1/],
    [file({ version: 1, exportedAt, entries: [{ symbol: "aapl", addedAt: exportedAt }] }), /valid symbol or date/],
  ] as const) {
    const parsed = parseWatchlistFile(text);
    expect(parsed.ok, text).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(reason);
  }
  // Real offsets stay valid; the bound is an offset under a full day.
  for (const offset of ["+05:30", "-05:00", "+23:59"]) {
    expect(parseWatchlistFile(
      file({ version: 1, exportedAt: `2026-12-25T12:00:00${offset}`, entries }),
    ).ok, offset).toBe(true);
  }
});

test("the cap is enforced by rejection, never by silent truncation", () => {
  const over = Array.from({ length: WATCHLIST_MAX + 1 }, (_, i) => ({
    symbol: `T${i}`, addedAt: "2026-12-25T00:00:00.000Z",
  }));
  // A stored list over the cap is corruption, read as unreadable.
  expect(parseStored(JSON.stringify(over))).toBeNull();
  // Exporting over the cap fails loudly instead of dropping the tail.
  expect(() => serializeWatchlist(over, "2026-12-25T12:00:00.000Z")).toThrow(/at most/);
});
