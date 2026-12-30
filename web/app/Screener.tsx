"use client";

import { useRef, useState } from "react";
import { number } from "../lib/format";
import { failureMessage, priceDelay } from "../lib/panel";
import {
  fields, filterRows, metrics, parseRange, reading, sortRows,
  type Direction, type Filters, type Metric, type Row, type SortKey,
} from "../lib/screener";
import { useMarket } from "../lib/useMarket";
import { commandHref, tickerCommand } from "./commands";
import { ExportCSV } from "./ExportCSV";
import { Panel, stamp } from "./Panel";
import styles from "./Screener.module.css";
import Link from "./WorkspaceLink";

function options(mode: "filter" | "sort") {
  return fields.map(key => {
    const { title, unit } = metrics[key];
    return <option key={key} value={key}>{title}{mode === "filter" && unit && ` (${unit})`}</option>;
  });
}

function Ranges({ filters, update }: { filters: Filters; update: (next: Filters) => void }) {
  const select = useRef<HTMLSelectElement>(null);
  const [field, setField] = useState<Metric>("price");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [invalid, setInvalid] = useState(false);

  function edit(key: Metric, next = filters) {
    setField(key);
    setMin(String(next[key]?.min ?? ""));
    setMax(String(next[key]?.max ?? ""));
    setInvalid(false);
  }

  function remove(key?: Metric) {
    const next = key ? { ...filters } : {};
    if (key) delete next[key];
    update(next);
    edit(field, next);
    select.current?.focus();
  }

  return (
    <div>
      <form className={styles.range} aria-label="Filter stocks"
        onChange={() => setInvalid(false)}
        onKeyDown={event => {
          if (event.key === "Escape" && event.target instanceof HTMLInputElement) event.target.blur();
        }}
        onSubmit={event => {
          event.preventDefault();
          const range = parseRange(min, max);
          setInvalid(!range);
          if (range) update({ ...filters, [field]: range });
        }}>
        <label>Filter by
          <select ref={select} value={field} onChange={event => edit(event.target.value as Metric)}>
            {options("filter")}
          </select>
        </label>
        <label>Minimum
          <input value={min} onChange={event => setMin(event.target.value)} aria-invalid={invalid} />
        </label>
        <label>Maximum
          <input value={max} onChange={event => setMax(event.target.value)} aria-invalid={invalid} />
        </label>
        <button className="action" type="submit">Apply</button>
      </form>
      {invalid && <p role="alert" className={styles.note}>
        Enter at least one number without thousands separators. The minimum cannot exceed the maximum.
      </p>}
      {Object.keys(filters).length > 0 && <div className={styles.applied}>
        {fields.map(key => {
          const bounds = filters[key];
          if (!bounds) return null;
          const { min, max } = bounds;
          const { title, unit } = metrics[key];
          const range = min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min} to ${max}`;
          return <button key={key} onClick={() => remove(key)}>
            <span className="sr-only">Remove filter: </span>
            {title} {range}{unit === "%" ? "%" : unit.startsWith("USD") ? ` ${unit}` : ""}
            <span aria-hidden="true">×</span>
          </button>;
        })}
        <button className="retry-link" onClick={() => remove()}>Clear filters</button>
      </div>}
    </div>
  );
}

function Coverage({ rows, retry }: { rows: Row[]; retry?: () => void }) {
  // Keep failed inputs visible even if a filter removes every affected row.
  const issues = new Map<string, string[]>();
  for (const { symbol, market, facts } of rows) {
    for (const part of [market, facts]) {
      const problem = "error" in part
        ? `${stamp(part.asOf)} · ${failureMessage(part.error)}`
        : part.stale ? `Stale since ${stamp(part.expiresAt)}. ${part.refreshing ? "" : part.reason ?? ""}` : null;
      if (!problem) continue;
      const text = `${part.source} · ${problem}`;
      issues.set(text, [...(issues.get(text) ?? []), symbol]);
    }
  }
  if (!issues.size) return null;
  return <div className={styles.coverage} role="status">
    {[...issues].map(([text, symbols]) =>
      <p key={text}>{symbols.length < rows.length && `${symbols.join(", ")} · `}{text}</p>)}
    {retry && <button className="retry-link" onClick={retry}>Retry</button>}
  </div>;
}

function Stock({ row, sort, focus }: { row: Row; sort: SortKey; focus: Metric }) {
  const { symbol, market, facts } = row;
  const quote = "data" in market ? market.data : null;
  const report = "data" in facts ? facts.data : null;
  const secondary = focus === "changePct" ? "marketCap" : "changePct";
  return <tbody data-stale={("stale" in market && market.stale) || ("stale" in facts && facts.stale)}>
    <tr className={styles.values}>
      <th scope="row"><Link href={commandHref(tickerCommand(symbol))}><code>{symbol}</code></Link></th>
      {fields.map(key => {
        const value = reading(row, key);
        const { short, unit } = metrics[key];
        const priority = key === "price" || key === focus ? "main" : key === secondary ? "next" : "more";
        return <td key={key} data-selected={sort === key} data-priority={priority}>
          <span className={styles.mobileLabel}>{short}{key === "marketCap" && " (bn)"}</span>
          {value === null ? "—" : number(value, key === "changePct") + (unit === "%" || unit === "×" ? unit : "")}
        </td>;
      })}
    </tr>
    <tr><td className={styles.basis} colSpan={fields.length + 1}>
      <div>
        {quote?.name && <span>{quote.name}</span>}
        {quote ? <span><span className={styles.delay}>{quote.delay}</span> · <time dateTime={market.asOf}>{stamp(market.asOf)}</time></span> : "Price unavailable"}
        {report ? <span>FY {stamp(report.fiscalEnd)} · filed <time dateTime={facts.asOf}>{stamp(facts.asOf)}</time></span>
          : "Filing unavailable"}
        {report?.valuationNote && <span>{report.valuationNote}</span>}
        <Link className="filings-link" href={commandHref(`FILE ${symbol}`)} aria-label={`Filings for ${symbol}`}>Filings</Link>
      </div>
    </td></tr>
  </tbody>;
}

export function Screener() {
  const state = useMarket("screener", "");
  const loaded = state && "data" in state ? state : null;
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<SortKey>("symbol");
  const [direction, setDirection] = useState<Direction>("ascending");
  const [expanded, setExpanded] = useState(false);
  const reverse = direction === "ascending" ? "descending" : "ascending";
  const arrow = direction === "ascending" ? "↑" : "↓";
  const delay = priceDelay(loaded?.data.rows.map(row => row.market));
  const matches = sortRows(filterRows(loaded?.data.rows ?? [], filters), sort, direction);
  const focus = sort === "symbol" || sort === "price"
    ? fields.find(key => key !== "price" && filters[key]) ?? "changePct" : sort;

  function heading(key: SortKey) {
    const active = sort === key;
    const text = key === "symbol" ? "Ticker" : metrics[key].short;
    return <th key={key} scope="col" aria-sort={active ? direction : undefined}>
      <button onClick={() => { setSort(key); setDirection(active ? reverse : "ascending"); }}>
        {text}{active && <span aria-hidden="true"> {arrow}</span>}
      </button>
    </th>;
  }

  return <Panel title="Curated US stocks" state={state} delay={delay}>
    {({ rows }) => <>
      <div className={styles.toolbar}>
        <Ranges filters={filters} update={setFilters} />
        <div className={styles.count}>
          <span role="status">{matches.length} of {rows.length} stocks</span>
          <button className="action" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>All metrics</button>
          <ExportCSV view="screener" symbols={matches.map(row => row.symbol)} />
        </div>
      </div>
      <div className={styles.mobileSort}>
        <label>Sort by
          <select value={sort} onChange={event => {
            setSort(event.target.value as SortKey);
            setDirection("ascending");
          }}>
            <option value="symbol">Ticker</option>
            {options("sort")}
          </select>
        </label>
        <button className="action" aria-label={`Sort ${reverse}`} onClick={() => setDirection(reverse)}>{arrow}</button>
      </div>
      <Coverage rows={rows} retry={loaded?.status === "ok" ? loaded.retry : undefined} />
      <p className={styles.note}>USD · Estimated cap in billions · Price cache 15 min · Filing cache 24 h</p>
      {matches.length ? <table className={styles.table} aria-label="Screen results" data-expanded={expanded}>
        <thead><tr>{heading("symbol")}{fields.map(heading)}</tr></thead>
        {matches.map(row => <Stock key={row.symbol} row={row} sort={sort} focus={focus} />)}
      </table> : <p className="message" role="status">{rows.length
        ? "No matches. Widen a range or clear the filters." : "No securities in this universe."}</p>}
      <details className={styles.guide}>
        <summary>Universe and calculations</summary>
        <p>Fixed US sample: {rows.map(row => row.symbol).join(", ")}. This list does not track an index.
          Filters include both bounds and use unrounded values. Missing values (—) sort last and fail an active range.</p>
        <p>Day compares the latest price with the previous close. The current session can still be open.
          Yield uses dividends over 365 days divided by price. Distances show the percentage above the
          52-week low or below the high. RSI 14 uses Wilder smoothing on adjusted daily closes.</p>
        <p>Estimated cap uses fiscal year-end shares. P/E uses positive diluted earnings per share.
          Net margin is net income divided by revenue. Growth is five-year compound annual revenue growth.
          Leverage is net debt divided by positive EBITDA.</p>
      </details>
    </>}
  </Panel>;
}
