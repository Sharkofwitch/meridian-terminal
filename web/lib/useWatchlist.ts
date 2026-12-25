"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  addEntry,
  moveEntry,
  parseStored,
  WATCHLIST_KEY,
  type WatchlistEntry,
} from "./watchlist";

const STORAGE_REASON =
  "Could not save to this browser's storage (full or blocked), so the watchlist was not changed.";

/**
 * Watchlist state backed by localStorage. `null` until the stored list
 * has been read, so first paint never claims an empty watchlist.
 * Other tabs stay in sync through the storage event.
 *
 * A mutation is applied only once it is persisted: if the write fails
 * (quota, blocked storage) the list stays as it was and the caller
 * gets the reason, instead of a success that a reload would undo.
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

  const save = useCallback((next: WatchlistEntry[]): string | undefined => {
    try {
      localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
    } catch {
      return STORAGE_REASON;
    }
    current.current = next;
    setEntries(next);
    return undefined;
  }, []);

  const add = useCallback(
    (input: string) => {
      const result = addEntry(current.current, input, new Date().toISOString());
      return result.reason ?? save(result.entries);
    },
    [save],
  );

  const remove = useCallback(
    (symbol: string) =>
      save(current.current.filter((entry) => entry.symbol !== symbol)),
    [save],
  );

  const move = useCallback(
    (symbol: string, delta: -1 | 1) => save(moveEntry(current.current, symbol, delta)),
    [save],
  );

  const replace = useCallback((next: WatchlistEntry[]) => save(next), [save]);

  return { entries, add, remove, move, replace };
}
