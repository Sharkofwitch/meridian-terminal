"use client";

import Link from "./WorkspaceLink";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { number, precision } from "../lib/format";
import { priceDelay } from "../lib/panel";
import { useWatchlist } from "../lib/useWatchlist";
import { useWatchlistData, type RowData } from "../lib/useWatchlistData";
import {
  readWatchlistFile,
  serializeWatchlist,
  type WatchlistEntry,
} from "../lib/watchlist";
import { commandHref, tickerCommand } from "./commands";
import { download, ExportCSV } from "./ExportCSV";
import { Panel, stamp } from "./Panel";

function Sparkline({ closes, label }: { closes: number[]; label: string }) {
  if (closes.length < 2) return <span className="sparkline-empty">Only one close</span>;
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
};

function WatchlistRow({ entry, data, knownName, first, last, onMove, onRemove }: RowProps) {
  const { symbol } = entry;
  const quote = data?.quote;
  const history = data?.history;
  const reading = quote && "data" in quote ? quote.data : undefined;
  const series = history && "data" in history ? history.data : undefined;
  const closes = series?.bars.map((bar) => bar.c) ?? [];
  const historyLabel = closes.length > 1 ? "Sparkline 1M closes" : "1M history";
  const stale = quote?.status === "stale" || history?.status === "stale";
  const status = stale ? "stale" : quote?.status ?? "loading";
  const readings = quote?.status === "stale" && history?.status === "stale" &&
    quote.staleSince === history.staleSince && quote.reason === history.reason
    ? { "Quote and history": quote } : { Quote: quote, History: history };
  // One dead service fails quote and history with the same words; say
  // it once, in the price slot, and keep the name we already know.
  const quoteReason = quote && !reading && quote.status !== "ok" ? quote.reason : undefined;
  const historyReason =
    history && !series && (history.status === "error" || history.status === "empty")
      ? history.reason
      : undefined;
  const sameFailure = quoteReason !== undefined && quoteReason === historyReason && quote?.source === history?.source;
  const retries = [quote, history].flatMap(state =>
    state && "retry" in state && state.retry ? [state.retry] : []);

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
        <Link href={commandHref(tickerCommand(symbol))}><code>{symbol}</code></Link>
        <span>{reading?.name ?? series?.name ?? knownName ?? "\u00a0"}</span>
      </div>
      <div className="watch-spark" data-status={history?.status}>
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
      <div className="watch-price" data-status={quote?.status}>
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
        <Link className="filings-link" href={commandHref(`FILE ${symbol}`)} aria-label={`Filings for ${symbol}`}>Filings</Link>{" "}
        {quote && (
          <>
            {reading && `${reading.delay} · `}{quote.source} · <time dateTime={quote.asOf}>{stamp(quote.asOf)}</time>
          </>
        )}
        {series && reading && series.source === reading.source && series.asOf === reading.asOf && series.delay === reading.delay ? (
          <> · {historyLabel}, same source and time</>
        ) : series ? (
          <>
            {quote && " · "}{historyLabel} · {series.delay} · {series.source} ·{" "}
            <time dateTime={series.asOf}>{stamp(series.asOf)}</time>
          </>
        ) : null}
        {Object.entries(readings).map(([label, state]) => state?.status === "stale" && (
          <span key={label}>
            {" "}· {label} · Stale since{" "}
            <time dateTime={state.staleSince}>{stamp(state.staleSince)}</time>. {state.reason}
          </span>
        ))}
        {history && historyReason && !sameFailure && (
          <span>{quote && " · "}History unavailable: {historyReason} {history.source} ·{" "}
            <time dateTime={history.asOf}>{stamp(history.asOf)}</time>
          </span>
        )}
        {retries.length > 0 && (
          <button className="retry-link" onClick={() => retries.forEach(retry => retry())}>Retry</button>
        )}
      </p>
    </li>
  );
}

export function WatchToggle({ symbol }: { symbol: string }) {
  const { state, entries, add, remove } = useWatchlist();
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
        {state?.status === "error" ? "Watchlist unavailable" :
          entries === null ? "Watchlist…" : watched ? "On watchlist — remove" : "Add to watchlist"}
      </button>
      {state?.status === "error" ? (
        <span className="watch-notice" role="alert">{state.reason}
          <button className="retry-link" onClick={state.retry}>Retry</button>
        </span>
      ) : reason && <span className="watch-notice" role="alert">{reason}</span>}
    </>
  );
}

const NAMES_KEY = "meridian.watchlist.names.v1";

export function Watchlist({ manage = true }: { manage?: boolean }) {
  const { state, entries, add, remove, move, replace } = useWatchlist();
  const rows = useWatchlistData(entries?.map((entry) => entry.symbol) ?? []);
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
  const [confirmClear, setConfirmClear] = useState<WatchlistEntry[]>();
  const addInput = useRef<HTMLInputElement>(null);
  const pendingImport = useRef<File | undefined>(undefined);

  function cancelClear() {
    setConfirmClear(undefined);
    addInput.current?.focus();
  }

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
    download(text, "application/json", "meridian-watchlist.json");
    report(`Exported ${entries.length} ${entries.length === 1 ? "symbol" : "symbols"} as JSON.`);
  }

  async function importFile(field: HTMLInputElement) {
    const file = field.files?.[0];
    field.value = "";
    if (!file) return;
    pendingImport.current = file;
    const result = await readWatchlistFile(file);
    if (!field.isConnected || pendingImport.current !== file) return;
    pendingImport.current = undefined;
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
        <div className="watch-actions" onKeyDown={event => {
          if (confirmClear === entries && event.key === "Escape") {
            event.preventDefault();
            cancelClear();
          }
        }}>
          <ExportCSV view="watchlist" symbols={entries?.map(entry => entry.symbol) ?? []} />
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
              onChange={event => void importFile(event.currentTarget)}
            />
          </label>
          {confirmClear === entries ? (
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
                    report("Watchlist cleared.");
                    addInput.current?.focus();
                  }
                }}
              >
                Confirm clear
              </button>
              <button className="action" autoFocus onClick={cancelClear}>
                Cancel
              </button>
            </>
          ) : (
            <button className="action" onClick={() => setConfirmClear(entries ?? undefined)} disabled={!entries?.length}>
              Clear
            </button>
          )}
        </div>
      ) : (
        <Link className="action" href={commandHref("WATCH")}>Export / import</Link>
      )}
      {entries && error && <p className="watch-notice" role="alert">{error}</p>}
      {entries && notice && <p className="watch-notice" role="status">{notice}</p>}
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

  const delay = priceDelay(Object.values(rows).flatMap(row => [row.quote, row.history]));
  return (
    <Panel title="Watchlist" toolbar={toolbar} state={state} delay={delay}>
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
              stale or failed. Symbols are sent for price lookups.
              The saved list stays in this browser.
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
