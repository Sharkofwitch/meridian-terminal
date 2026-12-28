import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";
import { withoutMacroKey } from "./macro-config";
import { withoutNews } from "./news";

type Schema = components["schemas"];
const source = "Test provider";
const asOf = "2026-03-09T14:00:00Z";
const delay = "Delayed · lag varies";
const studies = ["SMA 50", "SMA 200", "EMA 20", "RSI 14", "MACD"];
const stamp = { source, asOf };
const data = { ...stamp, symbol: "TEST", name: "Test instrument", currency: "USD", delay };
const quote: Schema["MarketResponse_Quote_"] = {
  ...stamp, data: { ...data, price: 12, change: 2, changePct: 20 },
  expiresAt: "2030-01-01T00:00:00Z", stale: false, refreshing: false,
};
const history: Schema["MarketResponse_History_"] = {
  ...quote,
  data: {
    ...data, interval: "1d", adjustment: "Split and dividend adjusted", omitted: 0,
    bars: Array.from({ length: 60 }, (_, i) => ({
      symbol: "TEST", t: new Date(Date.UTC(2026, 0, i + 9)).toISOString().slice(0, 10),
      o: 11, h: 13, l: 9, c: i % 2 ? 12 : 10, v: i + 100,
    })),
    priorCloses: Array(200).fill(10),
  },
};

test.beforeEach(async ({ page }) => {
  await withoutMacroKey(page);
  await withoutNews(page);
  await page.route(/\/api\/fundamentals\/(TEST|TSET)$/, route => route.fulfill({
    status: 404, json: { ...stamp, error: { code: "not_found", message: "No EDGAR coverage." } },
  }));
});

