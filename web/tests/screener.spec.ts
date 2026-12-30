import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { snapshot } from "./screener";

const failure = {
  source: "Sample prices", asOf: "2026-03-09T16:10:00Z",
  error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 84 },
};

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

async function apply(page: Page, field: string, min: string, max: string) {
  await page.getByLabel("Filter by").selectOption(field);
  await page.getByLabel("Minimum").fill(min);
  await page.getByLabel("Maximum").fill(max);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
}

test("SCREEN exports the filtered, sorted selection with the keyboard", async ({ page }) => {
  await page.route("**/api/screener*", route => route.fulfill({ json: snapshot() }));
  const csv = "# source: Sample prices\r\n# asOf: 2026-03-09T15:40:00Z\r\nsymbol,price\r\nBETA,9.5\r\nELM,45.8\r\nALFA,100\r\n";
  await page.route("**/api/export/screener.csv?*", route => {
    expect(new URL(route.request().url()).searchParams.get("symbols")).toBe("BETA,ELM,ALFA");
    return route.fulfill({ contentType: "text/csv", body: csv });
  });
  await page.goto("/?cmd=SCREEN");
  await apply(page, "price", "", "100");
  if (await page.getByLabel("Sort by").isVisible()) await page.getByLabel("Sort by").selectOption("price");
  else await page.getByRole("button", { name: "Price", exact: true }).click();
  const button = page.getByRole("button", { name: "Export CSV" });
  await button.focus();
  const pending = page.waitForEvent("download");
  await page.keyboard.press("e");
  const file = await pending;
  expect(file.suggestedFilename()).toBe("meridian-screener.csv");
  expect(await readFile(await file.path(), "utf8")).toBe(csv);
  await apply(page, "price", "1000", "");
  await expect(button).toBeDisabled();
});

test("SCREEN filters and sorts locally, clears empty results and links to a security", async ({ page }, info) => {
  let calls = 0;
  const data = snapshot();
  for (const row of data.data.rows) {
    if ("data" in row.market) row.market.data.delay = "15 min delayed";
  }
  await page.route("**/api/screener*", route => {
    calls++;
    return route.fulfill({ json: data });
  });
  await page.route(/\/api\/(quote|bars|fundamentals|news|search)\b/, route =>
    route.fulfill({ status: 503, json: failure }));
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("/");
  const command = page.getByRole("combobox", { name: "Command" });
  await command.fill("screen");
  await command.press("Enter");
  await expect(page.locator("h1")).toHaveText("Screener");
  const panel = page.getByRole("region", { name: "Curated US stocks" });
  const tickers = panel.getByRole("rowheader").getByRole("link");
  await expect(tickers).toHaveText(["ALFA", "BETA", "CEDR", "ELM", "PINE"]);
  await expect(panel.locator("header")).toContainText(/15 min delayed.*Sample prices.*Sample filings.*15:40 UTC/);
  await expect(panel).toContainText("11 Feb 2026");
  if (info.project.name !== "desktop") {
    for (const name of ["Filter by", "Sort by"]) {
      expect((await page.getByLabel(name).boundingBox())!.height).toBeGreaterThanOrEqual(40);
    }
  }
  await capture(page, info, "screen");
  if (info.project.name === "desktop") {
    await panel.getByRole("button", { name: "P/E", exact: true }).click();
    await expect(panel.locator('[aria-sort="ascending"]')).toContainText("P/E");
    await panel.getByRole("button", { name: "P/E", exact: true }).press("Enter");
  } else {
    await page.getByLabel("Sort by").selectOption("pe");
    await page.getByRole("button", { name: "Sort descending" }).click();
  }
  await expect(tickers).toHaveText(["PINE", "CEDR", "ALFA", "ELM", "BETA"]);
  await apply(page, "pe", "", "20");
  await expect(tickers).toHaveText(["ALFA", "ELM"]);
  await expect(panel.getByRole("button", { name: /Remove.*P\/E.*20/ })).toBeVisible();
  await expect(panel.getByText("20.00×", { exact: false }).first()).toBeVisible();
  await capture(page, info, "filtered");
  await apply(page, "changePct", "-2", "0");
  await expect(tickers).toHaveText(["ALFA"]);
  await apply(page, "price", "50", "2");
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(tickers).toHaveText(["ALFA"]);
  await apply(page, "price", "101", "");
  await expect(panel).toContainText("No matches");
  await capture(page, info, "no-matches");
  await panel.getByRole("button", { name: "Clear filters" }).click();
  await expect(tickers).toHaveCount(5);
  expect(calls).toBe(1);
  await tickers.first().press("Enter");
  await expect(page).toHaveURL(/cmd=PINE$/);
});

