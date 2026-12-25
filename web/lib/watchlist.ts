import { normalizeSymbol } from "./symbol";

/**
 * Watchlist data shape. Entries live only in this browser
 * (localStorage); the export file is the portable copy.
 */
export type WatchlistEntry = {
  symbol: string;
  addedAt: string; // ISO instant the symbol was added
};

export type WatchlistFile = {
  version: 1;
  exportedAt: string;
  entries: WatchlistEntry[];
};

export const WATCHLIST_KEY = "meridian.watchlist.v1";
export const WATCHLIST_MAX = 50;

function isEntry(value: unknown): value is WatchlistEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.symbol === "string" &&
    normalizeSymbol(entry.symbol) === entry.symbol &&
    typeof entry.addedAt === "string" &&
    !Number.isNaN(Date.parse(entry.addedAt))
  );
}

/** Dedupe by symbol, keep first occurrence and its order. */
export function cleanEntries(entries: WatchlistEntry[]): WatchlistEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.symbol)) return false;
    seen.add(entry.symbol);
    return true;
  }).slice(0, WATCHLIST_MAX);
}

/** Parse the stored value; anything unreadable reads as an empty list. */
export function parseStored(raw: string | null): WatchlistEntry[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return cleanEntries(value.filter(isEntry));
  } catch {
    return [];
  }
}

export function serializeWatchlist(entries: WatchlistEntry[], exportedAt: string): string {
  const file: WatchlistFile = { version: 1, exportedAt, entries: cleanEntries(entries) };
  return JSON.stringify(file, null, 2) + "\n";
}

export type ImportResult =
  | { ok: true; entries: WatchlistEntry[] }
  | { ok: false; reason: string };

/**
 * Validate an import file as a whole: a bad file changes nothing.
 * Accepts the exported shape, and a bare symbol list for hand-written files.
 */
export function parseWatchlistFile(text: string): ImportResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "That file is not valid JSON." };
  }
  const raw: unknown = Array.isArray(value)
    ? value
    : (value as Record<string, unknown> | null)?.entries;
  if (!Array.isArray(value) && (value as Record<string, unknown> | null)?.version !== 1) {
    return { ok: false, reason: "Expected a Meridian watchlist export (version 1)." };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "The file has no entries list." };
  }
  if (raw.length > WATCHLIST_MAX) {
    return { ok: false, reason: `A watchlist holds at most ${WATCHLIST_MAX} symbols.` };
  }
  const now = new Date().toISOString();
  const entries: WatchlistEntry[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const symbol = normalizeSymbol(item);
      if (!symbol) return { ok: false, reason: `"${item}" is not a valid ticker.` };
      entries.push({ symbol, addedAt: now });
    } else if (isEntry(item)) {
      entries.push(item);
    } else {
      return { ok: false, reason: "An entry is missing a valid symbol or date." };
    }
  }
  return { ok: true, entries: cleanEntries(entries) };
}

export function addEntry(
  entries: WatchlistEntry[],
  input: string,
  addedAt: string,
): { entries: WatchlistEntry[]; reason?: string } {
  const symbol = normalizeSymbol(input);
  if (!symbol) return { entries, reason: "Enter a ticker such as AAPL, SAP.DE or ^GSPC." };
  if (entries.some((entry) => entry.symbol === symbol)) {
    return { entries, reason: `${symbol} is already on the watchlist.` };
  }
  if (entries.length >= WATCHLIST_MAX) {
    return { entries, reason: `A watchlist holds at most ${WATCHLIST_MAX} symbols.` };
  }
  return { entries: [...entries, { symbol, addedAt }] };
}

export function moveEntry(entries: WatchlistEntry[], symbol: string, delta: -1 | 1) {
  const index = entries.findIndex((entry) => entry.symbol === symbol);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= entries.length) return entries;
  const next = [...entries];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
