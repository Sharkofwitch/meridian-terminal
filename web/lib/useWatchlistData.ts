"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "./api";
import { failureMessage, type PanelState } from "./panel";

type Schema = components["schemas"];
export type RowData = {
  quote?: PanelState<Schema["Quote"]>;
  history?: PanelState<Schema["History"]>;
};

type Reading = Schema["MarketResponse_Quote_"] | Schema["MarketResponse_History_"];
type Item = Reading | Schema["Failure"];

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
  const reason = failureMessage(error);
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

function readingState(reading: Reading, retry: () => void): PanelState<Reading["data"]> {
  const { data, source, asOf, expiresAt, stale, refreshing, reason } = reading;
  return stale
    ? {
        status: "stale", data, source, asOf, staleSince: expiresAt,
        reason: reason ?? "Refresh unavailable.",
        retry: refreshing ? undefined : retry,
      }
    : { status: "ok", data, source, asOf };
}

async function readBatch(kind: keyof RowData, symbols: string[], wait: boolean): Promise<Item[]> {
  const query = symbols.map(encodeURIComponent).join(",");
  const path = kind === "quote" ? `/api/quotes?symbols=${query}` : `/api/bars?symbols=${query}&range=1m`;
  let message: string;
  try {
    const response = await fetch(wait ? `${path}&wait=true` : path, {
      cache: "no-store",
      signal: AbortSignal.timeout(21_000),
    });
    const body: { data: Item[] } | Schema["Failure"] = await response.json();
    if ("error" in body) return symbols.map(() => body);
    // Failures have no symbol. Positions are trustworthy only for a complete, ordered batch.
    if (response.ok && Array.isArray(body.data) && body.data.length === symbols.length &&
        body.data.every((item, i) => "error" in item || item.data.symbol === symbols[i])) {
      return body.data;
    }
    message = "The response did not match the requested tickers.";
  } catch {
    message = "Cannot reach the data service.";
  }
  const failure = {
    source: "Meridian web", asOf: new Date().toISOString(),
    error: { code: "service_unavailable", message },
  };
  return symbols.map(() => failure);
}

/**
 * Batch due readings by kind. One follow-up joins an existing refresh;
 * a failed refresh then waits at least a minute, including for daily bars.
 */
export function useWatchlistData(symbols: string[]) {
  const [rows, setRows] = useState<Record<string, RowData>>({});
  const symbolsRef = useRef<string[]>([]);
  const due = useRef(new Map<string, number>());
  // A re-added symbol belongs to a new batch, even if its old one is still pending.
  const inFlight = useRef(new Map<string, string[]>());

  const fetchKind = useCallback(
    async function fetchKind(kind: keyof RowData, wanted: string[], wait = false): Promise<void> {
      const fresh = wanted.filter(symbol => !inFlight.current.has(`${kind}:${symbol}`));
      await Promise.all(chunks(fresh).map(async chunk => {
        chunk.forEach(symbol => inFlight.current.set(`${kind}:${symbol}`, chunk));
        const items = await readBatch(kind, chunk, wait);
        const current = chunk.flatMap((symbol, index) => {
          const key = `${kind}:${symbol}`;
          if (inFlight.current.get(key) !== chunk) return [];
          inFlight.current.delete(key);
          const item = items[index];
          const interval = kind === "quote" ? QUOTE_POLL_MS : BARS_POLL_MS;
          const delay = "error" in item
            ? Math.max(item.error.code === "not_found" ? interval : RETRY_MS, (item.error.retryAfter ?? 0) * 1000)
            : item.stale ? RETRY_MS : interval;
          due.current.set(key, Date.now() + delay);
          return [{ symbol, item }];
        });
        if (!current.length) return;
        setRows((previous) => {
          const next = { ...previous };
          for (const { symbol, item } of current) {
            const retry = () => void fetchKind(kind, [symbol]);
            const state = "error" in item
              ? failureState<Reading["data"]>(item, previous[symbol]?.[kind], retry)
              : readingState(item, retry);
            next[symbol] = { ...next[symbol], [kind]: state };
          }
          return next;
        });
        if (!wait) {
          const pending = current.flatMap(({ symbol, item }) =>
            !("error" in item) && item.stale && item.refreshing ? [symbol] : []);
          if (pending.length) await fetchKind(kind, pending, true);
        }
      }));
    },
    [],
  );

  // New symbols read immediately; removed symbols drop out of the
  // returned rows and read afresh if they come back.
  const symbolKey = symbols.join("\n");
  useEffect(() => {
    const current = symbolKey ? symbolKey.split("\n") : [];
    const added = current.filter((symbol) => !symbolsRef.current.includes(symbol));
    const removed = symbolsRef.current.filter((symbol) => !current.includes(symbol));
    symbolsRef.current = current;
    if (removed.length) {
      // Drop the readings with the symbols: a re-added symbol reads
      // afresh instead of resurrecting its old reading as current.
      for (const symbol of removed) {
        for (const key of [`quote:${symbol}`, `history:${symbol}`]) {
          due.current.delete(key);
          inFlight.current.delete(key);
        }
      }
      setRows((previous) => {
        if (!removed.some((symbol) => symbol in previous)) return previous;
        const next = { ...previous };
        removed.forEach((symbol) => delete next[symbol]);
        return next;
      });
    }
    if (added.length) {
      void fetchKind("quote", added);
      void fetchKind("history", added);
    }
  }, [symbolKey, fetchKind]);

  // Adding a ticker must not restart the clock for existing rows.
  useEffect(() => {
    const poll = () => {
      if (document.hidden) return;
      const current = symbolsRef.current;
      if (!current.length) return;
      const now = Date.now();
      for (const kind of ["quote", "history"] as const) {
        const wanted = current.filter(symbol => (due.current.get(`${kind}:${symbol}`) ?? 0) <= now);
        if (wanted.length) void fetchKind(kind, wanted);
      }
    };
    const timer = setInterval(poll, 5_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [fetchKind]);

  return useMemo(
    () => Object.fromEntries(Object.entries(rows).filter(([symbol]) => symbols.includes(symbol))),
    [rows, symbols],
  );
}
