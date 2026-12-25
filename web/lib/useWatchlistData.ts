"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "./api";
import type { PanelState } from "./panel";

type Schema = components["schemas"];
export type RowData = {
  quote?: PanelState<Schema["Quote"]>;
  history?: PanelState<Schema["History"]>;
};

type Reading<T> = {
  data: T;
  source: string;
  asOf: string;
  expiresAt: string;
  stale: boolean;
  refreshing: boolean;
  reason?: string | null;
};
type Item<T> = Reading<T> | Schema["Failure"];

/** The API batches at most ten symbols per request. */
const CHUNK = 10;
/** data-sources.md budget: poll the watchlist at most once a minute. */
const QUOTE_POLL_MS = 60_000;
/** Daily closes move slowly and the API caches them for hours; the
 * sparkline refreshes on this cadence, or a minute after a failure or
 * a stale reading. */
const BARS_POLL_MS = 15 * 60_000;
const RETRY_MS = 60_000;

function chunks(symbols: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < symbols.length; i += CHUNK) out.push(symbols.slice(i, i + CHUNK));
  return out;
}

function failureState<T>(
  failure: Schema["Failure"],
  previous: PanelState<T> | undefined,
  retry: () => void,
): PanelState<T> {
  const { error, source, asOf } = failure;
  const reason =
    error.message +
    (error.retryAfter && error.code !== "not_found" ? ` Try again in ${error.retryAfter} s.` : "");
  if (previous && "data" in previous) {
    return {
      ...previous,
      status: "stale",
      staleSince: previous.status === "stale" ? previous.staleSince : asOf,
      reason,
      retry,
    };
  }
  return error.code === "not_found"
    ? { status: "empty", source, asOf, reason }
    : { status: "error", source, asOf, reason, retry };
}

function readingState<T>(reading: Reading<T>, retry: () => void): PanelState<T> {
  const { data, source, asOf, expiresAt, stale, refreshing, reason } = reading;
  return stale
    ? {
        status: "stale", data, source, asOf, staleSince: expiresAt,
        reason: reason ?? "Refresh unavailable.",
        retry: refreshing ? undefined : retry,
      }
    : { status: "ok", data, source, asOf };
}

/**
 * Watchlist readings through the batch endpoints, never a request per
 * row. At the 50-symbol cap a fresh cycle is five quote requests a
 * minute plus five bars requests a quarter-hour. A chunk that answers
 * stale-and-refreshing is re-read once with wait=true, so a stale cycle
 * costs up to five initial plus five follow-up requests per kind
 * (10 quotes + 10 bars at the cap); readings still stale after that
 * retry a minute later, bars included. Entries come back in request
 * order; a per-symbol failure is an entry, not the batch.
 */
