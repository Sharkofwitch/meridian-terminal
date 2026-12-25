"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { number, precision } from "../lib/format";
import { useMarket, value } from "../lib/useMarket";
import { useWatchlist } from "../lib/useWatchlist";
import {
  parseWatchlistFile,
  serializeWatchlist,
  type WatchlistEntry,
} from "../lib/watchlist";
import { commandHref } from "./commands";
import { Panel, stamp } from "./Panel";

function Sparkline({ closes, label }: { closes: number[]; label: string }) {
  if (closes.length < 2) return <span className="sparkline-empty" aria-label={label}>—</span>;
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const points = closes
    .map((close, i) => `${(i / (closes.length - 1)) * 96},${26 - ((close - min) / span) * 24}`)
    .join(" ");
  const direction = closes.at(-1)! > closes[0] ? "up" : closes.at(-1)! < closes[0] ? "down" : "";
  return (
    <svg className={`sparkline ${direction}`} viewBox="0 0 96 28" preserveAspectRatio="none"
      role="img" aria-label={label}>
      <polyline points={points} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type RowProps = {
  entry: WatchlistEntry;
  first: boolean;
  last: boolean;
  onMove: (symbol: string, delta: -1 | 1) => void;
  onRemove: (symbol: string) => void;
};

function WatchlistRow({ entry, first, last, onMove, onRemove }: RowProps) {
  const { symbol } = entry;
  const path = `/${encodeURIComponent(symbol)}`;
  const quote = useMarket("quote", path);
  const history = useMarket("bars", `${path}?range=1m`);
  const reading = value(quote);
  const series = value(history);
  const closes = series?.bars.map((bar) => bar.c) ?? [];
  const stale = quote?.status === "stale" || history?.status === "stale";
  const status = stale ? "stale" : quote?.status ?? "loading";
  const retry = () => {
    if (quote && "retry" in quote) quote.retry?.();
    if (history && "retry" in history) history.retry?.();
  };
  const staleState = quote?.status === "stale" ? quote : history?.status === "stale" ? history : null;

  // Moving to an edge disables the pressed button, which would drop
  // keyboard focus to the body; hand focus to the opposite direction.
  function moveAndKeepFocus(event: React.MouseEvent<HTMLButtonElement>, delta: -1 | 1) {
    const row = event.currentTarget.closest(".watch-row");
    onMove(symbol, delta);
    requestAnimationFrame(() => {
      const pressed = row?.querySelector<HTMLButtonElement>(
        `[aria-label="Move ${symbol} ${delta < 0 ? "up" : "down"}"]`,
      );
      const opposite = row?.querySelector<HTMLButtonElement>(
        `[aria-label="Move ${symbol} ${delta < 0 ? "down" : "up"}"]`,
      );
      (pressed && !pressed.disabled ? pressed : opposite)?.focus();
    });
  }

  return (
    <li className="watch-row" data-status={status}>
      <div className="watch-symbol">
        <Link href={commandHref(symbol)}><code>{symbol}</code></Link>
        <span>{reading?.name ?? series?.name ?? " "}</span>
      </div>
      <div className="watch-spark">
        {series ? (
          <Sparkline
            closes={closes}
            label={`${symbol} one-month closes, ${closes.length} bars, first ${closes[0]}, latest ${closes.at(-1)}`}
          />
        ) : history ? (
          <span className="sparkline-empty">History unavailable</span>
        ) : (
          <span className="sparkline-empty">Loading…</span>
        )}
      </div>
      <div className="watch-price">
        {reading ? (
          <>
            <strong>
              {number(reading.price, false, precision(reading.price))}{" "}
              <small>{reading.currency}</small>
            </strong>
            {reading.change !== null && reading.changePct !== null ? (
              <span className={reading.change > 0 ? "up" : reading.change < 0 ? "down" : ""}>
                {number(reading.change, true, precision(reading.price))} (
                {number(reading.changePct, true)}%)
              </span>
            ) : (
              <span>Previous close unavailable</span>
            )}
          </>
        ) : quote ? (
          <span role="alert">{quote.status !== "ok" ? quote.reason : ""}</span>
        ) : (
          <span>Loading…</span>
        )}
      </div>
      <div className="watch-controls">
        <button aria-label={`Move ${symbol} up`} disabled={first} onClick={(event) => moveAndKeepFocus(event, -1)}>↑</button>
        <button aria-label={`Move ${symbol} down`} disabled={last} onClick={(event) => moveAndKeepFocus(event, 1)}>↓</button>
        <button aria-label={`Remove ${symbol} from watchlist`} onClick={() => onRemove(symbol)}>×</button>
      </div>
      <p className="watch-meta">
        {reading && (
          <>
            {reading.delay} · {reading.source} · <time dateTime={reading.asOf}>{stamp(reading.asOf)}</time>
          </>
        )}
        {series && reading && series.source === reading.source && series.asOf === reading.asOf ? (
          <> · Sparkline 1M closes, same reading</>
        ) : series ? (
          <>
            {reading && " · "}Sparkline 1M closes · {series.source} ·{" "}
            <time dateTime={series.asOf}>{stamp(series.asOf)}</time>
          </>
        ) : null}
        {staleState && (
          <span role="status">
            {" "}· Stale since <time dateTime={staleState.staleSince}>{stamp(staleState.staleSince)}</time>.{" "}
            {staleState.reason}
            <button className="retry-link" onClick={retry}>Retry</button>
          </span>
        )}
        {history && !series && (history.status === "error" || history.status === "empty") && (
          <span role="alert">{" "}· History unavailable: {history.reason}</span>
        )}
        {!staleState && (quote?.status === "error" || history?.status === "error") && (
          <button className="retry-link" onClick={retry}>Retry</button>
        )}
      </p>
    </li>
  );
}

export function WatchToggle({ symbol }: { symbol: string }) {
  const { entries, add, remove } = useWatchlist();
  const watched = entries?.some((entry) => entry.symbol === symbol) ?? false;
  return (
    <button
      className="action"
      aria-pressed={watched}
      disabled={entries === null}
      onClick={() => (watched ? remove(symbol) : add(symbol))}
    >
      {entries === null ? "Watchlist…" : watched ? "On watchlist — remove" : "Add to watchlist"}
    </button>
  );
}

export function Watchlist({ manage = true }: { manage?: boolean }) {
  const { entries, add, remove, move, replace } = useWatchlist();
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [confirmClear, setConfirmClear] = useState(false);
  const addInput = useRef<HTMLInputElement>(null);
  const [mountedAt] = useState(() => new Date().toISOString());
  const asOf = entries?.reduce((latest, entry) => (entry.addedAt > latest ? entry.addedAt : latest), mountedAt) ?? mountedAt;

  function report(message: string) {
    setError(undefined);
    setNotice(message);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const reason = add(input);
    if (reason) {
      setNotice(undefined);
      setError(reason);
    } else {
      report(`${input.trim().toUpperCase()} added to the watchlist.`);
      setInput("");
    }
    addInput.current?.focus();
  }

  function exportFile() {
    if (!entries) return;
    const blob = new Blob([serializeWatchlist(entries, new Date().toISOString())], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "meridian-watchlist.json";
    link.click();
    URL.revokeObjectURL(url);
    report(`Exported ${entries.length} ${entries.length === 1 ? "symbol" : "symbols"} as JSON.`);
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    const result = parseWatchlistFile(await file.text());
    if (!result.ok) {
      setNotice(undefined);
      setError(`Import failed, watchlist unchanged. ${result.reason}`);
      return;
    }
    replace(result.entries);
    setConfirmClear(false);
    report(
      `Imported ${result.entries.length} ${result.entries.length === 1 ? "symbol" : "symbols"}; the previous list was replaced.`,
    );
  }

  const toolbar = (
    <div className="watch-toolbar">
      <form className="watch-add" onSubmit={submit}>
        <label htmlFor={manage ? "watch-add" : "watch-add-dash"}>Add ticker</label>
        <input
          id={manage ? "watch-add" : "watch-add-dash"}
          ref={addInput}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.blur(); }}
          placeholder="Ticker, e.g. AAPL"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={24}
          disabled={entries === null}
        />
        <button className="action" type="submit" disabled={entries === null}>Add</button>
      </form>
      {manage ? (
        <div className="watch-actions">
          <button className="action" onClick={exportFile} disabled={!entries?.length}>
            Export JSON
          </button>
          <label className="action file-action">
            Import JSON
            <input
              type="file"
              accept="application/json,.json"
              aria-label="Import watchlist JSON"
              disabled={entries === null}
              onChange={(event) => {
                void importFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </label>
          {confirmClear ? (
            <>
              <button
                className="action"
                onClick={() => {
                  replace([]);
                  setConfirmClear(false);
                  report("Watchlist cleared.");
                  addInput.current?.focus();
                }}
              >
                Confirm clear
              </button>
              <button
                className="action"
                onClick={() => {
                  setConfirmClear(false);
                  addInput.current?.focus();
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button className="action" onClick={() => setConfirmClear(true)} disabled={!entries?.length}>
              Clear
            </button>
          )}
        </div>
      ) : (
        <Link className="action" href={commandHref("WATCH")}>Export / import</Link>
      )}
      {error && <p className="watch-notice" role="alert">{error}</p>}
      {notice && <p className="watch-notice" role="status">{notice}</p>}
    </div>
  );

  return (
    <Panel
      title="Watchlist"
      toolbar={toolbar}
      state={
        entries === null
          ? undefined
          : { status: "ok", data: entries, source: "This browser · local storage", asOf }
      }
    >
      {(list) =>
        list.length ? (
          <>
            <ol className="watch-list">
              {list.map((entry, index) => (
                <WatchlistRow
                  key={entry.symbol}
                  entry={entry}
                  first={index === 0}
                  last={index === list.length - 1}
                  onMove={(symbol, delta) => {
                    move(symbol, delta);
                    report(`${symbol} moved ${delta < 0 ? "up" : "down"}.`);
                  }}
                  onRemove={(symbol) => {
                    remove(symbol);
                    report(`${symbol} removed from the watchlist.`);
                    addInput.current?.focus();
                  }}
                />
              ))}
            </ol>
            <p className="watch-note">
              Quotes refresh while this panel is visible. Prices are delayed as labelled
              per row; the list itself never leaves this browser.
            </p>
          </>
        ) : (
          <p className="message">
            No symbols are saved yet. Add a ticker above; it stays in this browser
            across reloads, and Export JSON makes a portable copy.
          </p>
        )
      }
    </Panel>
  );
}
