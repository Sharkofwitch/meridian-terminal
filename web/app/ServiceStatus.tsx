"use client";

import { useEffect, useState } from "react";
import type { components } from "../lib/api";
import type { PanelState } from "../lib/panel";
import { stamp } from "./Panel";

export function ServiceStatus() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PanelState<components["schemas"]["Health"]>>();

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    async function check() {
      try {
        const response = await fetch("/api/health", { signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const result: components["schemas"]["Envelope_Health_"] = await response.json();
        if (result.data.status !== "ok") throw new Error();
        setState({ status: "ok", ...result });
      } catch {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          reason: "Cannot reach the data service.",
          source: "Meridian web",
          asOf: new Date().toISOString(),
          retry: () => {
            setState(undefined);
            setAttempt((n) => n + 1);
          },
        });
      }
    }
    void check();
    return () => controller.abort();
  }, [attempt]);

  return (
    <div className="service-status" role="status">
      {!state ? (
        "Checking data service…"
      ) : (
        <>
          {state.status === "error" ? (
            <>
              {state.reason} <button onClick={state.retry}>Retry</button> · {state.source}
            </>
          ) : (
            `${state.source} connected`
          )}
          {" · "}
          <time dateTime={state.asOf}>{stamp(state.asOf)}</time>
        </>
      )}
    </div>
  );
}
