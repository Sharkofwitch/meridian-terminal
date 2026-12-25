"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { number, precision } from "../lib/format";
import { useWatchlist } from "../lib/useWatchlist";
import { useWatchlistData, type RowData } from "../lib/useWatchlistData";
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
  data: RowData | undefined;
  knownName: string | undefined;
  first: boolean;
  last: boolean;
  onMove: (symbol: string, delta: -1 | 1) => void;
  onRemove: (symbol: string) => void;
  onRetry: (symbol: string) => void;
};

function WatchlistRow({ entry, data, knownName, first, last, onMove, onRemove, onRetry }: RowProps) {
  const { symbol } = entry;
  const quote = data?.quote;
  const history = data?.history;
  const reading = quote && "data" in quote ? quote.data : undefined;
  const series = history && "data" in history ? history.data : undefined;
  const closes = series?.bars.map((bar) => bar.c) ?? [];
  const stale = quote?.status === "stale" || history?.status === "stale";
  const status = stale ? "stale" : quote?.status ?? "loading";
  const staleState = quote?.status === "stale" ? quote : history?.status === "stale" ? history : null;
  // One dead service fails quote and history with the same words; say
  // it once, in the price slot, and keep the name we already know.
  const quoteReason = quote && !reading && quote.status !== "ok" ? quote.reason : undefined;
  const historyReason =
    history && !series && (history.status === "error" || history.status === "empty")
      ? history.reason
      : undefined;
  const sameFailure = quoteReason !== undefined && quoteReason === historyReason;
  const canRetry = [quote, history].some(
    (state) => state && (state.status === "error" || (state.status === "stale" && state.retry)),
  );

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
        <span>{reading?.name ?? series?.name ?? knownName ?? "\u00a0"}</span>
      </div>
      <div className="watch-spark">
        {series ? (
          <Sparkline
            closes={closes}
            label={`${symbol} one-month closes, ${closes.length} bars, first ${closes[0]}, latest ${closes.at(-1)}`}
          />
        ) : history ? (
          <span className="sparkline-empty">{sameFailure ? "—" : "History unavailable"}</span>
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
          <span>{quote.status !== "ok" ? quote.reason : ""}</span>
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
          <span>
            {" "}· Stale since <time dateTime={staleState.staleSince}>{stamp(staleState.staleSince)}</time>.{" "}
            {staleState.reason}
          </span>
        )}
        {historyReason && !sameFailure && (
          <span>{" "}· History unavailable: {historyReason}</span>
        )}
        {canRetry && (
          <button className="retry-link" onClick={() => onRetry(symbol)}>Retry</button>
        )}
      </p>
    </li>
  );
}

export function WatchToggle({ symbol }: { symbol: string }) {
  const { entries, add, remove } = useWatchlist();
  const [reason, setReason] = useState<string>();
  const watched = entries?.some((entry) => entry.symbol === symbol) ?? false;
  return (
    <>
      <button
        className="action"
        aria-pressed={watched}
        disabled={entries === null}
        onClick={() => setReason(watched ? remove(symbol) : add(symbol))}
      >
        {entries === null ? "Watchlist…" : watched ? "On watchlist — remove" : "Add to watchlist"}
      </button>
      {reason && <span className="watch-notice" role="alert">{reason}</span>}
    </>
  );
}

const NAMES_KEY = "meridian.watchlist.names.v1";

