import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../lib/api";
import { withoutNews } from "./news";

test.beforeEach(({ page }) => withoutNews(page));

type Schema = components["schemas"];
const source = "EDGAR fixture";
const asOf = "2026-02-20";
const annual = Array.from({ length: 6 }, (_, index): Schema["Statement"] => ({
  fy: 2025 - index, period: "FY", start: `${2025 - index}-01-01`, end: `${2025 - index}-12-31`,
  accession: `0000000001-${26 - index}-000001`, filed: `${2026 - index}-02-20`,
  revenue: (1200 - index) * 1e6, assets: 45e6, eps: 3.14, operatingCashFlow: 21e6,
}));
const data: Schema["CompanyFacts"] = {
  source, asOf, symbol: "TEST", cik: "0000000001", name: "Test issuer", annual,
  splitPeriodEnds: ["2021-07-19", "2024-06-30"],
  quarterly: [{ ...annual[0], start: "2025-10-01", period: "Q4", revenue: 301e6,
    eps: null, derived: ["revenue"] }],
  quote: null, valuationNote: "Quote unavailable.",
  ratios: {
    "P/E": { unit: "×", formula: "Price ÷ diluted EPS.", value: null, reason: "Requires a USD quote." },
    "Net margin": { unit: "%", formula: "Net income ÷ revenue.", value: 3.75 },
  },
};
const fixture: Schema["MarketResponse_CompanyFacts_"] = {
  data, source, asOf, stale: false, refreshing: false, expiresAt: "2030-01-01T00:00:00Z",
};

async function noPrices(page: Page) {
  await page.route(/\/api\/(quote|bars)\//, route => route.fulfill({
    status: 404, json: { source: "Test", asOf, error: { code: "not_found", message: "No prices." } },
  }));
}

async function capture(panel: Locator, path: string) {
  const clip = await panel.evaluate(async el => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  });
  await panel.page().screenshot({ path, clip, fullPage: true, animations: "disabled" });
}

test("fundamentals explain missing coverage independently of market data", async ({ page }) => {
  await page.route(/\/api\/(quote|bars)\//, route => route.abort());
  await page.goto("/?cmd=SAP.DE");
  const statements = page.getByRole("region", { name: "Financial statements" });
  await expect(statements).toHaveAttribute("data-status", "empty");
  await expect(statements).toContainText("EDGAR coverage");
  await expect(statements.locator("header")).toContainText("SEC EDGAR");
  await expect(statements.locator("time")).toHaveAttribute("datetime", /T/);
  await expect(page.getByRole("region", { name: "Quote" })).toHaveAttribute("data-status", "error");
});

test("filings work without prices; discrete quarters and formulas are keyboard and touch accessible", async ({ page, isMobile }) => {
  await noPrices(page);
  await page.route("**/api/fundamentals/TEST*", route => route.fulfill({ json: fixture }));
  await page.goto("/?cmd=TEST");
  const statements = page.getByRole("region", { name: "Financial statements" });
  const ratios = page.getByRole("region", { name: "Ratios" });
  await expect(statements.getByRole("table")).toHaveCount(3);
  await expect(statements.getByRole("table", { name: "Income statement" })).toContainText("1,200");
  await expect(statements.getByRole("table", { name: "Balance sheet" })).toContainText("45");
  await expect(statements.getByRole("table", { name: "Cash flow" })).toContainText("21");
  await expect(statements).toContainText("Stock split reported.");
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 640 });
    const clipped = await statements.locator("th, td").evaluateAll(cells =>
      cells.filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent));
    expect(clipped).toEqual([]);
    const older = statements.getByRole("button", { name: "Older" });
    const newer = statements.getByRole("button", { name: "Newer" });
    await older.press("Enter");
    await expect(statements).toContainText("FY 2020");
    await expect(newer).toBeFocused();
    await newer.press("Enter");
    await expect(statements).toContainText("FY 2025");
    await expect(older).toBeFocused();
  }
  const quarterly = statements.getByRole("button", { name: "Quarterly" });
  if (isMobile) await quarterly.tap();
  else await quarterly.press("Enter");
  await expect(quarterly).toHaveAttribute("aria-pressed", "true");
  await expect(statements).toContainText("Q4 2025");
  await expect(statements).toContainText("301");
  await expect(statements).not.toContainText("3.14");
  await expect(ratios).toContainText("FY 2025");
  await expect(ratios).toContainText("Quote unavailable.");
  await expect(ratios).toContainText("3.75%");
  const pe = ratios.getByRole("button", { name: /P\/E/ });
  if (isMobile) await pe.tap();
  else await pe.hover();
  await expect(ratios.getByRole("tooltip")).toContainText("Price ÷ diluted EPS.");
  await expect(ratios.getByRole("tooltip")).toContainText("Requires a USD quote.");
  await page.keyboard.press("Escape");
  await expect(ratios.getByRole("tooltip")).toHaveCount(0);
  await expect(page).toHaveURL(/cmd=TEST/);
  await pe.focus();
  await page.keyboard.press("Tab");
  await expect(ratios.getByRole("tooltip")).toContainText("Net income ÷ revenue.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a stale valuation price leaves statements current", async ({ page }) => {
  await noPrices(page);
  const quote = {
    source: "Quote fixture", asOf: "2026-03-01", stale: true, reason: "Price source offline.",
    expiresAt: "2026-03-02T10:00:00Z", refreshing: false,
    data: { symbol: "TEST", source: "Quote fixture", asOf: "2026-03-01", delay: "End of day",
      currency: "USD", price: 37, change: null, changePct: null },
  };
  await page.route("**/api/fundamentals/TEST*", route => route.fulfill({ json: {
    ...fixture, data: { ...data, quote, valuationNote: null, ratios: {
      "P/E": { unit: "×", formula: "Price ÷ diluted EPS.", value: 11.78 },
    } },
  } }));
  await page.goto("/?cmd=TEST");
  const statements = page.getByRole("region", { name: "Financial statements" });
  const ratios = page.getByRole("region", { name: "Ratios" });
  await expect(statements).toHaveAttribute("data-status", "ok");
  await expect(ratios).toHaveAttribute("data-status", "stale");
  await expect(ratios.getByRole("status")).toContainText("Price source offline.");
  await expect(ratios.locator("header")).toContainText("37.00 USD · End of day");
  await expect(ratios).toContainText("11.78×");
});

