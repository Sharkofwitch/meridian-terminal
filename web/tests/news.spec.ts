import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";
import { withoutMacroKey } from "./macro-config";
import { news } from "./news";

const feed = "**/api/news?*";
const region = (page: Page, name = "Market") =>
  page.getByRole("region", { name: `${name} headlines`, exact: true });

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test("dashboard preview, full distribution, ticker command and exact model inputs", async ({ page }, info) => {
  await withoutMacroKey(page);
  const queries: string[] = [];
  await page.route(feed, route => {
    const url = new URL(route.request().url());
    queries.push(url.search);
    return route.fulfill({ json: news(url.searchParams.get("symbol")) });
  });
  await page.goto("/");
  const market = region(page);
  await expect(market.getByRole("article")).toHaveCount(4);
  await expect(market).toContainText("Positive · 92%");
  await expect(market).not.toContainText("5 of 5");
  await market.getByRole("link", { name: "All headlines" }).press("Enter");
  await expect(market.getByRole("article")).toHaveCount(5);
  await expect(market).toContainText("Model output · ProsusAI/finbert");
  await expect(market).toContainText("5 of 5 headlines scored");
  await expect(market).toContainText(/7-day window.*2 Mar 2026.*9 Mar 2026/);
  for (const count of ["Positive 2", "Neutral 2", "Negative 1"]) {
    await expect(market.getByText(count, { exact: true })).toBeVisible();
  }
  await page.keyboard.press("/");
  const command = page.getByRole("combobox");
  await command.fill("news   nvda");
  await command.press("Enter");
  const ticker = region(page, "NVDA");
  await expect(ticker.getByRole("article")).toHaveCount(5);
  expect(queries).toEqual(["?topic=market", "?topic=market", "?symbol=NVDA"]);
  await expect(ticker.locator("header")).toContainText("Delayed · 15 min cache · Sample RSS A + Sample RSS B");
  await expect(ticker.getByRole("link")).toHaveText(news("NVDA").data.headlines.map(item => item.title));
  const first = ticker.getByRole("article").first();
  await expect(first).toContainText("Example Journal · Sample RSS A");
  await expect(first).toContainText("13:59 UTC");
  await expect(first).toContainText(/Scored .*14:00 UTC/);
  const link = first.getByRole("link");
  await expect(link).toHaveAttribute("href", "https://example.org/article/0");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await capture(page, info, "ticker-news");
  await page.getByRole("button", { name: /theme/i }).click();
  await page.setViewportSize({ width: info.project.use.isMobile ? 320 : 850, height: 800 });
  await capture(page, info, "ticker-news-dark");
});