test("320 px: g s, keyboard editing, all metrics, theme and partial coverage", async ({ page }, info) => {
  const body = snapshot();
  body.data.rows[1].facts = { ...failure, source: "Sample filings" };
  await page.route("**/api/screener*", route => route.fulfill({ json: body }));
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator("h1")).toHaveText("Screener");
  await expect(page.getByText(/Rate limited.*84 s/).first()).toBeVisible();
  const sort = page.getByLabel("Sort by");
  await sort.focus();
  await sort.press("Escape");
  await expect(sort).not.toBeFocused();
  await expect(page.locator("h1")).toHaveText("Screener");
  const field = page.getByLabel("Minimum");
  await field.fill("2");
  await field.press("Escape");
  await expect(field).not.toBeFocused();
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await page.getByRole("button", { name: "All metrics" }).click();
  const table = page.getByRole("table");
  for (const text of ["-1.20%", "34.00", "20.00", "2.40%", "-12.00%", "8.00%", "41.00", "0.60"]) {
    await expect(table.getByText(text, { exact: false }).first()).toBeVisible();
  }
  await capture(page, info, "all-320-dark");
  await apply(page, "netDebtEbitda", "0", "0.6");
  const tickers = table.getByRole("rowheader").getByRole("link");
  await expect(tickers).toHaveText(["ALFA", "PINE"]);
  await page.getByRole("button", { name: "All metrics" }).click();
  await expect(table.getByText(/0\.60×/).first()).toBeVisible();
  await page.getByRole("button", { name: /Remove.*Net debt/ }).press("Enter");
  await expect(page.getByLabel("Filter by")).toBeFocused();
  await expect(tickers).toHaveCount(5);
  await sort.selectOption("fromHigh");
  await expect(tickers.first()).toHaveText("BETA");
  await expect(table.getByText("-38.00%", { exact: false }).first()).toBeVisible();
  await page.getByText("Universe and calculations").press("Enter");
  await expect(page.getByText(/Fixed US sample: ALFA, BETA, CEDR, ELM, PINE/)).toBeVisible();
});

test("the snapshot refreshes when due and keeps filters across source recovery", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-03-09T15:40:00Z") });
  let requests = 0;
  await page.route("**/api/screener*", route => {
    const body = snapshot();
    if (++requests === 1) {
      body.expiresAt = "2026-03-09T15:42:00Z";
      body.stale = true;
      const market = body.data.rows[0].market;
      if ("data" in market) Object.assign(market, {
        stale: true, expiresAt: "2026-03-09T15:37:00Z", reason: "Price source unavailable.",
      });
      body.data.rows[3].facts = { ...failure, source: "Sample filings" };
    }
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=SCREEN");
  const panel = page.getByRole("region", { name: "Curated US stocks" });
  await expect(panel).toContainText(/ALFA.*Stale since.*15:37 UTC.*Price source unavailable/);
  await apply(page, "pe", "", "20");
  const tickers = panel.getByRole("rowheader").getByRole("link");
  await expect(tickers).toHaveText(["ALFA"]);
  await expect(panel).toContainText(/ELM.*Sample filings.*Rate limited/);
  await page.clock.fastForward(65_000);
  expect(requests).toBe(1);
  await page.clock.fastForward(60_000);
  await expect(tickers).toHaveText(["ALFA", "ELM"]);
  await expect(panel).not.toContainText("Stale since");
  expect(requests).toBe(2);
});

test("API failure, Retry, revalidation and retained last good rows", async ({ page }, info) => {
  const paths: string[] = [];
  await page.route("**/api/screener*", route => {
    paths.push(new URL(route.request().url()).search);
    if (paths.length === 1) return route.abort();
    if (paths.length === 3) return route.fulfill({ status: 429, json: failure });
    const body = snapshot();
    if (paths.length === 2) {
      const market = body.data.rows[0].market;
      if ("data" in market) Object.assign(market, {
        stale: true, refreshing: true, expiresAt: "2026-03-09T15:55:00Z", reason: "Refreshing.",
      });
      body.stale = body.refreshing = true;
    }
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=SCREEN");
  const panel = page.getByRole("region", { name: "Curated US stocks" });
  await expect(panel.getByRole("alert")).toContainText("Cannot reach");
  await capture(page, info, "offline");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "stale");
  await expect(panel).toContainText("Rate limited.");
  await expect(panel).toContainText("15:55 UTC");
  await expect(panel).not.toContainText("Refreshing.");
  await expect(panel.getByRole("rowheader").getByRole("link")).toHaveCount(5);
  await panel.locator("header").getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "ok");
  await expect(panel).not.toContainText("Stale since");
  expect(paths).toEqual(["", "", "?wait=true", ""]);
});

test("live screener through the production proxy", async ({ page }, info) => {
  test.skip(!process.env.LIVE_SCREENER, "Opt in to personal Yahoo and SEC requests");
  await page.goto("/?cmd=SCREEN");
  const table = page.getByRole("table");
  await expect(table.getByRole("rowheader").getByRole("link")).toHaveCount(10, { timeout: 25000 });
  await expect(table).toContainText("AAPL");
  await expect(page.getByRole("region", { name: "Curated US stocks" }).locator("header"))
    .toContainText(/Delayed.*Yahoo.*SEC EDGAR/);
  await apply(page, "pe", "0", "");
  await expect(table.getByRole("link", { name: "MSFT", exact: true })).toBeVisible();
  await capture(page, info, "private-live-screen");
});
