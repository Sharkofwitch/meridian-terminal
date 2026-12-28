"use client";

import Link from "./WorkspaceLink";
import type { components } from "../lib/api";
import { number } from "../lib/format";
import { failureMessage, type PanelState } from "../lib/panel";
import { useMarket } from "../lib/useMarket";
import { commandHref } from "./commands";
import { Panel, stamp } from "./Panel";

type Schema = components["schemas"];
type Series = Schema["MacroSeries"];
type Row = Schema["MacroDashboard"]["series"][number];
const strip = ["DFEDTARU", "ECBDFR", "T10Y2Y", "CPIAUCNS", "UNRATE", "VIXCLS"];

function amount(value: number | null, unit: Series["unit"], change = false) {
  if (value === null) return "—";
  const decimals = unit === "USD" ? 4 : unit === "k jobs" ? 0 : 2;
  const suffix = unit === "%" ? (change ? " pp" : "%") : ` ${unit}`;
  return number(value, change, decimals) + suffix;
}

function period(iso: string, frequency: Series["frequency"]) {
  const date = new Date(iso);
  if (frequency === "quarterly") return `Q${1 + Math.floor(date.getUTCMonth() / 3)} ${date.getUTCFullYear()}`;
  if (frequency === "monthly") {
    return date.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
  }
  return stamp(iso);
}

function History({ series }: { series: Series }) {
  const { points, frequency, title, unit } = series;
  const values = points.flatMap(({ v }) => v === null ? [] : [v]);
  if (values.length < 2) return <span className="sparkline-empty">No history</span>;
  const low = Math.min(...values), span = Math.max(...values) - low;
  const end = Date.parse(points.at(-1)!.t);
  const start = new Date(end).setUTCFullYear(new Date(end).getUTCFullYear() - 5);
  const maxDays = { daily: 1, monthly: 31, quarterly: 92 }[frequency];
  const tradingDays = ["DGS2", "DGS10", "T10Y2Y", "VIXCLS", "DEXUSEU"].includes(series.id);
  let prev: number | undefined;
  const segments: [string, string][][] = [];
  for (const { t, v } of points) {
    if (v === null) {
      prev = undefined;
      continue;
    }
    const time = Date.parse(t);
    const gap = prev === undefined ? Infinity : (time - prev) / 86400000;
    const weekend = tradingDays && gap === 3 && new Date(time).getUTCDay() === 1;
    if (gap > maxDays && !weekend) segments.push([]);
    const x = 2 + 92 * (time - start) / (end - start);
    const y = span ? 26 - (v - low) / span * 24 : 14;
    segments.at(-1)!.push([x.toFixed(2), y.toFixed(2)]);
    prev = time;
  }
  return (
    <svg className="sparkline" viewBox="0 0 96 28" preserveAspectRatio="none" role="img"
      aria-label={`${title} · 5 years · ${values.length} observations in ${unit}, ${stamp(points[0].t)} to ${stamp(series.asOf)}`}>
      <path d={segments.map(line => `M${line.join("L")}`).join("")} vectorEffect="non-scaling-stroke" />
      {segments.filter(line => line.length === 1).map(([[x, y]]) =>
        <circle key={x} cx={x} cy={y} r="1" />)}
    </svg>
  );
}

function Indicator({ row, compact, retry }: { row: Row; compact: boolean; retry?: () => void }) {
  const data = "data" in row ? row.data : null;
  const { id, title } = "data" in row ? row.data : row;
  const status = "error" in row ? "error" : row.stale ? "stale" : "ok";
  const decision = id === "DFEDTARU" ? "FOMC decision" : id === "ECBDFR" ? "ECB decision" : null;
  return (
    <div role="row" className="macro-row" data-status={status}>
      <div role="rowheader" className="macro-name">
        {title}
        <small>{row.source}{!compact && <> · <code>{id}</code></>}</small>
      </div>
      {data && <>
        {!compact && <div role="cell" className="macro-history"><History series={data} /></div>}
        <div role="cell" className="macro-value">
          <strong>{amount(data.value, data.unit)}</strong>
          <small><time dateTime={row.asOf}>{period(row.asOf, data.frequency)}</time></small>
        </div>
        <div role="cell" className="macro-change">
          {amount(data.change, data.unit, true)}
          {!compact && <small>{data.previousAsOf
            ? <>vs <time dateTime={data.previousAsOf}>{period(data.previousAsOf, data.frequency)}</time></>
            : "No prior reading"}</small>}
        </div>
        {!compact && <div role="cell" className="macro-release">
          {data.nextRelease ? <time dateTime={data.nextRelease}>{stamp(data.nextRelease)}</time> : "—"}
          <small>{decision ?? "FRED release"}</small>
          {data.releaseNote && <small>{data.releaseNote}</small>}
        </div>}
        {data.note && <div className="macro-note" role="cell">{data.note}</div>}
      </>}
      {status !== "ok" && (
        <div className="macro-note" role="cell">
          {"error" in row
            ? <>{failureMessage(row.error)} · <time dateTime={row.asOf}>{stamp(row.asOf)}</time></>
            : <>Stale since <time dateTime={row.expiresAt}>{stamp(row.expiresAt)}</time>. {row.reason}</>}
          {retry && ("error" in row || !row.refreshing) && <button className="retry-link" onClick={retry}>Retry</button>}
        </div>
      )}
    </div>
  );
}

