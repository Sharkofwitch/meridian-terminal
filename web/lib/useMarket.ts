"use client";

import { useEffect, useState } from "react";
import type { components } from "./api";
import { failureMessage, type PanelState } from "./panel";

type Schema = components["schemas"];
type Responses = {
  quote: Schema["MarketResponse_Quote_"];
  bars: Schema["MarketResponse_History_"];
  fundamentals: Schema["MarketResponse_CompanyFacts_"];
  filings: Schema["MarketResponse_FilingList_"];
  filing: Schema["MarketResponse_FilingDocument_"];
  screener: Schema["MarketResponse_ScreenerSnapshot_"];
  compare: Schema["MarketResponse_ComparisonSnapshot_"];
  calendar: Schema["MarketResponse_CalendarSnapshot_"];
  portfolio: Schema["MarketResponse_PortfolioSnapshot_"];
  macro: Schema["MarketResponse_MacroDashboard_"];
  news: Schema["MarketResponse_NewsSnapshot_"];
  search: Schema["MarketResponse_SearchResults_"];
};

export function useMarket<K extends keyof Responses>(kind: K, input: string | null, debounce = 0) {
  type State = PanelState<Responses[K]["data"]>;
  const [result, setResult] = useState<{ path: string; state: State }>();
  const [attempt, setAttempt] = useState(0);
  const path = input === null ? null : `/api/${kind}${input}`;

  useEffect(() => {
    if (!path) return;
    const url = path;
    const controller = new AbortController();
    const retry = () => setAttempt((n) => n + 1);
    let timer: ReturnType<typeof setTimeout>;
    let due = Infinity;

    function show(state: State) {
      if (!controller.signal.aborted) setResult({ path: url, state });
    }

    function fail({ error, source, asOf }: Schema["Failure"]) {
      if (error.code === "not_configured") {
        return show({ status: "empty", source, asOf, reason: error.message });
      }
      const reason = failureMessage(error);
      // A failed reading still refreshes on its own; only a definitive
      // not-found waits for the user. Retry stays available immediately.
      if (error.code !== "not_found") {
        due = Date.now() + Math.max(60000, (error.retryAfter ?? 0) * 1000);
        clearTimeout(timer);
        timer = setTimeout(onVisible, due - Date.now() + 100);
      }
      setResult((previous) => {
        const clear = kind === "portfolio" &&
          ["invalid_portfolio", "unreadable_portfolio", "unauthorized", "forbidden"].includes(error.code);
        const last = !clear && previous?.path === url ? previous.state : null;
        if (last && "data" in last) {
          const staleSince = last.status === "stale" ? last.staleSince : asOf;
          return { path: url, state: { ...last, status: "stale", staleSince, reason, retry } };
        }
        const state: State = error.code === "not_found"
          ? { status: "empty", source, asOf, reason }
          : { status: "error", source, asOf, reason, retry };
        return { path: url, state };
      });
    }

    async function read(wait = false) {
      due = Infinity;
      try {
        const target = new URL(url, location.origin);
        if (wait) target.searchParams.set("wait", "true");
        const response = await fetch(target, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(21000)]),
        });
        const body: Responses[K] | Schema["Failure"] = await response.json();
        if (controller.signal.aborted) return;
        if ("error" in body) return fail(body);
        if (!response.ok || !body.data) throw new Error();
        const { data, source, asOf, expiresAt, stale, refreshing, reason } = body;
        // Multi-source tables date stale readings in their own rows.
        const snapshot = kind === "screener" || kind === "compare" || kind === "calendar" || kind === "portfolio";
        if (stale && kind !== "macro" && !snapshot) {
          show({ status: "stale", data, source, asOf, staleSince: expiresAt,
            reason: reason ?? "Refresh unavailable.", retry: refreshing ? undefined : retry });
        } else {
          show({ status: "ok", data, source, asOf, retry });
        }
        if (refreshing && !wait) return void read(true);
        // A stale RSS timestamp can predate a new batch of local scores.
        const scoring = "tone" in data && data.tone.status === "pending";
        due = stale && !snapshot ? Date.now() + (scoring ? 3000 : 60000) : Date.parse(expiresAt);
        timer = setTimeout(onVisible, Math.max(1000, due - Date.now() + 100));
      } catch {
        if (!controller.signal.aborted) fail({
          source: "Meridian web", asOf: new Date().toISOString(),
          error: { code: "service_unavailable", message: "Cannot reach the data service." },
        });
      }
    }

    function onVisible() {
      if (!document.hidden && Date.now() >= due) void read();
    }

    timer = setTimeout(() => void read(), debounce);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [kind, path, attempt, debounce]);
  return result?.path === path ? result.state : undefined;
}

export function value<T>(state?: PanelState<T>) {
  return state && "data" in state ? state.data : undefined;
}
