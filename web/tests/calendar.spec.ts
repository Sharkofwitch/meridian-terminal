import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";

type Schema = components["schemas"];
const now = "2027-03-16T13:00:00Z";
const reading = {
  source: "Sample earnings", asOf: "2027-03-16T12:56:00Z",
  expiresAt: "2027-03-16T18:56:00Z", stale: false, refreshing: false,
};
const failure = {
  source: "Sample earnings", asOf: now,
  error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 84 },
};

function calendar(): Schema["MarketResponse_CalendarSnapshot_"] {
  const us = { source: "Sample schedule", asOf: "2027-03-15", zone: "America/New_York" } as const;
  return {
    ...reading, source: "Sample calendar",
    data: {
      universe: ["ALFA", "BETA", "CEDR"],
      schedules: [
        { ...us, title: "Fed rate decision", dates: ["2027-03-17T14:00:00-04:00"] },
        { ...us, title: "ECB rate decision", zone: "Europe/Berlin", dates: ["2027-03-18T14:15:00+01:00"] },
        { ...us, title: "US CPI", dates: ["2027-03-19T08:30:00-04:00"] },
        { ...us, title: "US employment situation", dates: ["2027-04-02T08:30:00-04:00"] },
      ],
    },
  };
}

function earnings(symbol: string): Schema["MarketResponse_Earnings_"] {
  const dates: Record<string, Schema["EarningsDate"]> = {
    ALFA: { at: "2027-03-16T16:00:00-04:00", zone: "EDT", session: "AMC", estimated: true },
    BETA: { at: "2027-03-17T08:30:00-04:00", zone: "EDT", session: "BMO", estimated: false },
    CEDR: { at: "2027-03-19", zone: "JST", session: null, estimated: null },
    PINE: { at: "2027-03-16T20:45:00-04:00", zone: "EDT", session: null, estimated: false },
  };
  return { ...reading, data: {
    symbol, source: reading.source, asOf: reading.asOf,
    events: dates[symbol] ? [dates[symbol]] : [],
    previous: symbol === "ALFA" ? { day: "2026-12-15", surprisePct: 2.454 } : null,
  } };
}

function seed(page: Page, symbols: string[]) {
  return page.addInitScript(list => {
    localStorage.setItem("meridian.watchlist.v1", JSON.stringify(
      list.map(symbol => ({ symbol, addedAt: "2026-12-20T10:00:00Z" })),
    ));
  }, symbols);
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test.use({ timezoneId: "America/Los_Angeles" });

test("CAL merges and orders local watchlist, screener and macro events; filters stay local", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(now));
  await seed(page, ["PINE", "ALFA"]);
  let calls = 0;
  await page.route("**/api/calendar*", route => {
    calls++;
    return route.fulfill({ json: calendar() });
  });
  const requested: string[] = [];
  await page.route("**/api/earnings?*", route => {
    const url = new URL(route.request().url());
    const symbols = url.searchParams.get("symbols")!.split(",");
    requested.push(...symbols);
    return route.fulfill({ json: { ...reading, data: symbols.map(earnings) } });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("/");
  await page.getByRole("combobox").fill("cal");
  await page.getByRole("combobox").press("Enter");
  await expect(page.locator("h1")).toHaveText("Calendar");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  const list = panel.getByRole("list", { name: "Calendar events" });
  await expect(list.getByRole("link")).toHaveText(["ALFA", "PINE", "BETA", "CEDR"]);
  const items = list.getByRole("listitem");
  await expect(items).toHaveCount(7);
  await expect(items.nth(0)).toContainText(/21:00.*16:00 EDT.*ALFA.*Watchlist.*After close.*Estimated date/);
  await expect(items.nth(0)).toContainText(/EPS surprise.*\+2\.45%.*15 Dec 2026/);
  await expect(items.nth(1)).toContainText(/01:45.*16 Mar.*20:45 EDT.*PINE/);
  await expect(items.nth(2)).toContainText(/13:30.*BETA.*Before open/);
  await expect(items.nth(3)).toContainText(/19:00.*14:00.*New York.*Fed rate decision/);
  await expect(items.nth(4)).toContainText(/14:15.*ECB rate decision/);
  await expect(items.nth(6)).toContainText(/Time unknown.*JST.*CEDR/);
  await expect(panel).toContainText("Europe/Berlin");
  await expect(panel.locator("header")).toContainText(/Delayed.*Sample calendar/);
  await expect(list).toContainText(/Sample earnings.*12:56 UTC/);
  await expect(list).not.toContainText("US employment");
  await capture(page, info, "calendar");
  for (const [filter, expected] of [["Earnings", 4], ["Watchlist", 2], ["Screener", 3], ["Macro", 3], ["All", 7]] as const) {
    const button = panel.getByRole("button", { name: filter, exact: true });
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(items).toHaveCount(expected);
  }
  await panel.getByText("Sources and coverage", { exact: false }).first().press("Enter");
  await expect(panel.getByText(/US employment situation/)).toBeVisible();
  await expect(panel.locator("details")).toContainText(/ALFA.*16 Mar 2027.*Estimated date/);
  await expect(panel.locator("details")).toContainText(/CEDR.*19 Mar 2027.*Date unverified/);
  await panel.getByRole("button", { name: "Watchlist", exact: true }).click();
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "calendar-watchlist-dark");
  expect(requested.sort()).toEqual(["ALFA", "BETA", "CEDR", "PINE"]);
  expect(calls).toBe(1);
  await page.route(/\/api\/(bars|fundamentals|quote|news)\/?.*/, route => route.abort());
  await list.getByRole("link", { name: "ALFA" }).press("Enter");
  await expect(page).toHaveURL(/cmd=ALFA$/);
});

