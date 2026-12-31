"use client";

import { useRef, useState } from "react";
import type { components } from "../lib/api";
import { normalizeSymbol } from "../lib/symbol";
import { useAlerts } from "./AlertProvider";
import { Panel, stamp } from "./Panel";
import styles from "./Alerts.module.css";

type Schema = components["schemas"];
type Rule = Schema["AlertRow"]["rule"];
type Kind = Rule["kind"];
type Form = Schema["Filing"]["form"];
type Direction = Schema["ThresholdRule"]["direction"];

const kinds: Record<Kind, string> = {
  price: "Price", change: "Day change", rsi: "RSI 14", filing: "SEC filing", earnings: "Earnings",
};
const hints: Record<Kind, string> = {
  price: "Use the quoted unit. A match repeats only after the price returns to the other side.",
  change: "Signed % since the previous close. Use a negative value for a drop. Once per UTC quote date.",
  rsi: "Daily RSI 14, from 0 to 100. A new match requires a reading on the other side first.",
  filing: "The first complete list after creation or resume sets the baseline. New filings can lag by 24 h.",
  earnings: "Include today and the next 1–30 days in Berlin. One entry per date. Estimated dates can move.",
};
const statuses = {
  pending: "Checking", met: "Matched", watching: "Watching", unavailable: "Cannot check", paused: "Paused",
};

function condition(rule: Rule) {
  if (rule.kind === "earnings") return `Earnings within ${rule.days} ${rule.days === 1 ? "day" : "days"}`;
  if (rule.kind === "filing") return `New ${rule.form === "4" ? "Form 4" : rule.form ?? "SEC"} filing`;
  const sign = rule.direction === "atLeast" ? "≥" : "≤";
  return `${kinds[rule.kind]} ${sign} ${rule.threshold}${rule.kind === "change" ? "%" : ""}`;
}

function Reading({ data, last }: { data: Schema["AlertReading"]; last?: boolean }) {
  const { value, source, asOf, delay, unit } = data;
  const text = typeof value === "number" ? value.toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 8, signDisplay: unit === "%" ? "exceptZero" : "auto",
  }) : value;
  return <>
    <div className={styles.value}>
      {last && <span>Last valid · </span>}
      <strong title={String(value)}>{text}{unit && (unit === "%" ? "%" : ` ${unit}`)}</strong>
    </div>
    <div className={styles.meta}>{source} · <time dateTime={asOf}>{stamp(asOf)}</time> · {delay}</div>
  </>;
}

