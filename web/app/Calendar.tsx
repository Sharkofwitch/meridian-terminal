"use client";

import { useEffect, useState } from "react";
import type { components } from "../lib/api";
import { eventTime, windowDays } from "../lib/calendar";
import { number } from "../lib/format";
import { useMarket, value } from "../lib/useMarket";
import { useWatchlist } from "../lib/useWatchlist";
import { useWatchlistData } from "../lib/useWatchlistData";
import { commandHref, tickerCommand } from "./commands";
import { Panel, stamp } from "./Panel";
import Link from "./WorkspaceLink";
import styles from "./Calendar.module.css";

type Schema = components["schemas"];
type Schedule = Omit<Schema["ReleaseSchedule"], "dates" | "zone"> & {
  dates: Schema["EarningsDate"][];
  earnings?: { watched: boolean; screened: boolean; previous?: Schema["EpsSurprise"] | null };
  failed?: boolean;
  retry?: () => void;
};
const filters = ["All", "Earnings", "Watchlist", "Screener", "Macro"] as const;
type Filter = typeof filters[number];

function matches({ earnings }: Schedule, filter: Filter) {
  switch (filter) {
    case "All": return true;
    case "Earnings": return !!earnings;
    case "Macro": return !earnings;
    case "Watchlist": return earnings?.watched;
    case "Screener": return earnings?.screened;
  }
}

function upcoming(schedule: Schedule, now: number) {
  return schedule.dates.flatMap(date => {
    const time = eventTime(date.at, now, date.session);
    return time ? [{ ...time, date, schedule }] : [];
  });
}

type Occurrence = ReturnType<typeof upcoming>[number];

function dateStatus({ estimated }: Schema["EarningsDate"]) {
  return estimated === null ? "Date unverified" : estimated ? "Estimated date" : "Scheduled";
}

function dateLabel(day: string, weekday = false) {
  return new Date(day).toLocaleDateString("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", weekday: weekday ? "short" : undefined,
  });
}

function EventRow({ item }: { item: Occurrence }) {
  const { date, day, clock, countdown, schedule } = item;
  const { title, earnings, source, asOf, staleSince } = schedule;
  const { at, zone, session } = date;
  const otherDay = at.slice(0, 10) !== day;
  const sessionLabel = session === "BMO" ? "Before open" : session === "AMC" ? "After close" : "Earnings";
  return <div className={styles.row} data-stale={!!staleSince}>
    <div className={styles.time}>
      <time dateTime={at}>{session && "≈ "}{clock ?? "Time unknown"}</time>
      <span>{otherDay && `${dateLabel(at.slice(0, 10))} · `}{session && "≈ "}{clock && zone !== "Europe/Berlin" && `${at.slice(11, 16)} `}
        {zone === "America/New_York" ? "New York" : zone === "Europe/Berlin" ? "Berlin" : zone}</span>
    </div>
    <div className={styles.name}>
      {earnings ? <>
        <div>
          <Link href={commandHref(tickerCommand(title))}><code>{title}</code></Link>
          {earnings.watched && <span className={styles.watched}>Watchlist</span>}
        </div>
        <span>{sessionLabel} · {dateStatus(date)}</span>
      </> : <strong>{title}</strong>}
    </div>
    <div className={styles.previous}>
      {earnings?.previous && <>
        <span>Previous EPS surprise</span>
        <strong>{number(earnings.previous.surprisePct, true)}%</strong> · {stamp(earnings.previous.day)}
      </>}
    </div>
    <div className={styles.source}>
      <span>{staleSince && "Stale · "}{source}</span>
      <time dateTime={asOf}>{stamp(asOf)}</time>
    </div>
    <span className={styles.countdown}>{countdown}</span>
  </div>;
}

function Coverage({ schedules, next }: { schedules: Schedule[]; next: Map<Schedule, Occurrence> }) {
  const gaps = schedules.filter(s => s.note || s.staleSince || (!s.earnings && !next.has(s)));
  const missing = schedules.filter(s => s.earnings && !s.failed && !next.has(s));
  return <>
    {missing.length > 0 && <p className={styles.note}>
      No earnings date published: {missing.map(s => s.title).join(", ")}.
    </p>}
    {gaps.length > 0 && <div className={styles.gaps}>
      {gaps.map(s =>
        <p key={s.title}>
          <span role="status">
            <strong>{s.title}</strong> · {s.source} · {stamp(s.asOf)} · {s.staleSince && `Stale since ${stamp(s.staleSince)}. `}
            {s.note} {!s.earnings && !next.has(s) && "No future date published."}
          </span>
          {s.retry && <button className="retry-link" aria-label={`Retry ${s.title}`} onClick={s.retry}>Retry</button>}
        </p>)}
    </div>}
    <details className={styles.coverage}>
      <summary>Sources and coverage</summary>
      <p>Next published dates, including those beyond this window. Dates without a time stay on the original
        local day. Curated sources show the last review date; others show the retrieval time.</p>
      <p>Earnings cover the screener and your local watchlist. The previous EPS surprise is the provider’s
        percentage for the last reported result, when available. Dates may change.</p>
      {schedules.map(schedule => {
        const event = next.get(schedule);
        return <div key={schedule.title}>
          <strong>{schedule.title}{schedule.earnings?.watched && " · Watchlist"}</strong>
          <span>{event ? <>{stamp(event.day)}{schedule.earnings && ` · ${dateStatus(event.date)}`}</> : schedule.failed ? "Unavailable"
            : schedule.earnings ? "No earnings date" : "No future date published"}</span>
          <span>{schedule.staleSince && "Stale · "}{schedule.source} · {stamp(schedule.asOf)}</span>
        </div>;
      })}
    </details>
  </>;
}

