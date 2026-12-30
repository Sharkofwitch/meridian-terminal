"use client";

import { useEffect, useRef, useState } from "react";
import type { components } from "../lib/api";
import { failureMessage } from "../lib/panel";
import { chunks } from "../lib/useWatchlistData";
import { stamp } from "./Panel";

type Props =
  | { view: "watchlist" | "screener"; symbols: string[] }
  | { view: "compare"; symbols: [string, string]; range: components["schemas"]["ComparisonRange"] }
  | { view: "portfolio" };

export function download(text: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportCSV(props: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function save() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const batches = props.view === "portfolio" ? [[]] : chunks(props.symbols);
      let header = "", columns = "", records = "";
      for (const batch of batches) {
        const url = new URL(`/api/export/${props.view}.csv`, location.origin);
        if (batch.length) url.searchParams.set("symbols", batch.join(","));
        if (props.view === "compare") url.searchParams.set("range", props.range);
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(21_000)]),
        });
        if (!response.ok) {
          const failure: components["schemas"]["Failure"] = await response.json();
          setError(`${failureMessage(failure.error)} · ${failure.source} · ${stamp(failure.asOf)}`);
          return;
        }
        const csv = await response.text();
        // Only the two metadata lines and fixed column names are single-line.
        // Keep quoted records byte-for-byte, including embedded line breaks.
        const start = /^# source: .+\r\n# asOf: .+\r\n([^\r\n]+)\r\n/.exec(csv);
        if (!response.headers.get("content-type")?.startsWith("text/csv") || !start ||
            (columns && columns !== start[1])) throw Error();
        columns = start[1];
        header = start[0];
        records += csv.slice(header.length);
      }
      if (!controller.signal.aborted) {
        download(header + records, "text/csv;charset=utf-8", `meridian-${props.view}.csv`);
      }
    } catch {
      if (!controller.signal.aborted) setError(`Cannot download the file. · Meridian web · ${stamp(new Date().toISOString())}`);
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  return <div className="csv-action">
    <button className="action" type="button" aria-keyshortcuts="e" title="Export CSV (e)"
      disabled={busy || ("symbols" in props && !props.symbols.length)} onClick={save}>
      {busy ? "Exporting…" : "Export CSV"}
    </button>
    {error && <span role="alert">Export failed. {error}</span>}
  </div>;
}