test("EDGAR rate limit, stale refresh and retry preserve the filing date", async ({ page }) => {
  let step = 0;
  await page.route(/\/api\/(quote|bars)\//, route => route.abort());
  await page.route("**/api/fundamentals/TEST*", route => {
    if (step === 0) return route.fulfill({ status: 429, json: {
      source, asOf, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 30 },
    } });
    const waiting = route.request().url().includes("wait=true");
    return route.fulfill({ json: step === 1
      ? { ...fixture, stale: true, expiresAt: "2026-03-01T10:00:00Z", refreshing: !waiting,
          reason: waiting ? "EDGAR unavailable." : "Refreshing." }
      : fixture });
  });
  await page.goto("/?cmd=TEST");
  const statements = page.getByRole("region", { name: "Financial statements" });
  await expect(statements.getByRole("alert")).toContainText("Rate limited. Try again in 30 s.");
  step++;
  await statements.getByRole("button", { name: "Retry" }).click();
  await expect(statements).toHaveAttribute("data-status", "stale");
  await expect(statements.getByRole("status")).toContainText("EDGAR unavailable.");
  await expect(statements.locator("header time").first()).toHaveAttribute("datetime", asOf);
  await expect(statements).toContainText("1,200");
  step++;
  await statements.getByRole("button", { name: "Retry" }).click();
  await expect(statements).toHaveAttribute("data-status", "ok");
  await expect(page.getByRole("region", { name: "Ratios" })).toHaveAttribute("data-status", "ok");
});