export function Calendar() {
  const state = useMarket("calendar", "");
  const snapshot = value(state);
  const watch = useWatchlist();
  const watched = new Set(watch.entries?.map(entry => entry.symbol));
  const symbols = snapshot ? [...new Set([...watched, ...snapshot.universe])] : [];
  const rows = useWatchlistData(symbols, "calendar");
  const [filter, setFilter] = useState<Filter>("All");
  const [now, setNow] = useState<number>();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      timer = setTimeout(tick, 60_000 - time % 60_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return <Panel title="Next 14 days" state={state} delay={snapshot ? "Delayed · schedules may change" : undefined}>
    {({ schedules: macro, universe }) => {
      if (now === undefined) return null;
      const [first, last] = windowDays(now);
      const schedules: Schedule[] = macro.map(s => ({
        ...s, dates: s.dates.map(at => ({ at, zone: s.zone, session: null, estimated: null })),
        retry: s.note && state?.status === "ok" ? state.retry : undefined,
      }));
      let pending = 0;
      for (const symbol of symbols) {
        const row = rows[symbol]?.earnings;
        if (!row) {
          pending++;
          continue;
        }
        const data = value(row);
        schedules.push({
          title: symbol, source: row.source, asOf: row.asOf, dates: data?.events ?? [],
          earnings: { watched: watched.has(symbol), screened: universe.includes(symbol), previous: data?.previous },
          staleSince: row.status === "stale" ? row.staleSince : null,
          failed: !data, note: "reason" in row ? row.reason : null, retry: "retry" in row ? row.retry : undefined,
        });
      }
      const events = schedules.flatMap(s => upcoming(s, now))
        .sort((a, b) => a.day.localeCompare(b.day) || Number(!a.clock) - Number(!b.clock)
          || Date.parse(a.date.at) - Date.parse(b.date.at) || a.schedule.title.localeCompare(b.schedule.title));
      const next = new Map<Schedule, Occurrence>();
      for (const event of events) {
        if (!next.has(event.schedule)) next.set(event.schedule, event);
      }
      const items = events.filter(item => item.inWindow && matches(item.schedule, filter));
      const watchError = watch.state?.status === "error" ? watch.state : null;
      const noWatch = filter === "Watchlist" && !watched.size;
      const loading = pending > 0 && filter !== "Macro" && !noWatch;
      const incomplete = schedules.some(s => matches(s, filter) && (s.failed || (!s.earnings && !next.has(s))));
      return <div className={styles.calendar}>
        <div className={styles.toolbar}>
          <div className={styles.range}>
            {first.slice(0, 4) === last.slice(0, 4) ? dateLabel(first) : stamp(first)} – {stamp(last)}
            <span>Europe/Berlin</span>
          </div>
          <div className={styles.filters} role="group" aria-label="Filter events">
            {filters.map(name => <button key={name} onClick={() => setFilter(name)}
              aria-pressed={filter === name}>{name}</button>)}
          </div>
        </div>
        {watchError && <p role="alert">{watchError.reason} · {watchError.source} · {stamp(watchError.asOf)}
          <button className="retry-link" onClick={watchError.retry}>Retry watchlist</button>
        </p>}
        {loading && <p role="status">Checking earnings · {symbols.length - pending} of {symbols.length} tickers</p>}
        {items.length > 0 ? <>
          {items.some(item => item.date.session) &&
            <p className={styles.note}>≈ Session marker. The exact publication time is unknown.</p>}
          <ol className={styles.events} aria-label="Calendar events">
            {items.map((item, index) => <li key={`${item.schedule.title}:${item.date.at}`}>
              {item.day !== items[index - 1]?.day && <h3>{dateLabel(item.day, true)}</h3>}
              <EventRow item={item} />
            </li>)}
          </ol>
        </> : !loading && <p className="message" role="status">
          {noWatch ? watchError ? "Watchlist unavailable." : "Your watchlist is empty."
            : incomplete ? "No events found. Coverage is incomplete."
            : "No events listed in the next 14 days."}
        </p>}
        <Coverage schedules={schedules} next={next} />
      </div>;
    }}
  </Panel>;
}