async function enter(page: Page, input: string) {
  await page.keyboard.press("/");
  const field = page.getByRole("combobox");
  await field.fill(input);
  await field.press("Enter");
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test("company lookup, price, chart keyboard and indicator controls", async ({ page }) => {
  await page.route("**/api/search?*", route => route.fulfill({ json: {
    ...quote, data: { ...stamp, results: [{ symbol: "TEST", name: data.name, exchange: "Test exchange" }] },
  } }));
  await page.route("**/api/quote/TEST*", route => route.fulfill({ json: quote }));
  await page.route("**/api/bars/TEST?*", route => route.fulfill({ json: history }));
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("/");
  const field = page.getByRole("combobox");
  await field.fill(data.name);
  const option = page.getByRole("option", { name: /TEST.*Test instrument/ });
  await expect(option).toContainText("Test exchange");
  await expect(option).toContainText("12.00");
  expect(await page.getByRole("listbox").evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
  await field.press("ArrowDown");
  await field.press("Enter");
  const price = page.getByRole("region", { name: "Quote" });
  await expect(price).toContainText("+20.00%");
  await expect(price.locator("header")).toContainText(delay);
  await expect(price.locator("header")).toContainText(source);
  const sizes = await price.locator(".quote-line").evaluate(line =>
    [line.querySelector(".up"), line.querySelector(".delay")].map((span) => getComputedStyle(span!).fontSize));
  expect(sizes[0]).toBe(sizes[1]);
  const chart = page.getByRole("region", { name: "Price history" });
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expect(chart).toContainText("Split and dividend adjusted");
  for (const name of studies) {
    const toggle = chart.getByRole("button", { name, exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  }
  const plot = page.getByLabel("Price chart", { exact: true });
  await plot.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByLabel("Candle details")).toContainText("10.00");
  await page.keyboard.press("Home");
  const date = page.getByLabel("Candle details").locator("time");
  await expect(date).toHaveAttribute("datetime", history.data.bars[0].t);
  const rsi = chart.getByRole("button", { name: "RSI 14" });
  await rsi.focus();
  await page.keyboard.press("Enter");
  await expect(rsi).toHaveAttribute("aria-pressed", "false");
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await expect(date).toHaveAttribute("datetime", history.data.bars[1].t);
  await page.keyboard.press("End");
  await expect(page.getByLabel("Candle details")).toContainText("12.00");
  await page.keyboard.press("5");
  await expect(chart.getByRole("button", { name: "1Y" })).toHaveAttribute("aria-pressed", "true");
  await expect(chart.getByRole("button", { name: "1Y" })).toBeFocused();
  await expect(chart.locator("canvas").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("stale reading waits for refresh; chart error stays local and recovers", async ({ page }) => {
  let recover = false;
  const stale = { ...quote, stale: true, refreshing: true, expiresAt: asOf };
  await page.route("**/api/quote/TEST*", route => {
    const waited = new URL(route.request().url()).searchParams.has("wait");
    const json = recover ? quote : { ...stale, refreshing: !waited, reason: waited ? "Source offline." : "Refreshing." };
    return route.fulfill({ json });
  });
  await page.route("**/api/bars/TEST?*", route => recover ? route.fulfill({ json: history }) : route.fulfill({
    status: 429, json: { ...stamp, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 30 } },
  }));
  await page.goto("/?cmd=TEST");
  const price = page.getByRole("region", { name: "Quote" });
  const chart = page.getByRole("region", { name: "Price history" });
  await expect(price).toHaveAttribute("data-status", "stale");
  await expect(price).toContainText("Source offline.");
  await expect(price).toContainText("Stale since");
  await expect(price).toContainText("12.00");
  await expect(chart).toContainText("Rate limited.");
  recover = true;
  await price.getByRole("button", { name: "Retry" }).click();
  await chart.getByRole("button", { name: "Retry" }).click();
  await expect(price).toHaveAttribute("data-status", "ok");
  await expect(chart.locator("canvas").first()).toBeVisible();
});

test("missing ticker has matches without invented prices", async ({ page }) => {
  await page.route(/\/api\/(quote|bars)\/TSET/, route => route.fulfill({
    status: 404, json: { ...stamp, error: { code: "not_found", message: "No prices found for TSET." } },
  }));
  await page.route("**/api/search?*", route => route.fulfill({ json: {
    ...quote, data: { ...stamp, results: [{ symbol: "TEST", name: data.name }] },
  } }));
  await page.goto("/?cmd=TSET");
  await expect(page.getByRole("heading", { name: /Not found/i }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /TEST.*Test instrument/ })).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("company name submitted before suggestions arrive resolves punctuation", async ({ page }) => {
  await page.route("**/api/search?*", route => route.fulfill({ json: {
    ...quote, data: { ...stamp, results: [{ symbol: "TEST", name: "Test Instrument, Inc." }] },
  } }));
  await page.route("**/api/quote/TEST*", route => route.fulfill({ json: quote }));
  await page.route("**/api/bars/TEST?*", route => route.fulfill({ json: history }));
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await enter(page, "Test Instrument Inc");
  await expect(page.getByRole("region", { name: "Quote" })).toContainText("12.00");
  await expect(page).toHaveURL(/cmd=TEST$/);
});

test("daily fallback labels, limited history and switching out of an unavailable intraday range", async ({ page }) => {
  const day = { ...stamp, asOf: "2026-03-09" };
  const listing = { ...data, ...day, delay: "End of day" };
  await page.route("**/api/quote/TEST*", route => route.fulfill({ json: {
    ...quote, ...day, data: { ...listing, price: 12, change: null, changePct: null },
  } }));
  await page.route("**/api/bars/TEST?*", route => {
    if (new URL(route.request().url()).searchParams.get("range") === "1d") {
      return route.fulfill({ status: 503, json: {
        ...stamp, error: { code: "service_unavailable", message: "Intraday source unavailable." },
      } });
    }
    return route.fulfill({ json: {
      ...history, ...day,
      data: { ...history.data, ...listing, priorCloses: [], adjustment: "Adjustment unverified",
        bars: [{ ...history.data.bars.at(-1), v: null }] },
    } });
  });
  await page.goto("/?cmd=TEST");
  const price = page.getByRole("region", { name: "Quote" });
  const chart = page.getByRole("region", { name: "Price history" });
  for (const panel of [price, chart]) {
    await expect(panel.locator("header")).toContainText("End of day");
    await expect(panel.locator("header time")).toHaveText("9 Mar 2026");
  }
  await expect(price).toContainText("Previous close unavailable");
  await expect(chart).toContainText("Adjustment unverified");
  await expect(chart).toContainText("Volume unavailable");
  await chart.getByRole("button", { name: "SMA 200" }).click();
  await expect(chart).toContainText("Insufficient history");
  await page.keyboard.press("1");
  await expect(chart.getByRole("alert")).toContainText("Intraday source unavailable.");
  await expect(price).toHaveAttribute("data-status", "ok");
  await page.keyboard.press("4");
  await expect(chart.locator("canvas").first()).toBeVisible();
});

test("live security path", async ({ page, isMobile }, info) => {
  test.skip(!process.env.LIVE_MARKET, "Opt in to personal upstream requests");
  test.setTimeout(180_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("Control+k");
  const field = page.getByRole("combobox");
  await field.fill("Apple");
  const apple = page.getByRole("option", { name: /AAPL.*Apple Inc/ }).first();
  await expect(apple).toContainText("USD", { timeout: 25000 });
  await expect(page.getByText("Checking price…")).toHaveCount(0, { timeout: 25000 });
  await expect(apple.locator(".preview")).toHaveAttribute("data-status", "ok", { timeout: 25000 });
  expect(await page.getByRole("listbox").evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
  await capture(page, info, "search");
  await apple.click();
  const price = page.getByRole("region", { name: "Quote" });
  const chart = page.getByRole("region", { name: "Price history" });
  const plot = page.getByLabel("Price chart", { exact: true });
  const details = page.getByLabel("Candle details");
  for (const [ticker, unit] of [["AAPL", "USD"], ["MSFT", "USD"], ["SAP.DE", "EUR"], ["^GSPC", "points"]]) {
    if (ticker !== "AAPL") await enter(page, ticker);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(ticker);
    await expect(price).toHaveAttribute("data-status", "ok", { timeout: 25000 });
    await expect(price).toContainText(unit);
    await expect(price).toContainText(/delayed/i);
    await expect(price).toContainText(/yfinance/);
    await expect(price.locator("time").first()).toHaveAttribute("datetime", /T/);
    await expect(chart.locator("canvas").first()).toBeVisible({ timeout: 25000 });
    await expect(chart).toHaveAttribute("data-status", "ok", { timeout: 25000 });
    await expect(chart).toContainText("Split and dividend adjusted");
    await capture(page, info, ticker.replace("^", ""));
    if (ticker !== "AAPL") continue;
    for (const [i, label] of ["1D", "1W", "1M", "6M", "1Y", "5Y", "MAX"].entries()) {
      const button = chart.getByRole("button", { name: label, exact: true });
      if (isMobile) await button.tap();
      else await page.keyboard.press(String(i + 1));
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(chart.locator("canvas").first()).toBeVisible({ timeout: 25000 });
      await expect(chart).toHaveAttribute("data-status", "ok", { timeout: 25000 });
      await expect(chart).toContainText(i < 2 ? "5 min" : "Split and dividend adjusted");
      await expect(details).toContainText("Vol");
      await capture(page, info, `range-${label}`);
    }
    await chart.getByRole("button", { name: "1M", exact: true }).click();
    await expect(plot.locator("canvas").first()).toBeVisible();
    for (const name of studies) {
      const toggle = chart.getByRole("button", { name, exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
    }
    const time = details.locator("time");
    const last = await time.getAttribute("datetime");
    expect(last).toBeTruthy();
    await plot.scrollIntoViewIfNeeded();
    const box = (await plot.boundingBox())!;
    const x = box.x + box.width * 0.4;
    const y = box.y + box.height * 0.3;
    if (isMobile) await page.touchscreen.tap(x, y);
    else await page.mouse.move(x, y);
    await expect(time).not.toHaveAttribute("datetime", last!);
    await capture(page, info, "indicators");
    await plot.focus();
    await page.keyboard.press("Home");
    await expect(time).not.toHaveAttribute("datetime", last!);
    await page.keyboard.press("End");
    await expect(time).toHaveAttribute("datetime", last!);
    await page.getByRole("button", { name: /theme/i }).click();
    await capture(page, info, "dark");
    await page.getByRole("button", { name: /theme/i }).click();
    for (const name of studies) {
      const toggle = chart.getByRole("button", { name, exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
    }
  }
  await enter(page, "ZZNOTREAL9876");
  await expect(page.getByRole("heading", { name: /Not found/i }).first()).toBeVisible({ timeout: 25000 });
  await expect(page.getByRole("region", { name: "Near matches" })).toHaveAttribute("aria-busy", "false", { timeout: 25000 });
  await capture(page, info, "missing");
  expect(errors).toEqual([]);
});
