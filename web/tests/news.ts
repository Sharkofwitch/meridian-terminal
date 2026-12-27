import type { Page } from "@playwright/test";
import type { components } from "../lib/api";

type Schema = components["schemas"];
const asOf = "2026-03-09T14:00:00Z";
const model = "ProsusAI/finbert";
const titles = [
  "Quarterly revenue rises 12% as overseas orders accelerate",
  "The annual general meeting will be held on Monday",
  "Shares fell after the company issued a profit warning",
  "Company extends its distribution agreement",
  "First-quarter profit exceeds expectations",
];
const labels = ["positive", "neutral", "negative", "neutral", "positive"] as const;

export function news(symbol: string | null, status: Schema["HeadlineTone"]["status"] = "ready"):
  Schema["MarketResponse_NewsSnapshot_"] {
  const reason = {
    ready: null, empty: null, off: "Local headline scoring is off.",
    pending: "Scoring new headlines locally.",
    unavailable: "FinBERT is not installed locally. See setup in the README.",
  }[status];
  const ready = status === "ready";
  const feeds = ["Sample RSS A", "Sample RSS B"].map(source => ({ source, asOf, status: "ok" as const }));
  return {
    source: "Sample RSS A + Sample RSS B", asOf, stale: false, refreshing: false,
    expiresAt: status === "pending" ? "2026-03-09T14:00:03Z" : "2030-01-01T00:00:00Z",
    data: {
      symbol, topic: symbol ? null : "market",
      windowStart: "2026-03-02T14:00:00Z", windowEnd: asOf, feeds,
      headlines: status === "empty" ? [] : titles.map((title, i) => ({
        id: String(i), title, publisher: "Example Journal", source: feeds[i % 2].source,
        publishedAt: `2026-03-09T13:5${9 - i}:00Z`, url: `https://example.org/article/${i}`,
        sentiment: ready ? { label: labels[i], score: 0.917, model, scoredAt: asOf } : null,
      })),
      tone: {
        status, model: status === "off" ? null : model, reason,
        positive: ready ? 2 : 0, neutral: ready ? 2 : 0, negative: ready ? 1 : 0,
      },
    },
  };
}

// Visiting a dashboard or security page in another suite must never fetch RSS.
export function withoutNews(page: Page) {
  return page.route("**/api/news?*", route => {
    const symbol = new URL(route.request().url()).searchParams.get("symbol");
    return route.fulfill({ json: news(symbol, "empty") });
  });
}
