import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";

type Schema = components["schemas"];
const now = "2026-12-29T21:15:00Z";
const source = "Fixture prices";
const price = { source, asOf: "2026-12-29T21:00:00Z" };
const expiresAt = "2026-12-29T21:16:00Z";

function portfolio(): Schema["MarketResponse_PortfolioSnapshot_"] {
  const quote = {
    ...price, stale: false, refreshing: false, expiresAt,
    data: {
      ...price, symbol: "ALFA", name: "Alfa Example", currency: "USD",
      price: 12, change: 2, changePct: 20, delay: "Delayed · lag varies",
    },
  };
  const daily = { source: "Fixture daily", asOf: "2026-12-28" };
  return {
    source: "Local portfolio · assembled", asOf: now, expiresAt, stale: false, refreshing: false,
    data: {
      rows: [
        { symbol: "ALFA", quantity: 2.5, costBasis: 8,
          valuation: { quote, value: 30, dayChange: 5, gain: 10, gainPct: 50 } },
        { symbol: "BETA", quantity: 2, costBasis: 50, valuation: {
          quote: { ...quote, data: { ...quote.data, symbol: "BETA", name: "Beta Example",
            price: 45, change: -5, changePct: -10 } },
          value: 90, dayChange: -10, gain: -10, gainPct: -10,
        } },
        { symbol: "PORT", quantity: 3, valuation: {
          quote: { ...quote, ...daily, data: { ...quote.data, ...daily, symbol: "PORT",
            name: null, price: 20, change: 0, changePct: 0, currency: "EUR", delay: "End of day" } },
          value: 60, dayChange: 0, gain: null, gainPct: null,
        } },
      ],
      totals: [
        { currency: "USD", value: 120, dayChange: -5, dayChangePct: -4, stale: false },
        { currency: "EUR", value: 60, dayChange: 0, dayChangePct: 0, stale: false },
      ],
    },
  };
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test.use({ timezoneId: "Europe/Berlin" });

test("PORT opens setup instructions when the private file is empty", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(now));
  const body = portfolio();
  body.data = { rows: [], totals: [] };
  await page.route("**/api/portfolio*", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("/");
  const command = page.getByRole("combobox");
  await command.fill("port");
  await expect(page.getByRole("option", { name: /PORT.*Portfolio/ })).toBeVisible();
  await command.press("Enter");
  await expect(page).toHaveTitle("Portfolio · Meridian");
  const panel = page.getByRole("region", { name: "Positions" });
  await expect(panel).toHaveAttribute("data-status", "empty");
  await expect(panel).toContainText("No positions");
  await expect(panel).toContainText("config/portfolio.json");
  await expect(panel).toContainText("portfolio.example.json");
  await expect(panel).toContainText(/Local portfolio.*21:15 UTC/);
  await expect(panel.getByRole("table")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Export CSV" })).toHaveCount(0);
  await capture(page, info, "portfolio-empty");
});

test("PORT exports only through the private route and removes the control when access is off", async ({ page }) => {
  let enabled = true, calls = 0;
  await page.route("**/api/portfolio*", route => enabled ? route.fulfill({ json: portfolio() })
    : route.fulfill({ status: 503, json: { source: "Meridian web", asOf: now,
      error: { code: "not_configured", message: "Portfolio access is off." } } }));
  await page.route("**/api/export/portfolio.csv*", route => {
    calls++;
    expect(new URL(route.request().url()).search).toBe("");
    return route.fulfill({ contentType: "text/csv",
      body: `# source: ${source}\r\n# asOf: ${now}\r\nsymbol,quantity\r\nALFA,2.5\r\n` });
  });
  await page.goto("/?cmd=PORT");
  const button = page.getByRole("button", { name: "Export CSV" });
  await expect(button).toBeEnabled();
  const pending = page.waitForEvent("download");
  await page.keyboard.press("e");
  expect((await pending).suggestedFilename()).toBe("meridian-portfolio.csv");
  enabled = false;
  await page.reload();
  await expect(page.getByText("Portfolio access is off.")).toBeVisible();
  await expect(button).toHaveCount(0);
  await page.keyboard.press("e");
  expect(calls).toBe(1);
});

test("g p shows position values, dated quote sources, units and currency totals", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(now));
  await page.route("**/api/portfolio*", route => route.fulfill({ json: portfolio() }));
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page.locator("h1")).toHaveText("Portfolio");
  const panel = page.getByRole("region", { name: "Positions" });
  await expect(panel.locator("header")).toContainText(/Delayed.*end of day.*Local portfolio.*21:15 UTC/i);
  const rows = panel.locator("tbody");
  await expect(rows).toHaveCount(3);
  const alfa = rows.first();
  await expect(alfa).toContainText(/ALFA.*Alfa Example.*2\.5.*8\.00.*12\.00 USD.*30\.00.*\+5\.00.*\+20\.00%.*\+10\.00.*\+50\.00%/);
  await expect(alfa).toContainText(/Delayed · lag varies.*Fixture prices.*29 Dec 2026.*21:00 UTC/);
  await expect(rows.nth(1)).toContainText(/BETA.*90\.00.*-10\.00.*-10\.00%.*-10\.00.*-10\.00%/);
  await expect(rows.last()).toContainText(/PORT.*—.*20\.00 EUR.*60\.00.*0\.00%.*—.*End of day.*Fixture daily.*28 Dec 2026/);
  const totals = panel.locator("tfoot tr");
  await expect(totals).toHaveCount(2);
  await expect(totals.first()).toContainText(/Total.*USD.*120\.00.*-5\.00.*-4\.00%/);
  await expect(totals.last()).toContainText(/Total.*EUR.*60\.00.*0\.00.*0\.00%/);
  await expect(panel.getByRole("link", { name: "PORT" })).toHaveAttribute("href", "/?cmd=%24PORT");
  await capture(page, info, "portfolio");
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "portfolio-dark");
  await page.setViewportSize({ width: 320, height: 680 });
  await capture(page, info, "portfolio-320");
  await page.route(/\/api\/(quote|bars|fundamentals|news).*/, route => route.abort());
  await panel.getByRole("link", { name: "PORT" }).press("Enter");
  await expect(page).toHaveURL(/cmd=%24PORT$/);
  await expect(page.locator("h1")).toContainText("PORT");
});