test("320 px: g c, partial outage, stale readings, retry and dark theme", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.clock.setFixedTime(new Date(now));
  await seed(page, ["ALFA"]);
  const data = calendar();
  Object.assign(data.data.schedules[0], { staleSince: "2027-03-16T12:45:00Z", note: "Schedule offline." });
  data.stale = true;
  await page.route("**/api/calendar*", route => route.fulfill({ json: data }));
  let down = true;
  await page.route("**/api/earnings?*", route => {
    const symbols = new URL(route.request().url()).searchParams.get("symbols")!.split(",");
    const items = symbols.map(symbol => {
      if (down && symbol === "BETA") return failure;
      const item = earnings(symbol);
      if (down && symbol === "ALFA") Object.assign(item, {
        stale: true, expiresAt: "2027-03-16T12:55:00Z", reason: "Source offline.",
      });
      return item;
    });
    return route.fulfill({ json: { ...reading, data: items } });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  const limited = panel.getByRole("status").filter({ hasText: "Rate limited." });
  await expect(limited).toContainText(/BETA.*Rate limited.*84 s/);
  await expect(limited).not.toContainText(/ALFA|Schedule offline|Retry/);
  await expect(panel).toContainText(/Stale since.*12:55 UTC.*Source offline/);
  await expect(panel).toContainText(/Stale since.*12:45 UTC.*Schedule offline/);
  await capture(page, info, "calendar-320-light");
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "calendar-320-dark");
  down = false;
  await panel.getByRole("button", { name: "Retry BETA" }).click();
  await expect(panel.getByRole("list", { name: "Calendar events" })).toContainText("BETA");
  await expect(panel).not.toContainText("Rate limited.");
});

test("API failure, Retry, empty calendar and empty watchlist", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(now));
  let failed = false;
  await page.route("**/api/calendar*", route => {
    if (!failed) {
      failed = true;
      return route.abort();
    }
    const body = calendar();
    body.data.universe = ["FUND"];
    body.data.schedules = body.data.schedules.slice(-1);
    return route.fulfill({ json: body });
  });
  await page.route("**/api/earnings?*", route => route.fulfill({ json: { ...reading, data: [earnings("FUND")] } }));
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel.getByRole("alert")).toContainText("Cannot reach the data service.");
  await capture(page, info, "calendar-offline");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toContainText("No events listed in the next 14 days.");
  await expect(panel.getByText(/No earnings date.*FUND/).first()).toBeVisible();
  await capture(page, info, "calendar-empty");
  await panel.getByRole("button", { name: "Watchlist", exact: true }).press("Enter");
  await expect(panel).toContainText("Your watchlist is empty.");
});