test("a security links to its full feed independently of other providers", async ({ page }, info) => {
  await page.route(/\/api\/(quote|bars|fundamentals)\//, route => route.abort());
  const queries: string[] = [];
  await page.route(feed, route => {
    const url = new URL(route.request().url());
    queries.push(url.search);
    return route.fulfill({ json: news(url.searchParams.get("symbol")) });
  });
  await page.goto("/?cmd=%5EGSPC");
  const panel = region(page, "^GSPC");
  await expect(panel.getByRole("article")).toHaveCount(4);
  await panel.getByRole("link", { name: "All ^GSPC headlines" }).click();
  await expect(panel.getByRole("article")).toHaveCount(5);
  expect(queries).toEqual(["?symbol=%5EGSPC", "?symbol=%5EGSPC"]);
  if (info.project.use.isMobile) {
    const symbol = `^${"W".repeat(19)}=X`;
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto(`/?cmd=${encodeURIComponent(symbol)}`);
    const long = region(page, symbol);
    await expect(long.getByRole("article")).toHaveCount(4);
    expect(await long.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await long.getByRole("link", { name: `All ${symbol} headlines` }).click();
    await expect(long.getByRole("article")).toHaveCount(5);
    expect(await long.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("cold and disabled models keep titles and attribution without a zero gauge", async ({ page }, info) => {
  for (const status of ["unavailable", "off"] as const) {
    const json = news("NVDA", status);
    await page.route(feed, route => route.fulfill({ json }));
    await page.goto("/?cmd=NEWS%20NVDA");
    const panel = region(page, "NVDA");
    await expect(panel).toContainText(json.data.tone.reason!);
    await expect(panel.getByRole("article")).toHaveCount(5);
    await expect(panel).toContainText("Example Journal");
    await expect(panel).not.toContainText(/Model output|headlines scored|Positive|Negative|Neutral/);
    if (status === "off") await expect(panel).not.toContainText("FinBERT");
    await capture(page, info, `news-${status}`);
  }
});

test("saved labels still identify the model while new titles are unscored", async ({ page }) => {
  const json = news("NVDA");
  json.data.tone = {
    ...json.data.tone, status: "unavailable", positive: 1, neutral: 0, negative: 0,
    reason: "Local scoring is unavailable. Saved scores are retained.",
  };
  for (const item of json.data.headlines.slice(1)) item.sentiment = null;
  await page.route(feed, route => route.fulfill({ json }));
  await page.goto("/?cmd=NEWS%20NVDA");
  const panel = region(page, "NVDA");
  await expect(panel.getByRole("article")).toHaveCount(5);
  await expect(panel).toContainText("Model output · ProsusAI/finbert");
  await expect(panel).toContainText("1 of 5 headlines scored");
  await expect(panel).toContainText("Saved scores are retained.");
  await expect(panel.getByText("Positive · 92%")).toHaveCount(1);
});

test("empty, incomplete and failed coverage are distinct; retry recovers", async ({ page }) => {
  let state = "empty";
  await page.route(feed, route => {
    if (state === "failed") return route.fulfill({
      status: 429, json: {
        source: "Sample RSS A + Sample RSS B", asOf: "2026-03-09T14:00:00Z",
        error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 30 },
      },
    });
    const json = news("NORESULT", state === "ready" ? "ready" : "empty");
    if (state === "partial") {
      json.source = "Sample RSS A";
      json.data.feeds[1].status = "error";
      json.data.feeds[1].reason = "Invalid feed.";
    }
    return route.fulfill({ json });
  });
  await page.goto("/?cmd=NEWS%20NORESULT");
  const panel = region(page, "NORESULT");
  await expect(panel).toHaveAttribute("data-status", "empty");
  await expect(panel).toContainText("No headlines for NORESULT in the last seven days.");
  state = "partial";
  await page.reload();
  await expect(panel).toContainText("Coverage is incomplete.");
  await expect(panel).toContainText("Sample RSS B · Check failed");
  await expect(panel).toContainText("Invalid feed.");
  const retry = panel.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  state = "failed";
  await page.reload();
  await expect(panel.getByRole("alert")).toContainText("Rate limited. Try again in 30 s.");
  state = "ready";
  await retry.press("Enter");
  await expect(panel.getByRole("article")).toHaveCount(5);
  await expect(retry).toHaveCount(0);
});

test("a long cooldown is readable and the feed retries when it expires", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-03-09T14:00:00Z") });
  let requests = 0;
  await page.route(feed, route => {
    if (++requests > 1) return route.fulfill({ json: news(null) });
    return route.fulfill({
      status: 429, json: {
        source: "Sample RSS A + Sample RSS B", asOf: "2026-03-09T14:00:00Z",
        error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 93660 },
      },
    });
  });
  await page.goto("/?cmd=NEWS");
  const panel = region(page);
  await expect(panel.getByRole("alert")).toContainText("Try again in 1 d 2 h 1 min.");
  await page.clock.fastForward(93_600_000);
  await expect(panel.getByRole("alert")).toBeVisible();
  await page.clock.fastForward(61_000);
  await expect(panel.getByRole("article")).toHaveCount(5);
  expect(requests).toBe(2);
});

test("a stale source keeps the last good time and newly scored inputs", async ({ page }, info) => {
  await page.clock.install({ time: new Date("2026-03-09T14:00:00Z") });
  const queries: string[] = [];
  let recovered = false;
  await page.route(feed, route => {
    queries.push(new URL(route.request().url()).search);
    const json = news(null, queries.length <= 2 ? "pending" : "ready");
    if (!recovered) {
      json.stale = true;
      json.refreshing = queries.length === 1;
      json.expiresAt = "2026-03-09T13:55:00Z";
      const reason = json.refreshing ? "Refreshing." : "Rate limited.";
      json.reason = `Sample RSS B: ${reason}`;
      json.data.feeds[1] = {
        source: "Sample RSS B", status: "stale", asOf: "2026-03-09T13:40:00Z",
        reason, staleSince: json.expiresAt,
      };
    }
    return route.fulfill({ json });
  });
  await page.goto("/?cmd=NEWS");
  const panel = region(page);
  await expect(panel).toContainText("Scoring new headlines locally.");
  await expect(panel).toContainText("Rate limited.");
  await expect(panel.getByRole("article")).toHaveCount(5);
  await expect(panel).toContainText(/Stale since .*13:55 UTC/);
  await expect(panel).toContainText(/Last good check .*13:40 UTC/);
  expect(queries).toEqual(["?topic=market", "?topic=market&wait=true"]);
  await page.clock.fastForward(4_000);
  await expect(panel).toContainText("5 of 5 headlines scored");
  await expect(panel).toHaveAttribute("data-status", "stale");
  await capture(page, info, "news-stale");
  recovered = true;
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "ok");
  await expect(panel).not.toContainText("Rate limited.");
});

test("live market and NVDA titles agree with the proxied RSS snapshots", async ({ page }, info) => {
  test.skip(process.env.LIVE_NEWS !== "1", "Opt in to personal RSS requests");
  test.setTimeout(90_000);
  for (const symbol of [null, "NVDA"]) {
    const path = `/api/news?${symbol ? `symbol=${symbol}` : "topic=market"}`;
    const reading = page.waitForResponse(response => response.url().endsWith(path));
    await page.goto(symbol ? "/?cmd=NEWS%20NVDA" : "/?cmd=NEWS");
    const snapshot = await reading;
    expect(snapshot.status(), path).toBe(200);
    const body: components["schemas"]["MarketResponse_NewsSnapshot_"] = await snapshot.json();
    expect(body.data.symbol).toBe(symbol);
    expect(body.data.headlines.length).toBeGreaterThan(0);
    const panel = region(page, symbol ?? "Market");
    await expect(panel.getByRole("link")).toHaveText(body.data.headlines.map(h => h.title));
    await expect(panel).toContainText(body.data.headlines[0].publisher);
    if (["ready", "pending"].includes(body.data.tone.status)) {
      const total = body.data.headlines.length;
      await expect(panel).toContainText(`${total} of ${total} headlines scored`, { timeout: 35_000 });
    } else {
      await expect(panel).toContainText(body.data.tone.reason!);
    }
    await capture(page, info, `live-news-${symbol ?? "market"}`);
  }
});