function Curve({ points }: Schema["YieldCurve"]) {
  const values = points.flatMap(({ v }) => v === null ? [] : [v]);
  if (!values.length) return <p className="message">No yields published for this date.</p>;
  const low = Math.floor(Math.min(...values) * 10) / 10;
  const high = Math.max(low + 0.1, Math.ceil(Math.max(...values) * 10) / 10);
  const x = (i: number) => i * 100 / (points.length - 1);
  const y = (v: number) => (high - v) / (high - low) * 100;
  const path = points.map(({ v }, i) => v === null ? ""
    : `${points[i - 1]?.v == null ? "M" : "L"}${x(i)},${y(v)}`).join(" ");
  return (
    <figure className="yield-chart">
      <figcaption>Par yield (%) by maturity</figcaption>
      <div className="yield-plot" role="img" aria-label="US Treasury par yield by maturity, percent">
        {[high, (low + high) / 2, low].map(v => (
          <span key={v} className="yield-tick" style={{ top: `${y(v)}%` }}><span>{number(v)}</span></span>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d={path} vectorEffect="non-scaling-stroke" />
        </svg>
        {points.map(({ tenor, v }, i) => (
          <div key={tenor} style={{ left: `${x(i)}%` }}>
            {v !== null && <i style={{ top: `${y(v)}%` }} />}
            <span>{tenor}</span>
          </div>
        ))}
      </div>
      <ul>{points.map(({ tenor, v }) => <li key={tenor}>{tenor} <b>{amount(v, "%")}</b></li>)}</ul>
      {values.length < points.length && <p>— No observation for this maturity.</p>}
    </figure>
  );
}

function curveState(
  state: Extract<PanelState<Schema["MacroDashboard"]>, { data: unknown }>,
): PanelState<Schema["YieldCurve"]> {
  const { curve } = state.data;
  const { retry } = state;
  if ("error" in curve) {
    const problem = { source: curve.source, asOf: curve.asOf, reason: failureMessage(curve.error) };
    return retry ? { ...problem, status: "error", retry } : { ...problem, status: "empty" };
  }
  if (curve.stale) return { ...curve, status: "stale", staleSince: curve.expiresAt,
    reason: curve.reason ?? "Refresh unavailable.", retry: curve.refreshing ? undefined : retry };
  if (state.status === "stale") return { ...state, ...curve, reason: state.reason, status: "stale" };
  return { ...curve, status: "ok" };
}

export function Macro({ compact = false }: { compact?: boolean }) {
  const state = useMarket("macro", "/dashboard");
  const loaded = state && "data" in state ? state : null;
  return (
    <>
      <Panel title={compact ? "Macro" : "Economic indicators"} state={state}
        delay={loaded ? "Delayed · lag varies" : undefined}
        actions={compact && <Link className="action" href={commandHref("MACRO")}>Open macro</Link>}>
        {({ series }) => <>
          <div role="table" aria-label="Economic indicators" className={compact ? "macro-strip" : "macro-table"}>
            {!compact && <div className="macro-row macro-head" role="row">
              {["Indicator", "5 years", "Latest", "Change", "Next date"].map(name =>
                <span key={name} role="columnheader">{name}</span>)}
            </div>}
            {series.map(row => {
              const { id } = "data" in row ? row.data : row;
              if (compact && !strip.includes(id)) return null;
              return <Indicator key={id} row={row} compact={compact} retry={loaded?.retry} />;
            })}
          </div>
          {!compact && <p className="macro-key">
            Changes compare consecutive observations. pp = percentage points. Gaps mark missing readings.
            Scheduled dates can precede availability on FRED.
          </p>}
          <p className="macro-terms">
            This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.{" "}
            <a href="https://fred.stlouisfed.org/docs/api/terms_of_use.html">Terms of use</a>
          </p>
        </>}
      </Panel>
      {!compact && loaded && (
        <Panel title="US Treasury yield curve" state={curveState(loaded)} delay="End of day">
          {data => <Curve {...data} />}
        </Panel>
      )}
    </>
  );
}