function AddRule({ full, disabled }: { full: boolean; disabled: boolean }) {
  const { change } = useAlerts();
  const ticker = useRef<HTMLInputElement>(null);
  const value = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<Kind>("price");
  const [direction, setDirection] = useState<Direction>("atLeast");
  const [form, setForm] = useState<Form | "">("");
  const [invalid, setInvalid] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const symbol = normalizeSymbol(ticker.current?.value ?? "");
    if (!symbol) {
      ticker.current?.focus();
      return setInvalid("Enter a valid ticker.");
    }
    let rule: Rule;
    if (kind === "filing") {
      rule = { symbol, kind, form: form || null };
    } else {
      const raw = value.current?.value.trim().replace(",", ".").replace(/^−/, "-") ?? "";
      const amount = Number(raw);
      const min = { price: 1e-8, rsi: 0, change: -100, earnings: 1 }[kind];
      const max = { price: 1e12, rsi: 100, change: 1e12, earnings: 30 }[kind];
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw) || amount < min || amount > max ||
          (kind === "earnings" && !Number.isInteger(amount))) {
        value.current?.focus();
        return setInvalid(kind === "earnings" ? "Enter a whole number from 1 to 30."
          : `Enter a threshold from ${min === 1e-8 ? "0.00000001" : min} to ${max}.`);
      }
      rule = kind === "earnings" ? { symbol, kind, days: amount } : { symbol, kind, direction, threshold: amount };
    }
    setInvalid("");
    const origin = document.activeElement;
    if (await change({ action: "create", rule })) {
      if (ticker.current) ticker.current.value = "";
      if (value.current && kind !== "earnings") value.current.value = "";
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active === document.body || active === origin || !(active instanceof HTMLElement) || !active.isConnected) {
          ticker.current?.focus();
        }
      });
    }
  }

  return <form autoComplete="off" onSubmit={submit} onKeyDown={event => {
    if (event.key === "Escape" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      event.target.blur();
      setInvalid("");
    }
  }}>
    <fieldset className={styles.fields} disabled={disabled || full}>
      <label>Ticker
        <input ref={ticker} autoCapitalize="characters" spellCheck={false} maxLength={24} placeholder="AAPL" />
      </label>
      <label>Rule type
        <select value={kind} onChange={event => {
          setKind(event.target.value as Kind);
          setInvalid("");
        }}>
          {Object.entries(kinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      {kind === "filing" ? <label className={styles.wide}>Form
        <select value={form} onChange={event => setForm(event.target.value as Form | "")}>
          <option value="">All five</option>
          {["10-K", "10-Q", "8-K", "DEF 14A", "4"].map(code =>
            <option key={code} value={code}>{code === "4" ? "Form 4" : code}</option>)}
        </select>
      </label> : kind === "earnings" ? <label className={styles.wide}>Days
        <input key={kind} ref={value} inputMode="numeric" defaultValue="7" />
      </label> : <>
        <label>Direction
          <select value={direction} onChange={event => setDirection(event.target.value as Direction)}>
            <option value="atLeast">≥ At least</option>
            <option value="atMost">≤ At most</option>
          </select>
        </label>
        <label>Threshold
          <input key={kind} ref={value} inputMode={kind === "change" ? "text" : "decimal"}
            placeholder={kind === "price" ? "150.00" : kind === "change" ? "−2.5" : "50"} />
        </label>
      </>}
      <button className="action" type="submit">Add alert</button>
    </fieldset>
    <p className={styles.hint}>{full ? "Rule limit reached. Delete a rule to add another." : hints[kind]}</p>
    {invalid && <p role="alert" className={styles.error}>{invalid}</p>}
  </form>;
}

function Rules({ data, stale }: { data: Schema["AlertSnapshot"]; stale: boolean }) {
  const { change, busy, error, notifications } = useAlerts();
  const [deleting, setDeleting] = useState<number>();
  const disabled = busy || stale;
  const list = useRef<HTMLUListElement>(null);

  function focus(id: number, target: string, origin: Element | null = document.activeElement) {
    requestAnimationFrame(() => {
      if (!list.current) return;
      const active = document.activeElement;
      if (active !== document.body && active !== origin && active instanceof HTMLElement && active.isConnected) return;
      const button = list.current?.querySelector<HTMLButtonElement>(`[data-rule="${id}"] button[data-action="${target}"]`);
      (button ?? document.querySelector<HTMLInputElement>('[data-view="ALERT"] input'))?.focus();
    });
  }

  async function edit(id: number, action: Schema["ManageAlert"]["action"]) {
    const origin = document.activeElement;
    const ok = await change({ id, action });
    if (ok) setDeleting(undefined);
    focus(id, action === "delete" ? "delete" : "toggle", origin);
  }

  return <>
    <div className={styles.intro}>
      <span>{data.rules.length} of {data.limit} rules · Every {data.intervalMinutes} min while the API runs</span>
      <a href="#alert-history">View history ↓</a>
    </div>
    <AddRule full={data.rules.length >= data.limit} disabled={disabled} />
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {!data.rules.length && <p className="message">No rules yet.</p>}
    <ul className={styles.rules} ref={list}>
      {data.rules.map(({ id, rule, state, reading, issue, checkedAt }) => {
        const paused = state === "paused";
        const title = condition(rule);
        const cancel = () => {
          const origin = document.activeElement;
          setDeleting(undefined);
          focus(id, "delete", origin);
        };
        return <li key={id} data-rule={id} data-state={state}>
          <div className={styles.summary}>
            <div className={styles.title}>
              <code>{rule.symbol}</code><strong>{title}</strong>
              <span className={styles.status}>{statuses[state]}</span>
            </div>
            {issue && <div className={styles.issue}>{issue}</div>}
            {reading && <Reading data={reading} last={!!issue || paused || state === "pending"} />}
            {checkedAt && <div className={styles.meta}>Checked <time dateTime={checkedAt}>{stamp(checkedAt)}</time></div>}
          </div>
          <div className={styles.actions} onKeyDown={event => {
            if (event.key === "Escape" && deleting === id) { event.preventDefault(); cancel(); }
          }}>
            {deleting === id && !stale ? <>
              <span>Delete this rule and its history?</span>
              <button type="button" className="action" disabled={busy} onClick={() => edit(id, "delete")}>Confirm delete</button>
              <button type="button" className="action" disabled={busy} autoFocus onClick={cancel}>Cancel</button>
            </> : <>
              <button className="action" data-action="toggle" disabled={disabled}
                aria-label={`${paused ? "Resume" : "Pause"} ${rule.symbol} ${title}`}
                onClick={() => edit(id, paused ? "resume" : "pause")}>{paused ? "Resume" : "Pause"}</button>
              <button className="action" data-action="delete" disabled={disabled}
                aria-label={`Delete ${rule.symbol} ${title}`} onClick={() => setDeleting(id)}>Delete</button>
            </>}
          </div>
        </li>;
      })}
    </ul>
    {!stale && <div className={styles.settings}>{notifications}</div>}
  </>;
}

export function Alerts() {
  const { state } = useAlerts();
  if (!state || !("data" in state)) {
    return <Panel title="Alert rules" state={state} actions={state?.status === "empty" &&
      <p className={styles.hint}>Keep this installation private. Everyone with web access can read and manage the same rules.</p>} />;
  }
  const delay = state.data.rules.some(row => row.reading?.delay === "End of day") ||
    state.data.history.some(hit => hit.reading.delay === "End of day") ? "Delayed / end of day" : "Delayed";
  return <div className={styles.layout}>
    <Panel title="Alert rules" state={state} delay={delay}>
      {data => <Rules data={data} stale={state.status === "stale"} />}
    </Panel>
    <div id="alert-history" tabIndex={-1}>
      <Panel title="Alert history" state={state} delay={delay}>
        {({ history, historyLimit }) => <>
          <p className={styles.intro}>Latest {historyLimit} events · Newest first</p>
          {!history.length && <p className="message">No alerts triggered yet.</p>}
          <ol className={styles.history}>
            {history.map(({ id, triggeredAt, rule, reading }) => <li key={id}>
              <div className={styles.meta}>Triggered <time dateTime={triggeredAt}>{stamp(triggeredAt)}</time></div>
              <div className={styles.title}><code>{rule.symbol}</code><strong>{condition(rule)}</strong></div>
              <Reading data={reading} />
            </li>)}
          </ol>
        </>}
      </Panel>
    </div>
  </div>;
}
