"use client";

import Link from "./WorkspaceLink";
import type { components } from "../lib/api";
import { useMarket, value } from "../lib/useMarket";
import { commandHref } from "./commands";
import styles from "./News.module.css";
import { Panel, stamp } from "./Panel";

type Schema = components["schemas"];
const labels = { positive: "Positive", neutral: "Neutral", negative: "Negative" };
const classes = ["positive", "neutral", "negative"] as const;
const delay = "Delayed · 15 min cache";

function ToneSummary({ data, compact }: { data: Schema["NewsSnapshot"]; compact: boolean }) {
  const { tone, headlines, windowStart, windowEnd } = data;
  const scored = tone.positive + tone.neutral + tone.negative;
  return (
    <div className={styles.tone}>
      <div className={styles.line}>
        <strong>Headline tone</strong>
        {scored > 0 && <span>Model output · {tone.model}</span>}
        {scored > 0 && <span>Scores show label probability.</span>}
      </div>
      {tone.reason && <p role="status">{tone.reason}</p>}
      {!compact && scored > 0 && <>
        <div className={styles.line}>
          <strong>{scored} of {headlines.length} headlines scored</strong>
          <span>7-day window · {stamp(windowStart)} – {stamp(windowEnd)}</span>
        </div>
        <div className={styles.gauge} aria-hidden="true">
          {classes.map(label => <span key={label} data-label={label} style={{ flex: tone[label] }} />)}
        </div>
        <div className={styles.distribution}>
          {classes.map(label => <span key={label} data-label={label}>{labels[label]} <b>{tone[label]}</b></span>)}
        </div>
      </>}
    </div>
  );
}

function HeadlineItem({ item }: { item: Schema["Headline"] }) {
  const score = item.sentiment;
  return (
    <article className={styles.item}>
      <a className={styles.title} href={item.url} target="_blank" rel="noopener noreferrer" title="Open article in a new tab">
        {item.title}
      </a>
      {score && <span className={styles.score} data-label={score.label}>
        {labels[score.label]} · {Math.round(score.score * 100)}%
      </span>}
      <div className={styles.line}>
        <span>{item.publisher} · {item.source}</span>
        <time dateTime={item.publishedAt}>{stamp(item.publishedAt)}</time>
        {score && <span>Scored <time dateTime={score.scoredAt}>{stamp(score.scoredAt)}</time></span>}
      </div>
    </article>
  );
}

export function News({ symbol, compact = false }: { symbol?: string; compact?: boolean }) {
  const state = useMarket("news", symbol ? `?symbol=${encodeURIComponent(symbol)}` : "?topic=market");
  const data = value(state);
  const title = symbol ? `${symbol} headlines` : "Market headlines";
  const actions = compact && (
    <Link className="action" href={commandHref(symbol ? `NEWS ${symbol}` : "NEWS")}>
      All {symbol && `${symbol} `}headlines
    </Link>
  );
  const issues = data?.feeds.filter(feed => feed.status !== "ok") ?? [];
  if (state?.status === "ok" && !state.data.headlines.length && !issues.length) {
    return <Panel title={title} actions={actions} delay={delay} state={{
      source: state.source, asOf: state.asOf, status: "empty",
      reason: `No headlines ${symbol ? `for ${symbol} ` : ""}in the last seven days.`,
    }} />;
  }
  return (
    <Panel title={title} state={state} actions={actions} delay={data ? delay : undefined}>
      {(snapshot) => <>
        {issues.map(feed => (
          <p className={styles.issue} key={feed.source} role="status">
            {feed.source} · {feed.status === "stale" ? "Last good check" : "Check failed"}{" "}
            <time dateTime={feed.asOf}>{stamp(feed.asOf)}</time>.{" "}
            {state?.status === "ok" && <>{feed.reason}
              {state.retry && <button className="retry-link" onClick={state.retry}>Retry</button>}
            </>}
          </p>
        ))}
        {snapshot.headlines.length ? <>
          <ToneSummary data={snapshot} compact={compact} />
          {snapshot.headlines.slice(0, compact ? 4 : undefined).map(item =>
            <HeadlineItem key={item.id} item={item} />)}
        </> : <p className="message">No headlines in the available feeds. Coverage is incomplete.</p>}
      </>}
    </Panel>
  );
}