export function useWatchlistData(symbols: string[]) {
  const [rows, setRows] = useState<Record<string, RowData>>({});
  const symbolsRef = useRef(symbols);
  const previousSymbols = useRef<string[]>([]);
  const barsDue = useRef(new Map<string, number>());
  const lastQuotePoll = useRef(0);
  const inFlight = useRef(new Set<string>());

  const apply = useCallback(
    <T,>(kind: "quote" | "history", chunk: string[], items: Item<T>[], retry: () => void) => {
      setRows((previous) => {
        const next = { ...previous };
        chunk.forEach((symbol, index) => {
          const item = items[index];
          if (!item) return;
          const state =
            "error" in item
              ? failureState(item, previous[symbol]?.[kind] as PanelState<T> | undefined, retry)
              : readingState(item, retry);
          next[symbol] = { ...next[symbol], [kind]: state };
          if (kind === "history") {
            // A stale reading (with a reason, or still refreshing after
            // the wait) is due again on the retry cadence, like a
            // failure — not after the quarter-hour.
            const retrySoon =
              ("error" in item && item.error.code !== "not_found") ||
              (!("error" in item) && item.stale);
            barsDue.current.set(symbol, Date.now() + (retrySoon ? RETRY_MS : BARS_POLL_MS));
          }
        });
        return next;
      });
    },
    [],
  );

  const fetchKind = useCallback(
    async function fetchKind(kind: "quote" | "history", wanted: string[], wait = false): Promise<void> {
      if (kind === "quote") lastQuotePoll.current = Date.now();
      const fresh = wanted.filter((symbol) => !inFlight.current.has(`${kind}:${symbol}`));
      await Promise.all(
        chunks(fresh).map(async (chunk) => {
          chunk.forEach((symbol) => inFlight.current.add(`${kind}:${symbol}`));
          const retry = () => void fetchKind(kind, chunk);
          const path =
            kind === "quote"
              ? `/api/quotes?symbols=${chunk.map(encodeURIComponent).join(",")}`
              : `/api/bars?symbols=${chunk.map(encodeURIComponent).join(",")}&range=1m`;
          try {
            const response = await fetch(wait ? `${path}&wait=true` : path, {
              cache: "no-store",
              signal: AbortSignal.timeout(21_000),
            });
            const body = await response.json();
            if ("error" in body) throw body as Schema["Failure"];
            if (!response.ok || !Array.isArray(body.data)) throw new Error();
            apply(kind, chunk, body.data, retry);
            // A stale reading that is already refreshing resolves by
            // waiting for that refresh once, like the security page.
            if (
              !wait &&
              body.data.some(
                (item: Item<unknown>) => !("error" in item) && item.stale && item.refreshing,
              )
            ) {
              chunk.forEach((symbol) => inFlight.current.delete(`${kind}:${symbol}`));
              await fetchKind(kind, chunk, true);
            }
          } catch (caught) {
            const failure: Schema["Failure"] =
              caught && typeof caught === "object" && "error" in caught
                ? (caught as Schema["Failure"])
                : {
                    source: "Meridian web",
                    asOf: new Date().toISOString(),
                    error: {
                      code: "service_unavailable",
                      message: "Cannot reach the data service.",
                    },
                  };
            apply(kind, chunk, chunk.map(() => failure), retry);
          } finally {
            chunk.forEach((symbol) => inFlight.current.delete(`${kind}:${symbol}`));
          }
        }),
      );
    },
    [apply],
  );

  const retrySymbol = useCallback(
    (symbol: string) => {
      void fetchKind("quote", [symbol]);
      void fetchKind("history", [symbol]);
    },
    [fetchKind],
  );

  // New symbols read immediately; removed symbols drop out of the
  // returned rows and read afresh if they come back.
  const symbolKey = symbols.join("\n");
  useEffect(() => {
    symbolsRef.current = symbols;
  }, [symbols]);
  useEffect(() => {
    const current = symbolKey ? symbolKey.split("\n") : [];
    const added = current.filter((symbol) => !previousSymbols.current.includes(symbol));
    const removed = previousSymbols.current.filter((symbol) => !current.includes(symbol));
    previousSymbols.current = current;
    if (removed.length) {
      // Drop the readings with the symbols: a re-added symbol reads
      // afresh instead of resurrecting its old reading as current.
      removed.forEach((symbol) => barsDue.current.delete(symbol));
      setRows((previous) => {
        if (!removed.some((symbol) => symbol in previous)) return previous;
        const next = { ...previous };
        removed.forEach((symbol) => delete next[symbol]);
        return next;
      });
    }
    if (added.length) {
      lastQuotePoll.current = Date.now();
      void fetchKind("quote", added);
      void fetchKind("history", added);
    }
  }, [symbolKey, fetchKind]);

  // Refresh while visible: quotes once a minute, bars when due.
  useEffect(() => {
    const poll = () => {
      if (document.hidden) return;
      const current = symbolsRef.current;
      if (!current.length) return;
      if (Date.now() - lastQuotePoll.current >= QUOTE_POLL_MS) {
        lastQuotePoll.current = Date.now();
        void fetchKind("quote", current);
      }
      const dueBars = current.filter(
        (symbol) => (barsDue.current.get(symbol) ?? 0) <= Date.now(),
      );
      if (dueBars.length) void fetchKind("history", dueBars);
    };
    const timer = setInterval(poll, 5_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [fetchKind]);

  const visibleRows = useMemo(
    () => Object.fromEntries(Object.entries(rows).filter(([symbol]) => symbols.includes(symbol))),
    [rows, symbols],
  );
  return { rows: visibleRows, retrySymbol };
}
