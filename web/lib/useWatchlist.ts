"use client";

import { useEffect, useState } from "react";
import type { PanelState } from "./panel";
import {
  addEntry,
  moveEntry,
  parseStored,
  WATCHLIST_KEY,
  type WatchlistEntry,
} from "./watchlist";

type Snapshot = { asOf: string } & (
  | { entries: WatchlistEntry[]; raw: string | null }
  | { entries: null; reason: string }
);

function read(): Snapshot {
  const asOf = new Date().toISOString();
  try {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    const entries = parseStored(raw);
    return entries ? { asOf, entries, raw } : {
      asOf, entries: null, reason: "The saved watchlist is invalid. Check the stored copy before retrying.",
    };
  } catch {
    return { asOf, entries: null, reason: "Cannot read the watchlist. Allow storage for this site and retry." };
  }
}

export function useWatchlist() {
  const [list, setList] = useState<Snapshot>();
  useEffect(() => {
    const reload = () => setList(read());
    reload();
    const onStorage = (event: StorageEvent) => {
      if (event.key === WATCHLIST_KEY || event.key === null) reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function save(next: WatchlistEntry[]): string | undefined {
    if (!list?.entries) return "Watchlist unavailable.";
    // A file read can finish after another edit, even in the same tab.
    const current = read();
    if (!current.entries || current.raw !== list.raw) {
      setList(current);
      return "The saved watchlist changed or cannot be read. Check the list and retry.";
    }
    const raw = JSON.stringify(next);
    try {
      localStorage.setItem(WATCHLIST_KEY, raw);
    } catch {
      return "Could not save to this browser's storage (full or blocked), so the watchlist was not changed.";
    }
    setList({ asOf: new Date().toISOString(), entries: next, raw });
  }

  const entries = list?.entries ?? null;
  const source = "This browser · local storage";
  const state: PanelState<WatchlistEntry[]> | undefined = !list ? undefined : list.entries
    ? { status: "ok", source, asOf: list.asOf, data: list.entries }
    : { status: "error", source, asOf: list.asOf, reason: list.reason, retry: () => setList(read()) };
  return {
    state, entries, replace: save,
    add(input: string) {
      const result = addEntry(entries ?? [], input, new Date().toISOString());
      return result.reason ?? save(result.entries);
    },
    remove: (symbol: string) => save((entries ?? []).filter(entry => entry.symbol !== symbol)),
    move: (symbol: string, delta: -1 | 1) => save(moveEntry(entries ?? [], symbol, delta)),
  };
}
