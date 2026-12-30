"use client";

import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import { failureMessage, priceDelay } from "../lib/panel";
import { useMarket, value } from "../lib/useMarket";
import { commandHref, tickerCommand } from "./commands";
import { ExportCSV } from "./ExportCSV";
import { Panel, stamp } from "./Panel";
import styles from "./Portfolio.module.css";
import Link from "./WorkspaceLink";

type Schema = components["schemas"];

function Change({ amount, percent }: { amount: number | null; percent: number | null }) {
  if (amount === null) return <>—</>;
  return <span className={amount > 0 ? styles.up : amount < 0 ? styles.down : undefined}>
    {number(amount, true)}
    {percent !== null && <span className={styles.percent}>{number(percent, true)}%</span>}
  </span>;
}

function Position({ row }: { row: Schema["PortfolioRow"] }) {
  const { symbol, quantity, costBasis, valuation } = row;
  const priced = "quote" in valuation ? valuation : null;
  const reading = priced?.quote;
  const quote = reading?.data;
  const origin = "error" in valuation ? valuation : valuation.quote;
  return <tbody data-stale={reading?.stale}>
    <tr className={styles.position}>
      <th scope="row">
        <Link prefetch={false} href={commandHref(tickerCommand(symbol))}><code>{symbol}</code></Link>
        <span className={styles.name}>{quote?.name ?? "Name unavailable"}</span>
      </th>
      <td><span className={styles.label}>Units</span>
        {quantity.toLocaleString("en-US", { maximumFractionDigits: 8 })}</td>
      <td><span className={styles.label}>Cost / unit</span>
        {costBasis ? number(costBasis, false, precision(costBasis)) : "—"}</td>
      <td><span className={styles.label}>Price</span>
        {quote ? `${number(quote.price, false, precision(quote.price))} ${quote.currency}` : "—"}</td>
      <td className={styles.value}><span className={styles.label}>Value</span>
        {priced ? `${number(priced.value)} ${priced.quote.data.currency}` : "—"}</td>
      <td className={styles.change}><span className={styles.label}>Day change</span>
        <Change amount={priced?.dayChange ?? null} percent={quote?.changePct ?? null} /></td>
      <td className={styles.change}><span className={styles.label}>Gain / loss</span>
        <Change amount={priced?.gain ?? null} percent={priced?.gainPct ?? null} /></td>
    </tr>
    <tr><td className={styles.source} colSpan={7}>
      {quote && <><span>{quote.delay}</span> · </>}
      {origin.source} · <time dateTime={origin.asOf}>{stamp(origin.asOf)}</time>
      {quote?.exchange && ` · ${quote.exchange}`}
      {priced?.dayChange === null && " · Previous close unavailable"}
      {"error" in valuation && ` · ${failureMessage(valuation.error)}`}
      {reading?.stale && <> · Stale since <time dateTime={reading.expiresAt}>{stamp(reading.expiresAt)}</time>.
        {" "}{reading.reason ?? "Refresh unavailable."}</>}
    </td></tr>
  </tbody>;
}

export function Portfolio() {
  const state = useMarket("portfolio", "");
  const snapshot = value(state);
  if (state?.status === "empty" || (state?.status === "ok" && !state.data.rows.length)) {
    const disabled = state.status === "empty";
    return <Panel title="Positions"
      state={{ status: "empty", source: state.source, asOf: state.asOf,
        reason: disabled ? state.reason : "No positions configured." }}
      actions={<div className={styles.setup}>
        {disabled && <p>Only on a private installation, set <code>PORTFOLIO_WEB=private</code> on the web service
          for viewing and on both services for CSV. Restart the affected services.
          Everyone with access can see these positions.</p>}
        <p>Copy <code>config/portfolio.example.json</code> to <code>config/portfolio.json</code> on the API host.
          Replace the placeholders with a ticker, quantity and optional cost per unit. Keep the file private.</p>
        {!disabled && <button className="action" onClick={state.retry}>Check again</button>}
      </div>} />;
  }
  const delay = priceDelay(snapshot?.rows.map(({ valuation }) => "quote" in valuation ? valuation.quote : valuation));
  return <Panel title="Positions" state={state} delay={delay}>
    {({ rows, totals }) => {
      if (!rows.length) return <p className="message">No positions at the last check.</p>;
      const missing = rows.filter(row => "error" in row.valuation).length;
      const retry = state?.status === "ok" && rows.some(({ valuation }) =>
        "error" in valuation || (valuation.quote.stale && !valuation.quote.refreshing));
      return <>
        {(missing > 0 || retry) && <div className={styles.notice}>
          <span role="status">Prices available for {rows.length - missing} of {rows.length} positions.
            {missing > 0 && (totals.length ? " Subtotals exclude missing prices." : " No valuation available.")}</span>
          {retry && <button className="retry-link" onClick={state.retry}>Retry prices</button>}
        </div>}
        <table className={styles.table} aria-label="Portfolio positions">
          <thead><tr>
            <th scope="col">Security</th><th scope="col">Units</th><th scope="col">Cost / unit</th>
            <th scope="col">Price</th><th scope="col">Value</th>
            <th scope="col">Day change</th><th scope="col">Gain / loss</th>
          </tr></thead>
          {rows.map(row => <Position key={row.symbol} row={row} />)}
          <tfoot>{totals.map(total => <tr key={total.currency} data-stale={total.stale}>
            <th scope="row" colSpan={4}>{missing ? "Subtotal" : "Total"} · {total.currency}
              {total.stale && " · Stale"}</th>
            <td className={styles.value}><span className={styles.label}>Value</span>{number(total.value)}</td>
            <td><span className={styles.label}>Day change</span>
              <Change amount={total.dayChange} percent={total.dayChangePct} /></td>
            <td />
          </tr>)}</tfoot>
        </table>
        <div className={styles.summary}>
          <p>Day change uses each listing’s previous close. Sessions can differ.
            Totals stay in the quoted currency. Gains exclude dividends, fees and taxes.</p>
          <ExportCSV view="portfolio" />
        </div>
      </>;
    }}
  </Panel>;
}
