"use client";

import { useEffect, useRef, useState } from "react";
import type { components } from "../lib/api";
import type { PanelState } from "../lib/panel";
import { stamp } from "./Panel";

/** A health check, repeated: the footer claims reachability at the
 * last check, never a standing connection. */
export function ServiceStatus() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PanelState<components["schemas"]["Health"]>>();
  const checking = useRef(false);

  useEffect(() => {
    async function check() {
      if (checking.current || document.hidden) return;
      checking.current = true;
      try {
        const response = await fetch("/api/health", {
          signal: AbortSignal.timeout(6000),
          cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const result: components["schemas"]["Envelope_Health_"] = await response.json();
        if (result.data.status !== "ok") throw new Error();
        setState({ status: "ok", ...result });
      } catch {
        setState({
          status: "error",
          reason: "Cannot reach the data service.",
          source: "Meridian web",
          asOf: new Date().toISOString(),
          retry: () => setAttempt((n) => n + 1),
        });
      } finally {
        checking.current = false;
      }
    }
    void check();
    const timer = setInterval(() => void check(), 60_000);
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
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
            `${state.source} reachable`
          )}
          {" · checked "}
          <time dateTime={state.asOf}>{stamp(state.asOf)}</time>
        </>
      )}
    </div>
  );
}
