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

/**
 * A real calendar instant in ISO form. Date.parse alone is not a
 * validator: engines disagree on impossible dates such as 2026-04-31,
 * so the components are checked against the calendar directly.
 */
export function isInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  // Second 60 (a leap second) and offsets of a full day or more parse
  // differently per engine; reject them by construction. The offset
  // bound is a magnitude under 24 hours.
  if (hour > 23 || minute > 59 || second > 59) return false;
  const zone = match[8];
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    !Number.isNaN(Date.parse(value))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exact-shape entry: unknown fields reject the file (see parse below). */
function entryProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "An entry is missing a valid symbol or date.";
  if (Object.keys(value).some((key) => key !== "symbol" && key !== "addedAt")) {
    return "An entry carries an unknown field; expected only symbol and addedAt.";
  }
  if (
    typeof value.symbol !== "string" ||
    normalizeSymbol(value.symbol) !== value.symbol ||
    !isInstant(value.addedAt)
  ) {
    return "An entry is missing a valid symbol or date.";
  }
  return undefined;
}

function isEntry(value: unknown): value is WatchlistEntry {
  return entryProblem(value) === undefined;
}

/** Dedupe by symbol, keep first occurrence and its order. No truncation:
 * the cap is enforced by rejection at every boundary, never by dropping. */
export function cleanEntries(entries: WatchlistEntry[]): WatchlistEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.symbol)) return false;
    seen.add(entry.symbol);
    return true;
  });
}

/** Only an absent key means a new list. Never overwrite an unreadable one on Add. */
export function parseStored(raw: string | null): WatchlistEntry[] | null {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.length <= WATCHLIST_MAX && value.every(isEntry)
      ? cleanEntries(value) : null;
  } catch {
    return null;
  }
}

export function serializeWatchlist(entries: WatchlistEntry[], exportedAt: string): string {
  const cleaned = cleanEntries(entries);
  if (cleaned.length > WATCHLIST_MAX) {
    throw new Error(`A watchlist holds at most ${WATCHLIST_MAX} symbols.`);
  }
  const file: WatchlistFile = { version: 1, exportedAt, entries: cleaned };
  return JSON.stringify(file, null, 2) + "\n";
}

export type ImportResult =
  | { ok: true; entries: WatchlistEntry[] }
  | { ok: false; reason: string };

export async function readWatchlistFile(file: File): Promise<ImportResult> {
  if (file.size > 64 * 1024) return { ok: false, reason: "Choose a file up to 64 KiB." };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, reason: "Could not read the file. Choose a readable JSON file." };
  }
  return parseWatchlistFile(text);
}

/**
 * Validate an import file as a whole: a bad file changes nothing.
 * Two shapes, both strict: the exported file
 * `{ version: 1, exportedAt, entries: [{ symbol, addedAt }] }` with no
 * unknown fields anywhere (a future format bumps the version instead of
 * smuggling fields through a roundtrip), and a bare list of ticker
 * strings for hand-written files.
 */
export function parseWatchlistFile(text: string): ImportResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "That file is not valid JSON." };
  }
  if (Array.isArray(value)) {
    if (value.length > WATCHLIST_MAX) {
      return { ok: false, reason: `A watchlist holds at most ${WATCHLIST_MAX} symbols.` };
    }
    const now = new Date().toISOString();
    const entries: WatchlistEntry[] = [];
    for (const item of value) {
      const symbol = typeof item === "string" ? normalizeSymbol(item) : null;
      if (!symbol) {
        return { ok: false, reason: `Item ${entries.length + 1} is not a valid ticker.` };
      }
      entries.push({ symbol, addedAt: now });
    }
    return { ok: true, entries: cleanEntries(entries) };
  }
  if (!isRecord(value) || value.version !== 1) {
    return { ok: false, reason: "Expected a Meridian watchlist export (version 1)." };
  }
  if (Object.keys(value).some((key) => !["version", "exportedAt", "entries"].includes(key))) {
    return { ok: false, reason: "The file carries an unknown field; expected only version, exportedAt and entries." };
  }
  if (!isInstant(value.exportedAt)) {
    return { ok: false, reason: "The file has no valid exportedAt timestamp." };
  }
  if (!Array.isArray(value.entries)) {
    return { ok: false, reason: "The file has no entries list." };
  }
  if (value.entries.length > WATCHLIST_MAX) {
    return { ok: false, reason: `A watchlist holds at most ${WATCHLIST_MAX} symbols.` };
  }
  for (const item of value.entries) {
    const problem = entryProblem(item);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, entries: cleanEntries(value.entries as WatchlistEntry[]) };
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
