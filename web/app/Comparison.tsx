"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import { failureMessage, priceDelay } from "../lib/panel";
import { fields, metrics, reading, type Metric } from "../lib/screener";
import { normalizeSymbol } from "../lib/symbol";
import { useMarket, value } from "../lib/useMarket";
import { useWatchlist } from "../lib/useWatchlist";
import { commandHref, comparisonRanges, tickerCommand } from "./commands";
import { ExportCSV } from "./ExportCSV";
import { Panel, stamp } from "./Panel";
import Link, { focusWorkspace } from "./WorkspaceLink";
import styles from "./Comparison.module.css";

const ComparisonChart = dynamic(() => import("./ComparisonChart"), {
  ssr: false,
  loading: () => <div role="progressbar" aria-label="Loading chart" className="plot skeleton"><i /><i /><i /></div>,
});
type Schema = components["schemas"];
type Row = Schema["ComparisonRow"];
type Selection = { first: string; second: string; range: Schema["ComparisonRange"] };

function PairForm({ first, second, range, universe }: Selection & { universe?: string[] }) {
  const router = useRouter();
  const watch = useWatchlist();
  const [left, setLeft] = useState(first);
  const [right, setRight] = useState(second);
  const [problem, setProblem] = useState("");

  function field(position: "First" | "Second", input: string, set: (value: string) => void) {
    function edit(value: string) {
      setProblem("");
      set(value);
    }
    return <div className={styles.field}>
      <label htmlFor={`ticker-${position}`}>{position} ticker</label>
      <input id={`ticker-${position}`} autoComplete="off" autoCapitalize="characters" spellCheck={false}
        maxLength={24} value={input} onChange={event => edit(event.target.value)}
        onKeyDown={event => { if (event.key === "Escape") event.currentTarget.blur(); }} />
      <select aria-label={`Choose ${position.toLowerCase()} ticker`} value="" onChange={event => edit(event.target.value)}>
        <option value="" disabled>Lists</option>
        <optgroup label="Watchlist">
          {watch.entries?.length ? watch.entries.map(({ symbol }) => <option key={symbol}>{symbol}</option>)
            : <option disabled>{watch.entries ? "Empty" : "Unavailable"}</option>}
        </optgroup>
        <optgroup label="Screener">
          {universe?.map(symbol => <option key={symbol}>{symbol}</option>) ?? <option disabled>Unavailable</option>}
        </optgroup>
      </select>
    </div>;
  }

  return <form className={styles.pair} onSubmit={event => {
    event.preventDefault();
    const a = normalizeSymbol(left), b = normalizeSymbol(right);
    if (!a || !b || a === b) {
      setProblem("Enter two different tickers, including exchange suffixes when needed.");
      return;
    }
    setLeft(a);
    setRight(b);
    focusWorkspace();
    router.push(commandHref(`COMP ${a} ${b} ${range}`));
  }}>
    {field("First", left, setLeft)}
    {field("Second", right, setRight)}
    <button className="action" type="submit">Compare</button>
    {problem && <p role="alert">{problem}</p>}
    {watch.state?.status === "error" && <p role="alert">
      {watch.state.reason} · {watch.state.source} · {stamp(watch.state.asOf)}
      <button type="button" className="retry-link" onClick={watch.state.retry}>Retry watchlist</button>
    </p>}
  </form>;
}

type Measure = Metric | "range";
const measures: Measure[] = ["price", "changePct", "range", ...fields.filter(k => k !== "price" && k !== "changePct")];

function cell(row: Row, key: Measure) {
  const quote = "data" in row.market ? row.market.data : null;
  if (key === "range") {
    return quote?.low52 && quote.high52
      ? <>{number(quote.low52, false, precision(quote.low52))} – {number(quote.high52, false, precision(quote.high52))}</>
      : "—";
  }
  const amount = reading(row, key);
  if (amount === null) return "—";
  if (key === "price") return `${number(amount, false, precision(amount))} ${quote?.currency}`;
  if (key === "changePct") return <>
    {quote?.change != null && <span>{number(quote.change, true, precision(quote.price))} </span>}
    ({number(amount, true)}%)
  </>;
  return `${number(amount)}${key === "marketCap" ? " USD bn" : metrics[key].unit}`;
}

