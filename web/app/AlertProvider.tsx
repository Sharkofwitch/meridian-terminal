"use client";

import { useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { components } from "../lib/api";
import { failureMessage, type PanelState } from "../lib/panel";
import { commandHref, resolveCommand } from "./commands";
import Link from "./WorkspaceLink";
import styles from "./AlertProvider.module.css";

type Schema = components["schemas"];
type State = PanelState<Schema["AlertSnapshot"]>;
type Edit = Schema["CreateAlert"] | Schema["ManageAlert"];

const Context = createContext<{
  state?: State;
  change: (edit: Edit) => Promise<boolean>;
  busy: boolean;
  error?: string;
  notifications: React.ReactNode;
} | null>(null);

export function useAlerts() {
  const alerts = useContext(Context);
  if (!alerts) throw Error("Missing alert provider.");
  return alerts;
}

// Only an opt-in and a numeric cursor are shared between tabs. Rule details
// stay out of browser storage and off the lock screen.
const cursor = "meridian.alerts.notifications";
type Preference = "on" | "off" | "blocked" | "unavailable";

function preference(): Preference {
  try {
    if (!window.isSecureContext || !window.Notification || !navigator.locks) return "unavailable";
    if (Notification.permission !== "granted") {
      localStorage.removeItem(cursor);
      return Notification.permission === "denied" ? "blocked" : "off";
    }
    return localStorage.getItem(cursor) !== null ? "on" : "off";
  } catch {
    return "unavailable";
  }
}

async function notify(id: number) {
  await navigator.locks.request(cursor, () => {
    const last = localStorage.getItem(cursor);
    if (last === null || Number(last) >= id || Notification.permission !== "granted") return;
    localStorage.setItem(cursor, String(id));
    new Notification("Meridian", { body: "New alert activity. Open Alerts to view the history.", tag: cursor });
  });
}

export function AlertProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const viewing = resolveCommand(useSearchParams().get("cmd") ?? "").code === "ALERT";
  const active = enabled || viewing;
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [desktop, setDesktop] = useState<Preference>("off");
  const [notice, setNotice] = useState<number>();
  const latest = useRef<number | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const unsupported = useRef(false);
  const sync = useCallback(() => {
    const current = unsupported.current ? "unavailable" : preference();
    setDesktop(current);
    return current;
  }, []);

  const load = useCallback(async function refresh(edit?: Edit) {
    if (writing.current || (!edit && request.current)) return false;
    clearTimeout(timer.current);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (edit) {
      writing.current = true;
      setBusy(true);
      setError(undefined);
    }

    let delay = 60_000;
    const retry = () => void refresh();
    function fail({ error, source, asOf }: Schema["Failure"]) {
      const reason = failureMessage(error);
      if (["not_configured", "unauthorized", "forbidden"].includes(error.code)) {
        delay = 0;
        latest.current = undefined;
        setNotice(undefined);
        setError(undefined);
        setState({ source, asOf, status: "empty", reason });
      } else if (edit && ["conflict", "unprocessable_entity", "unprocessable_content", "not_found"].includes(error.code)) {
        setError(reason);
        delay = 1000;
      } else {
        delay = Math.max(delay, (error.retryAfter ?? 0) * 1000);
        setState(last => last && "data" in last
          ? { ...last, status: "stale", staleSince: last.status === "stale" ? last.staleSince : asOf, reason, retry }
          : { status: "error", source, asOf, reason, retry });
      }
      return false;
    }

    try {
      const response = await fetch("/api/alerts", {
        method: edit ? "POST" : "GET",
        headers: { "X-Meridian-Alerts": "1", ...(edit && { "Content-Type": "application/json" }) },
        body: edit && JSON.stringify(edit),
        cache: "no-store", mode: "same-origin", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(21_000)]),
      });
      if (controller.signal.aborted) return false;
      if (response.status === 401 || response.status === 403) {
        return fail({ source: "Meridian web", asOf: new Date().toISOString(),
          error: { code: "forbidden", message: "Alert access denied. Check this installation’s settings." } });
      }
      const body: Schema["Envelope_AlertSnapshot_"] | Schema["Failure"] = await response.json();
      if (controller.signal.aborted) return false;
      if ("error" in body) return fail(body);
      if (!response.ok || body.stale || !body.data) throw Error();
      const { source, asOf, data } = body;
      const id = data.history[0]?.id ?? 0;
      const local = sync();
      if (latest.current !== undefined && id > latest.current) {
        setNotice(id);
        if (local === "on") void notify(id).catch(() => {
          // Some mobile browsers expose Notification but reject tab notifications.
          unsupported.current = true;
          setDesktop("unavailable");
          try { localStorage.removeItem(cursor); } catch { /* Storage is unavailable too. */ }
        });
      }
      latest.current = id;
      if (data.rules.some(row => row.state === "pending")) delay = 3000;
      setState({ status: "ok", source, asOf, data });
      return true;
    } catch {
      if (controller.signal.aborted) return false;
      return fail({
        source: "Meridian web", asOf: new Date().toISOString(),
        error: { code: "service_unavailable", message: edit
          ? "Could not confirm the change. Check the rules before trying again."
          : "Cannot reach local alerts." },
      });
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (edit) {
          writing.current = false;
          setBusy(false);
        }
        if (delay) timer.current = setTimeout(retry, delay);
      }
    }
  }, [sync]);

  useEffect(() => {
    if (!active) return;
    const visible = () => {
      if (!document.hidden) void load();
    };
    const start = setTimeout(() => void load(), 0);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("storage", sync);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("storage", sync);
      clearTimeout(start);
      clearTimeout(timer.current);
      request.current?.abort();
      request.current = null;
      writing.current = false;
    };
  }, [active, load, sync]);

  async function toggle() {
    try {
      if (desktop === "on") localStorage.removeItem(cursor);
      else if (Notification.permission === "granted" || await Notification.requestPermission() === "granted") {
        localStorage.setItem(cursor, String(latest.current ?? 0));
      }
      sync();
    } catch {
      setDesktop("unavailable");
    }
  }

  const notifications = <div className={styles.notifications}>
    {desktop === "unavailable" || desktop === "blocked"
      ? <span>Browser notifications {desktop}. Alerts appear in Meridian.</span>
      : <>
        <button type="button" className="action" onClick={toggle}>
          {desktop === "on" ? "Disable" : "Enable"} browser notifications
        </button>
        <span>While a tab is open. No rule details.</span>
      </>}
  </div>;
  return <Context value={{ state, busy, error, change: load, notifications }}>
    {notice && state?.status === "ok" && state.data.history.some(hit => hit.id === notice) &&
      <div className={styles.notice} role="status">
        <Link href={commandHref("ALERT")} onClick={() => setNotice(undefined)}>New alert activity · View alerts</Link>
        <button type="button" className="action" onClick={() => setNotice(undefined)}>Dismiss</button>
      </div>}
    {children}
  </Context>;
}
