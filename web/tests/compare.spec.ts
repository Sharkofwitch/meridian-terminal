import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { components } from "../lib/api";
import { snapshot } from "./screener";

type Schema = components["schemas"];
const at = "2026-03-09T15:40:00Z";
const prices = { source: "Sample prices", asOf: at, expiresAt: "2030-01-01T00:00:00Z", stale: false };
const failure = { source: prices.source, asOf: at, error: { code: "not_found", message: "Unknown ticker." } };

function pair(symbols = ["AAPL", "MSFT"], period: Schema["ComparisonRange"] = "3m"): Schema["MarketResponse_ComparisonSnapshot_"] {
  const sample = snapshot();
  function row(i: number): Schema["ComparisonRow"] {
    const { market, facts } = sample.data.rows[i];
    if ("error" in market) throw Error();
    const symbol = symbols[i];
    const count = { "1m": 21, "3m": 60, "1y": 250 }[period];
    const level = (n: number) => 100 + (i ? -0.07 : 0.15) * n + 2 * Math.sin(n / (i ? 4 : 6)) + Math.sin(n * 1.5);
    const basis = market.data.price / level(count - 1);
    const points = Array.from({ length: count }, (_, n) => {
      const age = count - 1 - n;
      const t = new Date(Date.UTC(2026, 2, 9 - age - 2 * Math.ceil(age / 5))).toISOString().slice(0, 10);
      return { t, index: level(n), close: basis * level(n) };
    });
    return {
      symbol, facts, market: { ...market, data: { ...market.data, symbol,
        low52: i ? 8.92 : 92.59, high52: i ? 15.32 : 113.64 } },
      history: { ...prices, refreshing: false, data: {
        currency: "USD", delay: market.data.delay, adjustment: "Split and dividend adjusted", omitted: 0, points,
      } },
    };
  }
  return { ...sample, data: { range: period, universe: ["ALFA", "BETA", "CEDR"], rows: [row(0), row(1)] } };
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test("COMP chooses two listings, keeps the pair and range in the URL and inspects a common date", async ({ page }, info) => {
  const queries: string[] = [];
  await page.route("**/api/compare?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const symbols = params.get("symbols")!.split(",");
    const period = params.get("range") as Schema["ComparisonRange"];
    queries.push(symbols.join(",") + ":" + period);
    return route.fulfill({ json: pair(symbols, period) });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await expect(page.getByRole("navigation")).toContainText("COMP");
  await expect(page.getByRole("region", { name: "Keyboard shortcuts" })).toContainText("g v");
  await page.evaluate(() => localStorage.setItem("meridian.watchlist.v1",
    JSON.stringify([{ symbol: "COMP", addedAt: "2026-03-01T12:00:00Z" }])));
  await page.keyboard.press("g");
  await page.keyboard.press("v");
  await expect(page.locator("h1")).toHaveText("Comparison");
  const panel = page.getByRole("region", { name: "Price comparison" });
  await expect(panel.locator("header")).toContainText(/Delayed.*Sample prices.*Sample filings.*15:40 UTC/);
  const first = page.getByRole("textbox", { name: "First ticker" });
  await first.fill("msft");
  await first.press("Enter");
  await expect(panel.getByRole("alert")).toContainText(/different/i);
  expect(queries).toEqual(["AAPL,MSFT:3m"]);
  const a = page.getByLabel("Choose first ticker");
  const b = page.getByLabel("Choose second ticker");
  await expect(a.locator("optgroup[label=Watchlist] option")).toHaveText("COMP");
  await expect(b.locator("optgroup[label=Screener] option")).toHaveText(["ALFA", "BETA", "CEDR"]);
  await a.selectOption("COMP");
  await b.selectOption("BETA");
  await page.getByRole("button", { name: "Compare", exact: true }).press("Enter");
  const table = page.getByRole("table", { name: "Comparison metrics" });
  await expect(table.getByRole("link", { name: "COMP" })).toHaveAttribute("href", "/?cmd=%24COMP");
  await expect(table).toContainText(/52-week range.*92\.59.*113\.64/);
  for (const title of ["Price", "Day change", "Market cap", "P/E", "Dividend yield", "From 52-week high",
    "From 52-week low", "RSI 14", "Net margin", "Revenue CAGR, 5y", "Net debt/EBITDA"]) {
    await expect(table.getByRole("rowheader", { name: title, exact: true })).toBeVisible();
  }
  await expect(panel).toContainText(/No currency conversion/i);
  await expect(panel).toContainText(/Sample filings.*11 Feb 2026/);
  const plot = page.getByRole("group", { name: "Indexed price chart" });
  await expect(plot.locator("canvas").first()).toBeVisible();
  const legend = page.getByRole("group", { name: "Indexed closes" });
  await plot.press("Home");
  await expect(legend).toContainText(/COMP.*100\.00.*BETA.*100\.00/);
  await plot.press("ArrowRight");
  await expect(legend).not.toContainText("100.00");
  await plot.press("End");
  await expect(legend).toContainText("9 Mar 2026");
  await capture(page, info, "comparison");
  await page.getByRole("button", { name: "1M", exact: true }).click();
  await expect(page).toHaveURL(/COMP%20COMP%20BETA%201M$/);
  await expect(page.getByRole("button", { name: "1M", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "1Y", exact: true }).press("Enter");
  await expect(page).toHaveURL(/COMP%20COMP%20BETA%201Y$/);
  await expect(plot.locator("canvas").first()).toBeVisible();
  await page.reload();
  await expect(first).toHaveValue("COMP");
  await expect(table).toContainText("BETA");
  expect(queries.slice(-3)).toEqual(["COMP,BETA:1m", "COMP,BETA:1y", "COMP,BETA:1y"]);
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(plot.locator("canvas").first()).toBeVisible();
  await expect(legend).toContainText("9 Mar 2026");
  await capture(page, info, "comparison-dark");
  await page.setViewportSize({ width: 320, height: 680 });
  await expect(plot.locator("canvas").first()).toBeVisible();
  await capture(page, info, "comparison-320");
  await first.fill("alfa");
  await first.press("Enter");
  await expect(table).toContainText("ALFA");
});

test("incomplete commands stay local and an unknown pair can be corrected", async ({ page }) => {
  const calls: string[] = [];
  await page.route(/\/api\/(search|compare)\?/, route => {
    const url = new URL(route.request().url());
    calls.push(url.pathname);
    if (url.searchParams.get("symbols") === "ALFA,BETA") return route.fulfill({ json: pair(["ALFA", "BETA"]) });
    return route.fulfill({ status: 404, json: { ...failure,
      error: { code: "not_found", message: "Neither ticker has price coverage." } } });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  const panel = page.getByRole("region", { name: "Price comparison" });
  const command = page.getByRole("combobox", { name: "Command" });
  for (const invalid of ["COMP ALFA", "COMP ALFA alfa", "COMP ALFA BETA 2D"]) {
    await page.keyboard.press("/");
    await command.fill(invalid);
    await command.press("Enter");
    await expect(page).toHaveURL(`/?cmd=${encodeURIComponent(invalid.toUpperCase())}`);
    await expect(panel.getByLabel("Second ticker", { exact: true })).toHaveValue(invalid.toUpperCase().split(" ")[2] ?? "");
    await expect(panel).toContainText(/two different tickers.*1M.*3M.*1Y/);
    await expect(panel.getByRole("progressbar")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Export CSV" })).toHaveCount(0);
  }
  expect(calls).toEqual([]);
  await page.goto("/?cmd=COMP%20VOID1%20VOID2");
  await expect(panel).toContainText("Neither ticker has price coverage.");
  await expect(panel.getByRole("table")).toHaveCount(0);
  await panel.getByLabel("First ticker", { exact: true }).fill("alfa");
  await panel.getByLabel("Second ticker", { exact: true }).fill("beta");
  await panel.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(panel.getByRole("table")).toContainText(/ALFA.*BETA/);
  expect(calls).toEqual(["/api/compare", "/api/compare"]);
});

test("the header shows the known price delay only when prices are available", async ({ page }) => {
  const data = pair();
  for (const { market, history } of data.data.rows) {
    if ("error" in market || "error" in history) throw Error();
    market.data.delay = history.data.delay = "15 min delayed";
  }
  await page.route("**/api/compare?*", route => route.fulfill({ json: data }));
  await page.goto("/?cmd=COMP");
  const panel = page.getByRole("region", { name: "Price comparison" });
  await expect(panel.locator("header")).toContainText("15 min delayed");
  for (const row of data.data.rows) {
    row.history = row.market = failure;
    if ("data" in row.facts) row.facts.data.marketCap = row.facts.data.pe = null;
  }
  await page.reload();
  await expect(panel.getByRole("row", { name: /Net margin/ })).toContainText("12.00%");
  await expect(panel.locator("header")).not.toContainText(/delayed/i);
});

test("a stale daily fallback keeps its own date, adjustment and legend label", async ({ page }) => {
  const data = pair(["SAP.DE", "ALFA"]);
  const a = data.data.rows[0];
  if ("error" in a.history || "error" in a.market) throw Error();
  a.market.data.currency = "EUR";
  a.facts = { ...failure, source: "Sample filings", error: { code: "not_found", message: "No filings." } };
  Object.assign(a.history, { source: "Sample daily", asOf: "2026-03-09", stale: true, reason: "Source offline.",
    expiresAt: "2026-03-09T16:00:00Z" });
  Object.assign(a.history.data, { currency: "EUR", delay: "End of day", adjustment: "Adjustment unverified" });
  data.stale = true;
  await page.route("**/api/compare?*", route => route.fulfill({ json: data }));
  await page.goto("/?cmd=COMP%20SAP.DE%20ALFA");
  const panel = page.getByRole("region", { name: "Price comparison" });
  await expect(panel.locator("header")).toContainText(/Delayed.*end of day/i);
  await expect(panel.getByRole("group", { name: "Indexed closes" })).toContainText(/SAP.DE.*EUR.*Stale.*ALFA.*USD/);
  await expect(panel).toContainText(/Sample daily.*9 Mar 2026.*End of day.*Adjustment unverified.*Stale since/);
  await expect(panel.getByRole("row", { name: /Price / })).toContainText(/100\.00 EUR.*9\.50 USD/);
  await expect(panel.getByRole("row", { name: /Market cap/ })).toContainText(/—.*5\.30/);
  await page.setViewportSize({ width: 320, height: 680 });
  const ticker = panel.getByLabel("First ticker", { exact: true });
  await ticker.fill("EURUSD=X");
  expect(await ticker.evaluate(input => input.scrollWidth <= input.clientWidth)).toBe(true);
  expect((await panel.getByLabel("Choose first ticker").boundingBox())?.height).toBeGreaterThanOrEqual(42);
});

test("unknown listings, sparse history, stale sources and a failed refresh recover independently", async ({ page }, info) => {
  let count = 0;
  await page.route("**/api/compare?*", route => {
    count++;
    const body = pair(["ALFA", "BETA"]);
    const [a, b] = body.data.rows;
    if ("error" in a.history || "error" in b.history) throw Error();
    if (count === 1) {
      a.history.data.points = [];
      b.market = b.history = b.facts = failure;
    } else if (count === 2) {
      a.history.data.points = b.history.data.points = [];
      Object.assign(a.history, { stale: true, reason: "Source offline.", expiresAt: "2026-03-09T16:00:00Z" });
      body.stale = true;
    } else if (count === 3) return route.abort();
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("/");
  const command = page.getByRole("combobox", { name: "Command" });
  await command.fill("comp alfa beta");
  await command.press("Enter");
  const panel = page.getByRole("region", { name: "Price comparison" });
  await expect(panel).toContainText("Unknown ticker.");
  await expect(panel.getByRole("table")).toContainText("100.00 USD");
  await expect(panel.locator("canvas")).toHaveCount(0);
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toContainText(/two common/i);
  await expect(panel).toContainText(/Stale since.*16:00 UTC.*Source offline/);
  await capture(page, info, "comparison-partial");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "stale");
  await expect(panel.getByRole("table")).toContainText("100.00 USD");
  await panel.locator("header").getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "ok");
  await expect(panel.locator("canvas").first()).toBeVisible();
});

test("CSV uses the applied pair, reports rate limits and downloads the response bytes", async ({ page }) => {
  await page.route("**/api/compare?*", route => route.fulfill({ json: pair(["ALFA", "BETA"], "1m") }));
  let calls = 0;
  const csv = `# source: Sample prices\r\n# asOf: ${at}\r\nkind,symbol,index100\r\nclose,ALFA,100\r\n`;
  await page.route("**/api/export/compare.csv?*", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("symbols")).toBe("ALFA,BETA");
    expect(params.get("range")).toBe("1m");
    if (++calls === 1) return route.fulfill({ status: 429, json: {
      ...failure, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 75 },
    } });
    return route.fulfill({ contentType: "text/csv", body: csv });
  });
  await page.goto("/?cmd=COMP%20ALFA%20BETA%201M");
  const button = page.getByRole("button", { name: "Export CSV" });
  await expect(button).toBeEnabled();
  const field = page.getByRole("textbox", { name: "First ticker" });
  await field.fill("A");
  await field.press("e");
  await field.press("Escape");
  await page.keyboard.press("?");
  await page.keyboard.press("e");
  await page.keyboard.press("Escape");
  expect(calls).toBe(0);
  await button.click();
  const alert = page.getByRole("region", { name: "Price comparison" }).getByRole("alert");
  await expect(alert).toContainText(/Rate limited.*75 s/);
  const pending = page.waitForEvent("download");
  await page.keyboard.press("e");
  const file = await pending;
  expect(file.suggestedFilename()).toBe("meridian-compare.csv");
  expect(await readFile(await file.path(), "utf8")).toBe(csv);
  await expect(alert).toHaveCount(0);
});

test("live comparison and CSV through the production proxy", async ({ page }) => {
  test.skip(!process.env.LIVE_COMPARE, "Opt in to personal Yahoo and SEC requests");
  await page.goto("/?cmd=COMP");
  const table = page.getByRole("table", { name: "Comparison metrics" });
  await expect(table).toContainText(/AAPL.*MSFT/, { timeout: 25000 });
  await expect(page.getByRole("group", { name: "Indexed price chart" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Price comparison" })).toContainText(/SEC EDGAR/);
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = await readFile(await (await pending).path(), "utf8");
  expect(csv).toMatch(/# source: .+\r\n# asOf: /);
  expect(csv).toContain("index100");
  expect(csv).toContain("Yahoo");
  expect(csv).toContain("SEC EDGAR");
});