test("live EDGAR statements, quarterly history and all formulas", async ({ page, isMobile }, info) => {
  test.skip(!process.env.LIVE_EDGAR, "Opt in with SEC_USER_AGENT configured on the API");
  test.setTimeout(180_000);
  const errors: Error[] = [];
  page.on("pageerror", e => errors.push(e));
  const statements = page.getByRole("region", { name: "Financial statements" });
  const ratios = page.getByRole("region", { name: "Ratios" });
  const income = statements.getByRole("table", { name: "Income statement" });
  const balance = statements.getByRole("table", { name: "Balance sheet" });
  const cash = statements.getByRole("table", { name: "Cash flow" });
  async function select(name: string) {
    const button = statements.getByRole("button", { name });
    if (isMobile) await button.tap();
    else await button.press("Enter");
  }
  for (const ticker of ["AAPL", "MSFT", "KO"]) {
    const response = page.waitForResponse(res => res.url().endsWith(`/api/fundamentals/${ticker}`));
    await page.goto(`/?cmd=${ticker}`);
    const snapshot = await response;
    expect(snapshot.status(), `${ticker} fundamentals`).toBe(200);
    const facts: Schema["CompanyFacts"] = (await snapshot.json()).data;
    expect(facts.quote, `${ticker} valuation: ${facts.valuationNote ?? "quote missing"}`).toBeTruthy();
    await expect(statements).toHaveAttribute("data-status", "ok", { timeout: 25000 });
    await expect(statements.locator("header")).toContainText("SEC EDGAR");
    await expect(statements.locator("header time").first()).toHaveAttribute("datetime", facts.asOf);
    await expect(ratios.locator("header")).toContainText(facts.quote!.data.delay);
    await expect(ratios.locator("header")).toContainText(facts.quote!.source);
    await expect(ratios.locator("header time").first()).toHaveAttribute("datetime", facts.annual[0].filed);
    await expect(ratios.locator("header time").nth(1)).toHaveAttribute("datetime", facts.quote!.asOf);
    if (ticker === "MSFT") {
      await page.getByRole("button", { name: /theme/i }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    }
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 25000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(income).toBeVisible();
    await expect(balance).toBeVisible();
    await expect(cash).toBeVisible();
    expect(facts.annual.length).toBeGreaterThanOrEqual(6);
    expect(facts.quarterly.length).toBeGreaterThanOrEqual(20);
    await capture(page.locator("main"), info.outputPath(`${ticker}-annual.png`));

    for (const [label, rows] of [["Annual", facts.annual], ["Quarterly", facts.quarterly]] as const) {
      await select(label);
      await expect(statements.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "true");
      const seen: string[] = [];
      while (seen.length < rows.length) {
        const dates = await income.locator("thead time").evaluateAll(items =>
          items.map(item => item.getAttribute("datetime")!));
        expect(dates.length).toBeGreaterThan(0);
        for (const table of [balance, cash]) {
          expect(await table.locator("thead time").evaluateAll(items =>
            items.map(item => item.getAttribute("datetime")))).toEqual(dates);
        }
        seen.push(...dates);
        if (seen.length < rows.length) await select("Older");
      }
      expect(seen).toEqual(rows.map(row => row.end));
    }
    await select("Newer");
    await expect(income).not.toContainText(`${facts.quarterly.at(-1)!.period} ${facts.quarterly.at(-1)!.fy}`);
    await select("Quarterly");
    await expect(income.locator("thead time").first()).toHaveAttribute("datetime", facts.quarterly[0].end);
    await capture(statements, info.outputPath(`${ticker}-quarterly.png`));
    const buttons = ratios.getByRole("button");
    await expect(buttons).toHaveCount(13);
    expect(Object.keys(facts.ratios)).toHaveLength(13);
    for (const [index, [name, metric]] of Object.entries(facts.ratios).entries()) {
      const button = buttons.nth(index);
      await expect(button).toContainText(name);
      expect(metric.value, `${ticker} ${name}`).not.toBeNull();
      if (isMobile) await button.tap();
      else await button.hover();
      const tip = ratios.getByRole("tooltip");
      await expect(tip).toContainText(metric.formula);
      await expect(tip).toBeInViewport({ ratio: 0.99 });
      if (name === "ROIC") {
        await button.focus();
        await capture(ratios, info.outputPath(`${ticker}-formula.png`));
        await expect(tip).toContainText(metric.formula);
      }
    }
  }
  await page.goto("/?cmd=SAP.DE");
  await expect(statements).toHaveAttribute("data-status", "empty");
  await expect(statements).toContainText("No EDGAR coverage");
  await expect(page.getByRole("region", { name: "Quote" })).toContainText("EUR", { timeout: 25000 });
  await expect(page.locator("canvas").first()).toBeVisible({ timeout: 25000 });
  await page.screenshot({ path: info.outputPath("coverage.png"), fullPage: true, animations: "disabled" });
  expect(errors).toEqual([]);
});