test("partial coverage, a missing close and stale totals keep their reasons until retry", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(now));
  const body = portfolio();
  const [alfa, beta] = body.data.rows;
  if ("error" in alfa.valuation || "error" in beta.valuation) throw Error();
  const quote = alfa.valuation.quote;
  quote.stale = body.stale = body.data.totals[0].stale = true;
  quote.expiresAt = "2026-12-29T21:05:00Z";
  quote.reason = "Refresh failed.";
  beta.valuation.quote.data.change = beta.valuation.quote.data.changePct = beta.valuation.dayChange = null;
  body.data.totals[0].dayChange = body.data.totals[0].dayChangePct = null;
  body.data.rows.push({
    symbol: "VOID", quantity: 1,
    valuation: { source, asOf: now, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 80 } },
  });
  let calls = 0;
  await page.route("**/api/portfolio*", route => route.fulfill({ json: ++calls === 1 ? body : portfolio() }));
  await page.goto("/?cmd=PORT");
  const panel = page.getByRole("region", { name: "Positions" });
  await expect(panel).toContainText(/3 of 4 positions/);
  await expect(panel).toContainText(/Stale since.*21:05 UTC.*Refresh failed/);
  await expect(panel).toContainText(/Previous close unavailable/);
  await expect(panel).toContainText(/VOID.*Rate limited.*80 s/);
  await expect(panel.locator("tfoot tr").first()).toContainText(/Subtotal.*USD.*120\.00.*—/);
  await expect(panel.locator("tfoot tr").first()).toContainText("Stale");
  await expect(panel.locator("tfoot tr").last()).not.toContainText("Stale");
  await capture(page, info, "portfolio-partial");
  await panel.getByRole("button", { name: /Retry/ }).press("Enter");
  await expect(panel).not.toContainText("VOID");
  await expect(panel).not.toContainText("Stale");
  expect(calls).toBe(2);
});

test("a visible portfolio joins one refresh, marks API loss and clears removed positions", async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const requests: string[] = [];
  await page.route("**/api/portfolio*", route => {
    requests.push(new URL(route.request().url()).search);
    const body = portfolio();
    if (requests.length === 1) {
      body.refreshing = body.stale = true;
      const { valuation } = body.data.rows[0];
      if ("error" in valuation) throw Error();
      valuation.quote.refreshing = valuation.quote.stale = body.data.totals[0].stale = true;
      valuation.quote.reason = "Refreshing.";
      valuation.quote.data.name = "Previous name";
    }
    if (requests.length === 3) return route.abort();
    if (requests.length > 3) body.data = { rows: [], totals: [] };
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=PORT");
  const panel = page.getByRole("region", { name: "Positions" });
  await expect(panel).toContainText("Alfa Example");
  await expect.poll(() => requests).toEqual(["", "?wait=true"]);
  await page.clock.fastForward(61_000);
  await expect(panel).toHaveAttribute("data-status", "stale");
  await expect(panel).toContainText("Alfa Example");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "empty");
  await expect(panel).not.toContainText("ALFA");
});

test("disabled access, invalid configuration and an unpriced file have distinct states", async ({ page }) => {
  await page.clock.setFixedTime(new Date(now));
  let calls = 0;
  await page.route("**/api/portfolio*", route => {
    calls++;
    const body = portfolio();
    if (calls === 1) {
      body.data = { totals: [], rows: [{ symbol: "VOID", quantity: 1,
        valuation: { source, asOf: now, error: { code: "not_found", message: "No coverage." } } }] };
      return route.fulfill({ json: body });
    }
    const error = calls === 2 ? { code: "invalid_portfolio", message: "Invalid portfolio.json." }
      : { code: "not_configured", message: "Portfolio access is off." };
    return route.fulfill({ status: 503, json: { source, asOf: now, error } });
  });
  await page.goto("/?cmd=PORT");
  const panel = page.getByRole("region", { name: "Positions" });
  await expect(panel).toContainText(/VOID.*No coverage/);
  await expect(panel.locator("tfoot tr")).toHaveCount(0);
  await panel.getByRole("button", { name: /Retry/ }).click();
  await expect(panel).toHaveAttribute("data-status", "error");
  await expect(panel).toContainText("Invalid portfolio.json.");
  await expect(panel).not.toContainText("VOID");
  await panel.getByRole("button", { name: /Retry/ }).click();
  await expect(panel).toHaveAttribute("data-status", "empty");
  await expect(panel).toContainText("PORTFOLIO_WEB=private");
  await expect(panel).toContainText("config/portfolio.json");
});