function Metrics({ rows }: { rows: Row[] }) {
  return <table className={styles.table} aria-label="Comparison metrics">
    <thead><tr>
      <th scope="col">Metric</th>
      {rows.map(({ symbol }) => <th key={symbol} scope="col">
        <Link href={commandHref(tickerCommand(symbol))}><code>{symbol}</code></Link>
      </th>)}
    </tr></thead>
    <tbody>{measures.map(key => <tr key={key}>
      <th scope="row">{key === "range" ? "52-week range" : metrics[key].title}</th>
      {rows.map(row => {
        const market = "data" in row.market && row.market.stale;
        const facts = "data" in row.facts && row.facts.stale;
        const stale = key === "marketCap" || key === "pe" ? market || facts
          : key === "netMargin" || key === "revenueCagr" || key === "netDebtEbitda" ? facts : market;
        return <td key={row.symbol} data-stale={stale}>{cell(row, key)}</td>;
      })}
    </tr>)}</tbody>
  </table>;
}

function Origin({ label, item }: { label: string; item: Row["market" | "facts" | "history"] }) {
  return <p data-stale={"data" in item && item.stale}>
    {label} · {item.source} · <time dateTime={item.asOf}>{stamp(item.asOf)}</time>
    {"error" in item ? ` · ${failureMessage(item.error)}` : <>
      {"delay" in item.data && ` · ${item.data.delay}`}
      {"adjustment" in item.data && ` · ${item.data.adjustment}`}
      {"omitted" in item.data && item.data.omitted > 0 && ` · ${item.data.omitted} invalid bars omitted`}
      {"fiscalEnd" in item.data && ` · FY ended ${stamp(item.data.fiscalEnd)}`}
      {"valuationNote" in item.data && item.data.valuationNote && ` · ${item.data.valuationNote}`}
      {item.stale && ` · Stale since ${stamp(item.expiresAt)}. ${item.reason ?? "Refresh unavailable."}`}
    </>}
  </p>;
}

export function Comparison({ first, second, range, invalidAt }: Selection & { invalidAt?: string }) {
  const router = useRouter();
  const symbols: [string, string] = [first, second];
  const result = useMarket("compare", invalidAt ? null : `?symbols=${symbols.map(encodeURIComponent).join(",")}&range=${range}`);
  const state = invalidAt ? {
    status: "empty" as const, source: "Meridian", asOf: invalidAt,
    reason: "Enter two different tickers and an optional range: 1M, 3M or 1Y. Example: COMP AAPL MSFT 3M.",
  } : result;
  const data = value(state);
  const delay = priceDelay(data?.rows.flatMap(row => [row.market, row.history]));
  return <Panel title="Price comparison" state={state} delay={delay}
    toolbar={<div className={styles.toolbar}>
      <PairForm first={first} second={second} range={range} universe={data?.universe} />
      {!invalidAt && <div className={styles.controls}>
        <div className="ranges" role="group" aria-label="Comparison range">
          {comparisonRanges.map(period => <button key={period} aria-pressed={period === range}
            onClick={() => router.push(commandHref(`COMP ${first} ${second} ${period}`), { scroll: false })}>
            {period.toUpperCase()}
          </button>)}
        </div>
        {data && <ExportCSV view="compare" symbols={symbols} range={range} />}
      </div>}
    </div>}>
    {({ rows }) => {
      const [a, b] = rows;
      const retry = state?.status === "ok" && rows.some(row =>
        [row.market, row.facts, row.history].some(item => "error" in item || (item.stale && !item.refreshing)));
      return <>
        <div className={styles.results}>
          <div className={styles.chart}>
            {"data" in a.history && "data" in b.history && a.history.data.points.length >= 2
              ? <ComparisonChart key={range} lines={[
                { symbol: a.symbol, history: a.history }, { symbol: b.symbol, history: b.history },
              ]} />
              : <p className="message" role="status">Two common closing dates are needed to draw both lines.</p>}
          </div>
          <div>
            <Metrics rows={rows} />
            <p className={styles.note}>Prices and ranges use each listing’s currency. No currency conversion.
              Market cap is estimated. A dash means the inputs are unavailable.</p>
          </div>
        </div>
        <div className={styles.sources}>
          {rows.map(({ symbol, market, facts, history }) => <div key={symbol}>
            <h3><code>{symbol}</code> {"data" in market && market.data.name}</h3>
            <Origin label="Price" item={market} />
            <Origin label="History" item={history} />
            <Origin label={"error" in facts ? "Filings" : "Filed"} item={facts} />
          </div>)}
        </div>
        {retry && <button className="retry-link" onClick={state.retry}>Retry</button>}
      </>;
    }}
  </Panel>;
}
