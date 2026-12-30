"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { components } from "../lib/api";
import { normalizeSymbol } from "../lib/symbol";
import { useMarket, value } from "../lib/useMarket";
import { commandHref, tickerCommand } from "./commands";
import { Panel, stamp } from "./Panel";
import Link, { focusWorkspace } from "./WorkspaceLink";
import styles from "./Filings.module.css";

type Filing = components["schemas"]["Filing"];
const forms = ["10-K", "10-Q", "8-K", "DEF 14A", "4"] as const satisfies readonly Filing["form"][];
const formName = (form: string) => form === "4" ? "Form 4" : form;
const delay = "Delayed · 24 h cache";

function Dates({ filing }: { filing: Filing }) {
  return <div className={styles.dates}>
    <span>Filed <time dateTime={filing.filed}>{stamp(filing.filed)}</time></span>
    <span>Report date {filing.reportDate ? <time dateTime={filing.reportDate}>{stamp(filing.reportDate)}</time> : "—"}</span>
  </div>;
}

function Reader({ symbol, filing, close }: { symbol: string; filing: Filing; close: () => void }) {
  const state = useMarket("filing", `/${encodeURIComponent(symbol)}/${filing.accession}`);
  const back = useRef<HTMLButtonElement>(null);
  const headings = value(state)?.blocks.flatMap((block, i) =>
    block.kind === "heading" ? [{ text: block.text, index: i }] : []) ?? [];
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
    back.current?.closest("article")?.scrollIntoView({ block: "start" });
  }, []);

  return <article className={styles.reader}>
    <Panel title="Filing reader" state={state} delay={delay} toolbar={<>
      <div className={styles.tools}>
        <button ref={back} onClick={close}>← Back to filings</button>
        <a href={filing.url} target="_blank" rel="noreferrer">EDGAR original ↗</a>
      </div>
      <h3>{symbol} · {formName(filing.form)}</h3>
      <Dates filing={filing} />
    </>}>
      {doc => <>
        <p className={styles.notice}>
          {doc.truncated && <strong>Truncated preview. </strong>}
          Primary document only. Layout simplified; images omitted.
          {doc.truncated && " Open the EDGAR original for the full text."}
        </p>
        <div className={styles.copy}>
          {headings.length > 1 && <details className={styles.outline}>
            <summary>Document headings</summary>
            <ol>{headings.map(({ index, text }) =>
              <li key={index}><button onClick={event => {
                event.currentTarget.closest("details")!.open = false;
                const target = document.getElementById(`section-${index}`);
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: "start" });
              }}>{text}</button></li>
            )}</ol>
          </details>}
          {doc.blocks.map((block, i) => {
            if (block.kind !== "table") {
              return block.kind === "heading"
                ? <h4 key={i} id={`section-${i}`} tabIndex={-1}>{block.text}</h4>
                : <p key={i}>{block.text}</p>;
            }
            return <div key={i} className={styles.scroll} tabIndex={0}>
              <table><tbody>{block.rows.map((row, r) =>
                <tr key={r}>{row.map((cell, c) => {
                  const Cell = cell.header ? "th" : "td";
                  return <Cell key={c} colSpan={cell.colSpan} rowSpan={cell.rowSpan}>{cell.text}</Cell>;
                })}</tr>
              )}</tbody></table>
            </div>;
          })}
        </div>
        <div className={styles.tools}>
          <button onClick={close}>← Back to list</button>
          <a href={filing.url} target="_blank" rel="noreferrer">
            {doc.truncated ? "Continue on EDGAR" : "View on EDGAR"} ↗
          </a>
        </div>
      </>}
    </Panel>
  </article>;
}

export function Filings({ symbol }: { symbol: string }) {
  const router = useRouter();
  const [form, setForm] = useState("");
  const [ticker, setTicker] = useState(symbol);
  const [invalid, setInvalid] = useState(false);
  const [selected, setSelected] = useState<Filing>();
  const opener = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLSelectElement>(null);
  const path = `/${encodeURIComponent(symbol)}` + (form ? `?form=${encodeURIComponent(form)}` : "");
  const state = useMarket("filings", path);
  const data = value(state);

  function close() {
    setSelected(undefined);
    requestAnimationFrame(() => {
      const target = opener.current?.isConnected ? opener.current : filter.current;
      target?.focus();
      target?.scrollIntoView({ block: "nearest" });
    });
  }

  return <div className={styles.layout}>
    {selected && <Reader key={selected.accession} symbol={symbol} filing={selected} close={close} />}
    <Panel title="Recent filings" state={state} delay={delay} toolbar={<>
      <form className={styles.controls} onSubmit={event => {
        event.preventDefault();
        const next = normalizeSymbol(ticker);
        if (!next) return setInvalid(true);
        setTicker(next);
        focusWorkspace();
        router.push(commandHref(`FILE ${next}`));
      }}>
        <label>Ticker
          <input value={ticker} autoComplete="off" autoCapitalize="characters" spellCheck={false}
            maxLength={24} onChange={event => { setInvalid(false); setTicker(event.target.value); }}
            onKeyDown={event => { if (event.key === "Escape") event.currentTarget.blur(); }} />
        </label>
        <button type="submit" className="action">Open</button>
        <label>Form type
          <select ref={filter} value={form} onChange={event => {
            setForm(event.target.value);
            setSelected(undefined);
          }}>
            <option value="">All five</option>
            {forms.map(item => <option key={item} value={item}>{formName(item)}</option>)}
          </select>
        </label>
      </form>
      {invalid && <p role="alert">Enter a valid ticker.</p>}
      <div className={styles.issuer}>
        <Link href={commandHref(tickerCommand(symbol))}><code>{symbol}</code></Link>
        {data?.name}
      </div>
    </>}>
      {list => <>
        <p className={styles.note}>Up to {list.limit} recent filings · newest first</p>
        {list.omitted > 0 && <p className={styles.note} role="status">
          {list.omitted} incomplete SEC {list.omitted === 1 ? "record" : "records"} omitted.
        </p>}
        {!list.items.length ? <p className="message">No recent {form && `${formName(form)} `}filings found.</p> :
          <ol className={styles.list} aria-label="Filings">
            {list.items.map(item => {
              const label = formName(item.form);
              return <li key={item.accession} data-selected={item.accession === selected?.accession}>
                <div>
                  <strong>{label}</strong>
                  <Dates filing={item} />
                  <small>{item.accession}</small>
                </div>
                <div className={styles.actions}>
                  {item.readable ?
                    <button className="action" aria-label={`Read ${label} filed ${stamp(item.filed)} · ${item.accession}`}
                      aria-pressed={selected?.accession === item.accession} onClick={event => {
                        opener.current = event.currentTarget;
                        setSelected(item);
                      }}>Read</button> : <small>EDGAR only</small>}
                  <a href={item.url} target="_blank" rel="noreferrer"
                    aria-label={`EDGAR · ${label} · ${item.accession}`}>EDGAR ↗</a>
                </div>
              </li>;
            })}
          </ol>}
      </>}
    </Panel>
  </div>;
}
