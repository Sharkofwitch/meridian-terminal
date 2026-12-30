"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "./api";
import { failureMessage, type PanelState } from "./panel";

type Schema = components["schemas"];
export type RowData = {
  quote?: PanelState<Schema["Quote"]>;
  history?: PanelState<Schema["History"]>;
  earnings?: PanelState<Schema["Earnings"]>;
};

const modes = { market: ["quote", "history"], calendar: ["earnings"] } as const;
type Reading = Schema["MarketResponse_Quote_"] | Schema["MarketResponse_History_"] | Schema["MarketResponse_Earnings_"];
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

export function chunks(symbols: string[], size = CHUNK): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < symbols.length; i += size) out.push(symbols.slice(i, i + size));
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

function nextRead(kind: keyof RowData, item: Item) {
  const now = Date.now();
  const interval = kind === "history" ? BARS_POLL_MS : QUOTE_POLL_MS;
  if ("error" in item) {
    const delay = item.error.code === "not_found" ? interval : RETRY_MS;
    return now + Math.max(delay, (item.error.retryAfter ?? 0) * 1000);
  }
  if (item.stale) return now + RETRY_MS;
  if (kind !== "earnings") return now + interval;
  const expiry = Date.parse(item.expiresAt);
  return expiry > now ? expiry : now + RETRY_MS;
}

async function readBatch(kind: keyof RowData, symbols: string[], wait: boolean): Promise<Item[]> {
  const query = symbols.map(encodeURIComponent).join(",");
  const path = kind === "history" ? `/api/bars?symbols=${query}&range=1m`
    : `/api/${kind === "quote" ? "quotes" : "earnings"}?symbols=${query}`;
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
export function useWatchlistData(symbols: string[], mode: keyof typeof modes = "market") {
  const kinds = modes[mode];
  const [rows, setRows] = useState<Record<string, RowData>>({});
  const symbolsRef = useRef<string[]>([]);
  const due = useRef(new Map<string, number>());
  const earningsQueue = useRef(Promise.resolve());
  // A re-added symbol belongs to a new batch, even if its old one is still pending.
  const inFlight = useRef(new Map<string, string[]>());

  const fetchKind = useCallback(
    async function fetchKind(kind: keyof RowData, wanted: string[], wait = false): Promise<void> {
      const fresh = wanted.filter(symbol => !inFlight.current.has(`${kind}:${symbol}`));
      const batches = chunks(fresh, kind === "earnings" ? 5 : CHUNK);
      for (const batch of batches) {
        batch.forEach(symbol => inFlight.current.set(`${kind}:${symbol}`, batch));
      }
      async function load(batch: string[]) {
        const chunk = batch.filter(symbol => inFlight.current.get(`${kind}:${symbol}`) === batch);
        if (!chunk.length) return;
        if (kind === "earnings" && !wait && document.hidden) {
          chunk.forEach(symbol => inFlight.current.delete(`${kind}:${symbol}`));
          return;
        }
        const items = await readBatch(kind, chunk, wait);
        const current = chunk.flatMap((symbol, index) => {
          const key = `${kind}:${symbol}`;
          if (inFlight.current.get(key) !== batch) return [];
          inFlight.current.delete(key);
          const item = items[index];
          due.current.set(key, nextRead(kind, item));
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
      }
      // Share the queue with edits and retries. A wait joins the active batch.
      if (kind === "earnings" && !wait) {
        for (const batch of batches) {
          earningsQueue.current = earningsQueue.current.then(() => load(batch));
        }
        await earningsQueue.current;
      } else {
        await Promise.all(batches.map(load));
      }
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
        for (const kind of kinds) {
          const key = `${kind}:${symbol}`;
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
    if (added.length) for (const kind of kinds) void fetchKind(kind, added);
  }, [symbolKey, fetchKind, kinds]);

  // Adding a ticker must not restart the clock for existing rows.
  useEffect(() => {
    const pending = inFlight.current;
    const poll = () => {
      if (document.hidden) return;
      const current = symbolsRef.current;
      if (!current.length) return;
      const now = Date.now();
      for (const kind of kinds) {
        const wanted = current.filter(symbol => (due.current.get(`${kind}:${symbol}`) ?? 0) <= now);
        if (wanted.length) void fetchKind(kind, wanted);
      }
    };
    const timer = setInterval(poll, 5_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      pending.clear();
      symbolsRef.current = [];
    };
  }, [fetchKind, kinds]);

  return useMemo(
    () => Object.fromEntries(Object.entries(rows).filter(([symbol]) => symbols.includes(symbol))),
    [rows, symbols],
  );
}
