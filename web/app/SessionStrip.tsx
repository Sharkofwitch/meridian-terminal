"use client";

import { useEffect, useState } from "react";
import { dayFraction, sessionStates, type SessionState } from "../lib/sessions";
import { Panel } from "./Panel";

const statusLabel = { open: "Open", lunch: "Lunch break", closed: "Closed", weekend: "Weekend" } as const;

function nextChangeText(state: SessionState, now: Date) {
  const { at, toOpen } = state.nextChange;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: state.exchange.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(at);
  // Built from parts: engines punctuate the joined format differently.
  const dayLabel = (date: Date) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: state.exchange.timeZone, weekday: "short", day: "numeric", month: "short",
      }).formatToParts(date).map((part) => [part.type, part.value]),
    );
    return `${parts.weekday} ${parts.day} ${parts.month}`;
  };
  const when = dayLabel(at) === dayLabel(now) ? time : `${dayLabel(at)}, ${time}`;
  return `${toOpen ? "opens" : "closes"} ${when} ${state.exchange.city} time`;
}

export function SessionStrip() {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = setInterval(tick, 20_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  if (!now) return <Panel title="Sessions" state={undefined}>{() => null}</Panel>;

  const states = sessionStates(now);
  const fraction = dayFraction(now);
  const yourTime = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(now);
  const openCities = states.filter((state) => state.status === "open").map((state) => state.exchange.city);

  return (
    <Panel
      title="Sessions"
      state={{
        status: "ok",
        data: states,
        source: "Regular hours · Mon–Fri",
        asOf: now.toISOString(),
      }}
      detail={<> · holidays and early closes not included</>}
    >
      {(list) => (
        <div className="session-strip">
          <p className="sr-only" role="status">
            Now {yourTime} your time.{" "}
            {openCities.length ? `Open now: ${openCities.join(", ")}.` : "No listed session is open now."}
          </p>
          <div className="session-axis" aria-hidden="true">
            <span />
            <span className="session-axis-track">
              {[0, 6, 12, 18].map((hour) => (
                <i key={hour} style={{ left: `${(hour / 24) * 100}%` }}>
                  {String(hour).padStart(2, "0")}
                </i>
              ))}
              <i className="session-axis-end">24</i>
              <b className="session-now-dot" style={{ left: `${fraction * 100}%` }} />
            </span>
            <span className="session-axis-label">your time · now {yourTime}</span>
          </div>
          <ol className="session-list">
            {list.map((state) => (
              <li key={state.exchange.id} className="session-row" data-status={state.status}>
                <div className="session-place">
                  <strong>{state.exchange.city}</strong>
                  <span>
                    {state.exchange.name} ·{" "}
                    {state.exchange.windows.map((window) => `${window.open}–${window.close}`).join(", ")}{" "}
                    {state.zoneLabel} · {state.localTime} local
                  </span>
                </div>
                <div className="session-band" aria-hidden="true">
                  {state.band.map((segment, index) => (
                    <i
                      key={index}
                      data-active={segment.active || undefined}
                      style={{ left: `${segment.left * 100}%`, width: `${segment.width * 100}%` }}
                    />
                  ))}
                  <b className="session-now-line" style={{ left: `${fraction * 100}%` }} />
                </div>
                <p className="session-status">
                  <span className="session-pill">{statusLabel[state.status]}</span>
                  <span>{nextChangeText(state, now)}</span>
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Panel>
  );
}
