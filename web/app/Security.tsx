"use client";

import dynamic from "next/dynamic";
import Link from "./WorkspaceLink";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import type { PanelState } from "../lib/panel";
import { useMarket, value } from "../lib/useMarket";
import { commandHref, companyMatch, functions, tickerCommand } from "./commands";
import { Fundamentals } from "./Fundamentals";
import { News } from "./News";
import { Panel } from "./Panel";
import { WatchToggle } from "./Watchlist";

type Schema = components["schemas"];
const PriceChart = dynamic(() => import("./PriceChart"), {
  ssr: false,
  loading: () => <div role="progressbar" aria-label="Loading chart" className="plot skeleton"><i /><i /><i /></div>,
});
const ranges: Schema["Range"][] = ["1d", "1w", "1m", "6m", "1y", "5y", "max"];
const indicators = ["SMA 50", "SMA 200", "EMA 20", "RSI 14", "MACD"] as const;
export type Indicator = (typeof indicators)[number];

export function NearMatches({ query, missing }: { query: string; missing?: PanelState<Schema["Quote"]> }) {
  const router = useRouter();
  const search = useMarket("search", `?q=${encodeURIComponent(query)}`);
  const matches = value(search)?.results;
  const company = matches && companyMatch(query, matches);
  useEffect(() => {
    if (company) router.replace(commandHref(company));
  }, [company, router]);
  const prefix = query.trim().toUpperCase().slice(0, 3);
  const local = functions.filter((item) => item.code.startsWith(prefix));
  return (
    <div className="security">
      <div className="page-title">
        <h1>{!search || company ? "Looking up" :
          search.status === "error" && !missing ? "Search unavailable" : "Not found"} · {query}</h1>
        <Link href="/">Back to dashboard</Link>
      </div>
      {missing?.status === "empty" && <Panel title="Quote" state={missing} />}
      <Panel title="Near matches" state={search}>
        {({ results }) => results.length ? results.map((item) => (
          <Link className="function-row" key={item.symbol} href={commandHref(tickerCommand(item.symbol))}>
            <code>{item.symbol}</code>
            <span>{item.name}</span>
            <span>{item.exchange}</span>
          </Link>
        )) : <p className="message">No matching listings. Check the spelling or exchange suffix.</p>}
      </Panel>
      <nav className="match-links" aria-label="Commands">
        {local.map((item) => <Link className="action" key={item.code} href={commandHref(item.code)}>{item.label}</Link>)}
        <Link className="action" href={commandHref("HELP")}>Command directory</Link>
      </nav>
    </div>
  );
}

function QuoteLine({ quote }: { quote: Schema["Quote"] }) {
  const { price, currency, change, changePct, exchange, delay } = quote;
  const digits = precision(price);
  return (
    <div className="quote-line">
      <strong>{number(price, false, digits)} <small>{currency}</small></strong>
      {change !== null && changePct !== null ? (
        <span className={change > 0 ? "up" : change < 0 ? "down" : ""}>
          {number(change, true, digits)} ({number(changePct, true)}%) <small>vs previous close</small>
        </span>
      ) : <span>Previous close unavailable</span>}
      <span className="delay">{delay}</span>
      {exchange && <span className="exchange">{exchange}</span>}
    </div>
  );
}

export function Security({ symbol }: { symbol: string }) {
  const [range, setRange] = useState<Schema["Range"]>("6m");
  const [selected, setSelected] = useState<Indicator[]>([]);
  const path = `/${encodeURIComponent(symbol)}`;
  const quote = useMarket("quote", path);
  const history = useMarket("bars", `${path}?range=${range}`);
  const fundamentals = useMarket("fundamentals", path);
  const listing = value(quote) ?? value(history);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
          event.target instanceof HTMLInputElement || document.querySelector("dialog[open]")) return;
      const period = ranges[Number(event.key) - 1];
      if (period) {
        document.querySelector<HTMLButtonElement>(`.ranges [aria-keyshortcuts="${event.key}"]`)?.focus();
        setRange(period);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (quote?.status === "empty" && history?.status === "empty" && fundamentals && !value(fundamentals)) {
    return <NearMatches query={symbol} missing={quote} />;
  }

  return (
    <div className="security">
      <div className="page-title">
        <h1><code>{symbol}</code> {listing?.name ?? value(fundamentals)?.name}</h1>
        <span className="security-actions">
          <WatchToggle symbol={symbol} />
          <Link href={commandHref(`FILE ${symbol}`)} aria-label={`Filings for ${symbol}`}>Filings</Link>
          <Link href="/">Back to dashboard</Link>
        </span>
      </div>
      <Panel title="Quote" state={quote} summary>
        {(reading) => <QuoteLine quote={reading} />}
      </Panel>
      <Panel title="Price history" state={history} delay={value(history)?.delay}
        toolbar={
          <div className="chart-toolbar">
            <div className="ranges" role="group" aria-label="Timeframe">
              {ranges.map((item, index) => (
                <button key={item} aria-pressed={range === item} aria-keyshortcuts={String(index + 1)}
                  onClick={() => setRange(item)}>
                  {item.toUpperCase()}
                </button>
              ))}
            </div>
            <div className="indicators" role="group" aria-label="Indicators">
              {indicators.map((item) => (
                <button key={item} aria-pressed={selected.includes(item)}
                  onClick={() => setSelected((items) => items.includes(item)
                    ? items.filter((active) => active !== item) : [...items, item])}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        }
      >
        {(series) => <PriceChart key={range} series={series} selected={selected} />}
      </Panel>
      <Fundamentals state={fundamentals} />
      <News compact symbol={symbol} />
    </div>
  );
}