test("the rolling window crosses Berlin midnight without a fetch, then retains stale rows on API loss", async ({ page }) => {
  await page.clock.install({ time: new Date("2027-03-16T22:59:10Z") });
  let requests = 0;
  await page.route("**/api/calendar*", route => {
    if (++requests > 1) return route.abort();
    const body = calendar();
    body.expiresAt = "2027-03-16T23:01:00Z";
    body.data.universe = [];
    body.data.schedules[0].dates = ["2027-03-16T18:59:00-04:00"];
    body.data.schedules[1].dates = ["2027-03-30T00:15:00+02:00"];
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  const list = panel.getByRole("list", { name: "Calendar events" });
  await expect(list).toContainText(/Fed rate decision.*Due now/);
  await expect(list).not.toContainText("ECB");
  await panel.getByRole("button", { name: "Macro", exact: true }).click();
  await page.clock.fastForward(60_000);
  await expect(list).toContainText(/ECB rate decision.*In 13 days/);
  await expect(list).not.toContainText("Fed");
  expect(requests).toBe(1);
  await page.clock.fastForward(60_000);
  await expect(panel).toHaveAttribute("data-status", "stale");
  await expect(panel.locator("header")).toContainText(/Stale since.*Cannot reach/);
  await expect(list).toContainText("ECB rate decision");
  await expect(panel.getByRole("button", { name: "Macro", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a full local list loads in serial batches, joins a refresh once and handles storage changes", async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const symbols = Array.from({ length: 60 }, (_, i) => `TEST${i}`);
  await seed(page, symbols.slice(0, 50));
  const data = calendar();
  data.data.universe = symbols.slice(50);
  await page.route("**/api/calendar*", route => route.fulfill({ json: data }));
  const batches: string[][] = [];
  let pending = 0, peak = 0, joins = 0;
  await page.route("**/api/earnings?*", async route => {
    const url = new URL(route.request().url());
    const list = url.searchParams.get("symbols")!.split(",");
    const wait = url.searchParams.has("wait");
    if (wait) joins++; else batches.push(list);
    const items = list.map(symbol => {
      const item = earnings(symbol);
      if (symbol === "TEST0" && !wait) Object.assign(item, { stale: true, refreshing: true, reason: "Refreshing." });
      return item;
    });
    peak = Math.max(peak, ++pending);
    await route.fulfill({ json: { ...reading, data: items } });
    pending--;
  });
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel).toContainText("TEST59");
  expect(batches).toHaveLength(12);
  expect(batches.flat()).toEqual(symbols);
  expect(peak).toBe(1);
  expect(joins).toBe(1);
  await expect(panel).not.toContainText("Refreshing.");
  await page.clock.fastForward(16 * 60_000);
  await page.evaluate(() => {
    const key = "meridian.watchlist.v1";
    localStorage.setItem(key, JSON.stringify([{ symbol: "PINE", addedAt: "2027-03-15T00:00:00Z" }]));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await expect(panel.getByRole("link", { name: "PINE" })).toBeVisible();
  await expect(panel).not.toContainText("TEST0");
  expect(batches.slice(12)).toEqual([["PINE"]]);
});

test("a near expiry and a longer cooldown refresh only the due earnings", async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const reads: string[][] = [];
  await page.route("**/api/calendar*", route => route.fulfill({ json: calendar() }));
  await page.route("**/api/earnings?*", route => {
    const symbols = new URL(route.request().url()).searchParams.get("symbols")!.split(",");
    reads.push(symbols);
    if (reads.length === 2) return route.abort();
    const data = symbols.map(symbol => {
      if (symbol === "BETA" && reads.length === 1) return failure;
      const item = earnings(symbol);
      if (symbol === "ALFA" && reads.length === 1) item.expiresAt = "2027-03-16T13:00:15Z";
      return item;
    });
    return route.fulfill({ json: { ...reading, data } });
  });
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel).toContainText("Rate limited.");
  await page.clock.fastForward(20_000);
  await expect(panel).toContainText(/ALFA.*Stale since.*Cannot reach/);
  await expect(panel.getByRole("link", { name: "ALFA" })).toBeVisible();
  await page.clock.fastForward(61_000);
  await expect(panel).not.toContainText("Stale since");
  await expect(panel).toContainText("Rate limited.");
  await page.clock.fastForward(10_000);
  await expect(panel.getByRole("link", { name: "BETA" })).toBeVisible();
  expect(reads).toEqual([["ALFA", "BETA", "CEDR"], ["ALFA"], ["ALFA"], ["BETA"]]);
});

test("edits during a cold load stay in the queue; hidden tabs defer unsent requests", async ({ page }) => {
  await page.clock.setFixedTime(new Date(now));
  const data = calendar();
  data.data.universe = ["ALFA", "BETA", "CEDR", "DUNE", "ELM", "FIR"];
  await page.route("**/api/calendar*", route => route.fulfill({ json: data }));
  const reads: string[][] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/earnings?*", async route => {
    const symbols = new URL(route.request().url()).searchParams.get("symbols")!.split(",");
    reads.push(symbols);
    if (reads.length === 1) await pending;
    await route.fulfill({ json: { ...reading, data: symbols.map(earnings) } });
  });
  const first = page.waitForRequest(/\/api\/earnings\?/);
  await page.goto("/?cmd=CAL");
  await first;
  await page.evaluate(() => {
    const key = "meridian.watchlist.v1";
    localStorage.setItem(key, JSON.stringify([{ symbol: "PINE", addedAt: "2027-03-15T00:00:00Z" }]));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel).toContainText("of 7 tickers");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  release();
  await expect(panel.getByRole("link", { name: "ALFA" })).toBeVisible();
  expect(reads).toHaveLength(1);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(panel.getByRole("link", { name: "PINE" })).toBeVisible();
  await expect(panel).not.toContainText("Checking earnings");
  expect(reads.slice(1)).toEqual([["PINE", "FIR"]]);
});

test("bad storage, unavailable tickers and exhausted published dates stay distinct", async ({ page }) => {
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => localStorage.setItem("meridian.watchlist.v1", "invalid"));
  const data = calendar();
  data.data.universe = ["BETA"];
  data.data.schedules[0].dates = ["2026-03-18T14:00:00-04:00"];
  await page.route("**/api/calendar*", route => route.fulfill({ json: data }));
  await page.route("**/api/earnings?*", route => route.fulfill({ json: { ...reading, data: [failure] } }));
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel).toContainText(/saved watchlist is invalid/);
  await expect(panel).toContainText("ECB rate decision");
  await expect(panel.getByText(/Fed rate decision.*No future date published/).first()).toBeVisible();
  await panel.getByRole("button", { name: "Earnings" }).click();
  await expect(panel).toContainText("Coverage is incomplete.");
  await panel.getByRole("button", { name: "Watchlist", exact: true }).click();
  await expect(panel).toContainText("Watchlist unavailable.");
  await page.evaluate(() => localStorage.removeItem("meridian.watchlist.v1"));
  await panel.getByRole("button", { name: "Retry watchlist" }).press("Enter");
  await expect(panel).toContainText("Your watchlist is empty.");
});

test("live calendar through the production proxy", async ({ page }, info) => {
  test.skip(!process.env.LIVE_CALENDAR, "Opt in to personal Yahoo requests");
  test.setTimeout(60_000);
  await seed(page, ["CALM", "AYI", "SAP.DE", "^GSPC", "WDFC"]);
  await page.goto("/?cmd=CAL");
  const panel = page.getByRole("region", { name: "Next 14 days" });
  await expect(panel).toContainText("Europe/Berlin");
  await panel.locator("summary").click();
  const details = panel.locator("details");
  await expect(details).toContainText("NVDA", { timeout: 45000 });
  await expect(details.locator("div").filter({ hasText: "AAPL" })).toContainText("Yahoo Finance");
  await expect(details.locator("div").filter({ hasText: "CALM" })).toContainText("Watchlist");
  await expect(details).toContainText("US CPI");
  await expect(details).toContainText("US employment situation");
  await expect(details).toContainText(/Fed rate decision.*Federal Reserve/);
  await expect(details).toContainText(/ECB rate decision.*ECB/);
  await expect(panel).not.toContainText("Checking earnings");
  await expect(panel).not.toContainText(/Stale since|Rate limited|Cannot reach/);
  await capture(page, info, "private-live-coverage");
  await panel.locator("summary").click();
  await capture(page, info, "private-live-calendar");
  await panel.getByRole("button", { name: "Watchlist", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Watchlist", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("listitem").filter({ hasNotText: "Watchlist" })).toHaveCount(0);
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "private-live-watch");
});
