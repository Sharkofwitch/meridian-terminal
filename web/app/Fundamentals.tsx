"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import type { PanelState } from "../lib/panel";
import { Panel, stamp } from "./Panel";
import styles from "./Fundamentals.module.css";

type Facts = components["schemas"]["CompanyFacts"];
type Statement = components["schemas"]["Statement"];
const tables = {
  "Income statement": {
    revenue: "Revenue", grossProfit: "Gross profit", operatingIncome: "Operating income",
    pretaxIncome: "Pretax income", tax: "Income tax", netIncome: "Net income", eps: "Diluted EPS",
  },
  "Balance sheet": {
    cash: "Cash & equivalents", assets: "Total assets", liabilities: "Total liabilities",
    debt: "Debt", equity: "Equity", shares: "Shares outstanding",
  },
  "Cash flow": {
    operatingCashFlow: "Operating cash flow", depreciation: "D&A", capex: "Capital expenditures",
    investingCashFlow: "Investing cash flow", financingCashFlow: "Financing cash flow",
  },
} satisfies Record<string, Partial<Record<keyof Statement, string>>>;

const narrow = "(max-width: 760px)";
function watchWidth(update: () => void) {
  const query = matchMedia(narrow);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

function cell(statement: Statement, field: string) {
  const value = statement[field as keyof Statement];
  if (typeof value !== "number") return "—";
  if (field === "eps") return number(value);
  if (value && Math.abs(value) < 500_000) return value > 0 ? "<1" : ">−1";
  return number(value / 1e6, false, 0);
}

function Statements({ facts }: { facts: Facts }) {
  const [quarterly, setQuarterly] = useState(!facts.annual.length);
  const [first, setFirst] = useState(0);
  const size = useSyncExternalStore(watchWidth, () => matchMedia(narrow).matches, () => false) ? 3 : 6;
  const series = quarterly ? facts.quarterly : facts.annual;
  const offset = Math.floor(Math.min(first, Math.max(0, series.length - 1)) / size) * size;
  const periods = series.slice(offset, offset + size);
  function turnPage(button: HTMLButtonElement, next: number) {
    setFirst(next);
    if (next === 0 || next + size >= series.length) {
      requestAnimationFrame(() => button.parentElement?.querySelector<HTMLButtonElement>("button:enabled")?.focus());
    }
  }
  return (
    <>
      <div className={`chart-toolbar ${styles.toolbar}`}>
        <div className="ranges" role="group" aria-label="Statement frequency">
          {["Annual", "Quarterly"].map(label => (
            <button key={label} tabIndex={0} aria-pressed={quarterly === (label === "Quarterly")}
              onClick={() => { setQuarterly(label === "Quarterly"); setFirst(0); }}>
              {label}
            </button>
          ))}
        </div>
        {series.length > size && (
          <div className="ranges" role="group" aria-label="Statement periods">
            <button tabIndex={0} disabled={!offset} onClick={e => turnPage(e.currentTarget, offset - size)}>Newer</button>
            <button tabIndex={0} disabled={offset + size >= series.length} onClick={e => turnPage(e.currentTarget, offset + size)}>Older</button>
          </div>
        )}
      </div>
      {!periods.length ? (
        <p className="message">No {quarterly ? "quarterly" : "annual"} statements in the available filings.</p>
      ) : (
        <>
          <p className={styles.note}>USD and shares in millions · EPS in USD · — unavailable</p>
          {facts.splitPeriodEnds.some(end => end > series[series.length - 1].end) &&
            <p className={styles.note}>Stock split reported. EPS and shares use each filing’s original basis.</p>}
          {periods.some(p => p.derived?.length) &&
            <p className={styles.note}>* Calculated by subtracting the prior quarter’s year-to-date total.</p>}
          {Object.entries(tables).map(([title, rows]) => (
            <table key={title} className={styles.statement}>
              <caption>{title}</caption>
              <thead>
                <tr>
                  <th scope="col">{title === "Balance sheet" ? "As of" : "Period ended"}</th>
                  {periods.map(p => (
                    <th scope="col" key={p.end}>
                      {p.period} {p.fy}
                      <time dateTime={p.end}>{stamp(p.end)}</time>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(rows).map(([field, label]) => (
                  <tr key={field}>
                    <th scope="row">{label}</th>
                    {periods.map(p => (
                      <td key={p.end}>{cell(p, field)}{p.derived?.includes(field) && <sup>*</sup>}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
          <div className={styles.filings}>
            <span>Filings</span>
            {periods.map(p => (
              <a key={p.end} target="_blank" rel="noreferrer"
                href={`https://www.sec.gov/Archives/edgar/data/${Number(facts.cik)}/${p.accession.replaceAll("-", "")}/${p.accession}-index.htm`}>
                {p.period} {p.fy} · {stamp(p.filed)}
              </a>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Ratios({ facts }: { facts: Facts }) {
  const [active, setActive] = useState<{ name: string; below: boolean }>();
  function show(button: HTMLElement, name: string) {
    setActive({ name, below: button.getBoundingClientRect().top < 300 });
  }
  useEffect(() => {
    if (!active) return;
    // Hover alone does not move focus. Dismiss before the dashboard shortcut.
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setActive(undefined);
      }
    }
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [active]);
  if (!facts.annual.length) return <p className="message">Ratios require a full fiscal year.</p>;
  return (
    <>
      <p className={styles.note}>Year ended {stamp(facts.annual[0].end)} · 5-year growth</p>
      <p className={styles.note}>Hover, focus or tap a ratio for its formula.</p>
      <div className={styles.ratios}>
        {Object.entries(facts.ratios).map(([name, { value, unit, formula, reason }], index) => (
          <div key={name}>
            <button
              tabIndex={0}
              aria-describedby={active?.name === name ? `formula-${index}` : undefined}
              onPointerEnter={e => {
                if (e.pointerType === "mouse" && matchMedia("(any-hover: hover)").matches) show(e.currentTarget, name);
              }}
              onPointerLeave={e => {
                if (e.pointerType === "mouse" && active?.name === name && !e.currentTarget.matches(":focus")) setActive(undefined);
              }}
              onFocus={e => { if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget, name); }}
              onBlur={() => setActive(undefined)}
              onClick={e => {
                e.currentTarget.focus({ preventScroll: true });
                if (active?.name === name) setActive(undefined);
                else show(e.currentTarget, name);
              }}
            >
              <span>{name}</span>
              <strong>{value === null ? "—" : unit === "USD"
                ? `$${number(value / 1e6, false, 1)}m` : `${number(value)}${unit}`}</strong>
            </button>
            {active?.name === name && (
              <div role="tooltip" id={`formula-${index}`} className={styles.formula} data-below={active.below}>
                {formula}
                {reason && <p>{reason}</p>}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

export function Fundamentals({ state }: { state?: PanelState<Facts> }) {
  const statements = (
    <Panel title="Financial statements" state={state} delay={state && "data" in state ? "As filed" : undefined}>
      {facts => <Statements facts={facts} />}
    </Panel>
  );
  if (!state || !("data" in state)) return statements;
  const { annual, quote, valuationNote } = state.data;
  const latest = annual[0];
  const ratioState: PanelState<Facts> = state.status === "ok" && quote?.stale && !valuationNote
    ? { ...state, status: "stale", staleSince: quote.expiresAt, reason: `Price: ${quote.reason ?? "Refresh unavailable."}` }
    : state;
  return (
    <div className={styles.layout}>
      {statements}
      <Panel title="Ratios" state={{ ...ratioState, asOf: latest?.filed ?? state.asOf }}
        delay={latest && `FY ${latest.fy}`}
        detail={quote && !valuationNote ? (
          <div className={styles.quote}>
            {number(quote.data.price, false, precision(quote.data.price))} USD · {quote.data.delay}<br />
            {quote.source} · <time dateTime={quote.asOf}>{stamp(quote.asOf)}</time>
            {quote.stale && state.status === "stale" && <div>Price stale since {stamp(quote.expiresAt)}. {quote.reason}</div>}
          </div>
        ) : valuationNote && <div className={styles.quote}>{valuationNote}</div>}>
        {facts => <Ratios facts={facts} />}
      </Panel>
    </div>
  );
}