export function Watchlist({ manage = true }: { manage?: boolean }) {
  const { entries, add, remove, move, replace } = useWatchlist();
  const { rows, retrySymbol } = useWatchlistData(entries?.map((entry) => entry.symbol) ?? []);
  // Last known company names, so a cold offline start still names the
  // rows. A cache, not user data: losing it loses nothing but the name.
  const storedNamesJson = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(NAMES_KEY) ?? "{}";
      } catch {
        return "{}"; // blocked storage: the cache simply does not exist
      }
    },
    () => "{}",
  );
  const knownNames = useMemo(() => {
    let stored: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(storedNamesJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        stored = Object.fromEntries(
          Object.entries(parsed).filter(([, name]) => typeof name === "string"),
        ) as Record<string, string>;
      }
    } catch { /* names are a cache */ }
    // Prune to the current list: Clear empties the cache with the
    // list, and removed symbols do not accumulate names forever.
    const current = entries === null ? null : new Set(entries.map((e) => e.symbol));
    if (current) {
      stored = Object.fromEntries(Object.entries(stored).filter(([symbol]) => current.has(symbol)));
    }
    const learned = Object.fromEntries(
      Object.entries(rows).flatMap(([symbol, row]) => {
        const name =
          (row.quote && "data" in row.quote ? row.quote.data.name : undefined) ??
          (row.history && "data" in row.history ? row.history.data.name : undefined);
        return name ? [[symbol, name] as const] : [];
      }),
    );
    return { ...stored, ...learned };
  }, [storedNamesJson, rows, entries]);
  useEffect(() => {
    if (entries === null) return; // not read yet; do not prune blind
    try {
      if (JSON.stringify(knownNames) !== storedNamesJson) {
        localStorage.setItem(NAMES_KEY, JSON.stringify(knownNames));
      }
    } catch { /* cache */ }
  }, [knownNames, storedNamesJson, entries]);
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
    let text: string;
    try {
      text = serializeWatchlist(entries, new Date().toISOString());
    } catch (caught) {
      setNotice(undefined);
      setError(caught instanceof Error ? caught.message : "Export failed.");
      return;
    }
    const blob = new Blob([text], {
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
    const reason = replace(result.entries);
    if (reason) {
      setNotice(undefined);
      setError(`Import failed, watchlist unchanged. ${reason}`);
      return;
    }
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
                  const reason = replace([]);
                  if (reason) {
                    // Nothing was cleared; keep the confirmation open
                    // for a retry instead of resetting as if it had.
                    setNotice(undefined);
                    setError(reason);
                  } else {
                    setConfirmClear(false);
                    report("Watchlist cleared.");
                    addInput.current?.focus();
                  }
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

  // One announcement for the whole list, not one per row: fifty
  // identical alerts are noise, a count is information.
  // Announce once the whole list has settled, not per arriving chunk:
  // a count that mutates 10 -> 20 -> 50 re-announces assertively.
  const settled = (entries ?? []).every((entry) => rows[entry.symbol]?.quote);
  const failedRows = !settled ? 0 : (entries ?? []).filter((entry) => {
    const row = rows[entry.symbol];
    const quoteFailed = row?.quote?.status === "error" || row?.quote?.status === "empty";
    const historyFailed = row?.history?.status === "error" || row?.history?.status === "empty";
    return quoteFailed || historyFailed;
  }).length;
  const staleRows = !settled ? 0 : (entries ?? []).filter((entry) => {
    const row = rows[entry.symbol];
    return row?.quote?.status === "stale" || row?.history?.status === "stale";
  }).length;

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
            {failedRows > 0 && (
              <p className="watch-notice" role="alert">
                {failedRows} of {list.length} {list.length === 1 ? "row" : "rows"} could not load fully;
                the reason is shown in each row.
              </p>
            )}
            {staleRows > 0 && (
              <p className="watch-notice" role="status">
                {staleRows} of {list.length} {list.length === 1 ? "row is" : "rows are"} stale;
                last readings are kept and labelled per row.
              </p>
            )}
            <ol className="watch-list">
              {list.map((entry, index) => (
                <WatchlistRow
                  key={entry.symbol}
                  entry={entry}
                  data={rows[entry.symbol]}
                  knownName={knownNames[entry.symbol]}
                  first={index === 0}
                  last={index === list.length - 1}
                  onRetry={retrySymbol}
                  onMove={(symbol, delta) => {
                    const reason = move(symbol, delta);
                    if (reason) {
                      setNotice(undefined);
                      setError(reason);
                    } else {
                      report(`${symbol} moved ${delta < 0 ? "up" : "down"}.`);
                    }
                  }}
                  onRemove={(symbol) => {
                    const reason = remove(symbol);
                    if (reason) {
                      setNotice(undefined);
                      setError(reason);
                    } else {
                      report(`${symbol} removed from the watchlist.`);
                      addInput.current?.focus();
                    }
                  }}
                />
              ))}
            </ol>
            <p className="watch-note">
              Quotes refresh in batches while this panel is visible, once a
              minute; sparklines every 15 minutes, sooner when a reading is
              stale or failed. Prices are delayed as labelled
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
