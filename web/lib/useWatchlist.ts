"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  addEntry,
  moveEntry,
  parseStored,
  WATCHLIST_KEY,
  type WatchlistEntry,
} from "./watchlist";

/**
 * Watchlist state backed by localStorage. `null` until the stored list
 * has been read, so first paint never claims an empty watchlist.
 * Other tabs stay in sync through the storage event.
 */
export function useWatchlist() {
  const [entries, setEntries] = useState<WatchlistEntry[] | null>(null);
  // Mirror for mutations: two adds in quick succession must not lose the
  // first to a stale render closure.
  const current = useRef<WatchlistEntry[]>([]);

  useEffect(() => {
    const read = () => {
      try {
        current.current = parseStored(localStorage.getItem(WATCHLIST_KEY));
      } catch {
        current.current = [];
      }
      setEntries(current.current);
    };
    read();
    const onStorage = (event: StorageEvent) => {
      if (event.key === WATCHLIST_KEY || event.key === null) read();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const save = useCallback((next: WatchlistEntry[]) => {
    current.current = next;
    setEntries(next);
    try {
      localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the list still works for this session.
    }
  }, []);

  const add = useCallback(
    (input: string) => {
      const result = addEntry(current.current, input, new Date().toISOString());
      if (!result.reason) save(result.entries);
      return result.reason;
    },
    [save],
  );

  const remove = useCallback(
    (symbol: string) => save((entries ?? []).filter((entry) => entry.symbol !== symbol)),
    [entries, save],
  );

  const move = useCallback(
    (symbol: string, delta: -1 | 1) => save(moveEntry(current.current, symbol, delta)),
    [save],
  );

  const replace = useCallback((next: WatchlistEntry[]) => save(next), [save]);

  return { entries, add, remove, move, replace };
}
