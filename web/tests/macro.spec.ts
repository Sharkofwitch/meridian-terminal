import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";
import { withoutMacroKey } from "./macro-config";
import { withoutNews } from "./news";

test.beforeEach(({ page }) => withoutNews(page));

type Schema = components["schemas"];
const dashboard = "**/api/macro/dashboard*";
const asOf = "2024-12-31T23:15:00Z";
const fresh = { stale: false, refreshing: false, expiresAt: "2025-01-01T05:15:00Z" };

// Historical policy changes, CPI and the 31 Dec 2024 curve: see
// api/tests/fixtures/macro/README.md. Other histories are layout fixtures.
const policy: Record<string, Record<string, number>> = {
  DFEDTARU: {
    "2020-01-01": 1.75, "2020-03-04": 1.25, "2020-03-16": 0.25, "2022-03-17": 0.5,
    "2022-05-05": 1, "2022-06-16": 1.75, "2022-07-28": 2.5, "2022-09-22": 3.25,
    "2022-11-03": 4, "2022-12-15": 4.5, "2023-02-02": 4.75, "2023-03-23": 5,
    "2023-05-04": 5.25, "2023-07-27": 5.5, "2024-09-19": 5, "2024-11-08": 4.75, "2024-12-19": 4.5,
  },
  ECBDFR: {
    "2020-01-01": -0.5, "2022-07-27": 0, "2022-09-14": 0.75, "2022-11-02": 1.5,
    "2022-12-21": 2, "2023-02-08": 2.5, "2023-03-22": 3, "2023-05-10": 3.25,
    "2023-06-21": 3.5, "2023-08-02": 3.75, "2023-09-20": 4, "2024-06-12": 3.75,
    "2024-09-18": 3.5, "2024-10-23": 3.25, "2024-12-18": 3,
  },
};
const cpiYoY = [
  2.3, // Dec 2019
  2.5, 2.3, 1.5, 0.3, 0.1, 0.6, 1, 1.3, 1.4, 1.2, 1.2, 1.4,
  1.4, 1.7, 2.6, 4.2, 5, 5.4, 5.4, 5.3, 5.4, 6.2, 6.8, 7,
  7.5, 7.9, 8.5, 8.3, 8.6, 9.1, 8.5, 8.3, 8.2, 7.7, 7.1, 6.5,
  6.4, 6, 5, 4.9, 4, 3, 3.2, 3.7, 3.7, 3.2, 3.1, 3.4,
  3.1, 3.2, 3.5, 3.4, 3.3, 3, 2.9, 2.5, 2.4, 2.6, 2.7,
];
const indicators: [string, string, number, number, Schema["MacroUnit"], Schema["Frequency"]?][] = [
  ["DFEDTARU", "Fed target · upper bound", 4.5, 0, "%"],
  ["ECBDFR", "ECB deposit rate", 3, 0, "%"],
  ["DFF", "Effective fed funds", 4.33, 0, "%"],
  ["DGS2", "US Treasury · 2Y", 4.25, 0.01, "%"],
  ["DGS10", "US Treasury · 10Y", 4.58, 0.03, "%"],
  ["T10Y2Y", "10Y − 2Y spread", 0.33, 0.02, "pp"],
  ["CPIAUCNS", "US CPI · YoY", 2.7, 0.1, "%", "monthly"],
  ["UNRATE", "US unemployment", 4.2, 0.1, "%", "monthly"],
  ["PAYEMS", "US nonfarm payrolls", 159288, 227, "k jobs", "monthly"],
  ["GDP", "US GDP · nominal, annual rate", 29374.9, 300.8, "bn USD", "quarterly"],
  ["VIXCLS", "Cboe VIX · close", 17.35, -0.05, "pts"],
  ["DEXUSEU", "EUR/USD", 1.0389, -0.0012, "USD"],
];

function fixture(): Schema["MarketResponse_MacroDashboard_"] {
  const january: Record<string, number> = {
    DFEDTARU: 29, ECBDFR: 30, CPIAUCNS: 15, PAYEMS: 10, UNRATE: 10, GDP: 30, DEXUSEU: 6,
  };
  const series = indicators.map(([id, title, value, change, unit, frequency = "daily"], index) => {
    const source = id === "ECBDFR" ? "ECB fixture" : "FRED fixture";
    const count = { daily: 1827, monthly: 60, quarterly: 20 }[frequency];
    let rate = 0;
    const points = Array.from({ length: count }, (_, i) => {
      const offset = count - i - 1;
      const day = frequency === "daily" ? Date.UTC(2024, 11, 31 - offset)
        : Date.UTC(2024, frequency === "monthly" ? 10 - offset : 6 - 3 * offset, 1);
      const t = new Date(day).toISOString().slice(0, 10);
      if (policy[id]) {
        rate = policy[id][t] ?? rate;
        return { t, v: rate };
      }
      if (id === "CPIAUCNS") return { t, v: cpiYoY[i] };
      const v = offset < 2 ? value - offset * change : value * (1 + Math.sin(i / count * 17 + index) / 8);
      return { t, v };
    });
    const stamp = { source, asOf: points.at(-1)!.t };
    const nextRelease = `2025-01-${String(january[id] ?? 2).padStart(2, "0")}`;
    return { ...fresh, ...stamp, data: {
      ...stamp, id, title, frequency, value, change, unit, points,
      previousAsOf: points.at(-2)!.t, nextRelease,
    } };
  });
  const curve = {
    ...fresh, asOf: "2024-12-31", source: "U.S. Treasury",
    data: { points: ["3M", "1Y", "2Y", "5Y", "10Y", "30Y"].map((tenor, i) =>
      ({ tenor, v: [4.37, 4.16, 4.25, 4.38, 4.58, 4.78][i] })) },
  };
  return { ...fresh, asOf, source: "Recorded curve · test series", data: { series, curve } };
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const plot = page.getByRole("img", { name: /Treasury par yield/ });
  if (await plot.count()) {
    const wrapped = await plot.locator("span").evaluateAll(labels => labels
      .filter(el => el.childElementCount === 0 && el.clientHeight > parseFloat(getComputedStyle(el).lineHeight) + 1)
      .map(el => el.textContent));
    expect(wrapped).toEqual([]);
  }
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test("dashboard and MACRO explain the missing FRED key; other panels still work", async ({ page }, info) => {
  await withoutMacroKey(page);
  await page.goto("/");
  await expect(page.getByText(/FRED_API_KEY/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Watchlist" })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("m");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Macro");
  await expect(page.getByText(/FRED_API_KEY/)).toBeVisible();
  await expect(page.locator('time[datetime="2026-01-02T12:15:00Z"]')).toBeVisible();
  await capture(page, info, "macro-config");
});

test("keyboard path from the strip to five-year histories, releases and published Treasury curve", async ({ page, isMobile }, info) => {
  await page.clock.setFixedTime(new Date(asOf));
  const data = fixture();
  await page.route(dashboard, route => route.fulfill({ json: data }));
  await page.goto("/");
  const strip = page.getByRole("region", { name: "Macro", exact: true });
  await expect(strip.locator("header")).toContainText("Delayed");
  await expect(strip).toContainText("0.33 pp");
  await expect(strip).toContainText("Cboe VIX");
  await expect(strip).toContainText("FRED fixture");
  await capture(page, info, "macro-strip");
  await strip.getByRole("link", { name: "Open macro" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Macro");
  const table = page.getByRole("table", { name: "Economic indicators" });
  for (const [, title] of indicators) {
    const row = table.getByRole("row").filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByRole("img", { name: /5 years/ })).toBeVisible();
  }
  await expect(table).toContainText("1.0389 USD");
  await expect(table).toContainText("+0.10 pp");
  await expect(table).toContainText("159,288 k jobs");
  await expect(table).toContainText("Q3 2024");
  await expect(table).toContainText("29 Jan 2025");
  await expect(table).toContainText("30 Jan 2025");
  await expect(table).toContainText("15 Jan 2025");
  const cpi = table.getByRole("row").filter({ hasText: "US CPI" });
  await expect(cpi.getByRole("img")).toHaveAccessibleName(/60 observations.*Dec 2019.*Nov 2024/);
  const curve = page.getByRole("region", { name: /Treasury yield curve/i });
  await expect(curve.locator("header")).toContainText("31 Dec 2024");
  await expect(curve.locator("header")).toContainText("End of day");
  for (const yieldValue of ["4.37%", "4.16%", "4.25%", "4.38%", "4.58%", "4.78%"]) {
    await expect(curve).toContainText(yieldValue);
  }
  const plot = curve.getByRole("img");
  await expect(plot).toBeVisible();
  // Measure the plot and dots in the same frame during the panel entrance.
  const positions = await plot.evaluate(element => {
    const box = element.getBoundingClientRect();
    return [...element.querySelectorAll("i")].map(dot => {
      const rect = dot.getBoundingClientRect();
      return { x: rect.x, y: (rect.y + rect.height / 2 - box.y) / box.height };
    });
  });
  expect(positions).toHaveLength(6);
  for (const [i, yieldValue] of [4.37, 4.16, 4.25, 4.38, 4.58, 4.78].entries()) {
    const actual = 4.8 - positions[i].y * 0.7;
    expect(actual).toBeCloseTo(yieldValue, 2);
    if (i) expect(positions[i].x).toBeGreaterThan(positions[i - 1].x);
  }
  await expect(page.getByText(/This product uses the FRED® API/)).toBeVisible();
  await capture(page, info, "macro");
  await page.getByRole("button", { name: /theme/i }).click();
  await page.setViewportSize({ width: isMobile ? 320 : 850, height: 800 });
  await capture(page, info, "macro-dark-narrow");
});

test("stale, unavailable and missing observations stay local and recover by keyboard", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(asOf));
  const good = fixture();
  const partial = structuredClone(good);
  const { series, curve } = partial.data;
  const cpi = series[6];
  if ("error" in cpi || "error" in curve) throw new Error("Missing fixture");
  Object.assign(cpi, { stale: true, expiresAt: asOf, reason: "CPI refresh failed." });
  series[7] = { id: "UNRATE", title: "US unemployment", source: "FRED fixture", asOf,
    error: { code: "too_many_requests", message: "Employment rate limited.", retryAfter: 120 } };
  cpi.data.nextRelease = null;
  cpi.data.releaseNote = "FRED calendar unavailable.";
  cpi.data.points[30].v = null;
  curve.data.points[3].v = null;
  partial.stale = true;
  let recover = false;
  let reads = 0;
  await page.route(dashboard, route => {
    reads++;
    const waiting = new URL(route.request().url()).searchParams.get("wait") === "true";
    return route.fulfill({ json: recover ? good : { ...partial, refreshing: !waiting } });
  });
  await page.goto("/?cmd=MACRO");
  const table = page.getByRole("table", { name: "Economic indicators" });
  const row = table.getByRole("row").filter({ hasText: "US CPI" });
  await expect(row).toContainText("Stale since");
  await expect(row).toContainText("CPI refresh failed.");
  await expect(row).toContainText("FRED calendar unavailable.");
  await expect(table).toContainText("Employment rate limited. Try again in 120 s.");
  await expect(table.getByRole("row").filter({ hasText: "EUR/USD" })).not.toContainText("Stale");
  const yields = page.getByRole("region", { name: /Treasury yield curve/i });
  await expect(yields).toContainText(/5Y\s*—/);
  await expect(yields.getByRole("img").locator("i")).toHaveCount(5);
  await expect(yields.locator("path")).toHaveAttribute("d", /M.*M/);
  await expect(row.locator("path")).toHaveAttribute("d", /M.*M/);
  await expect.poll(() => reads).toBe(2);
  await capture(page, info, "macro-partial");
  recover = true;
  await row.getByRole("button", { name: "Retry" }).press("Enter");
  await expect(table).not.toContainText("Employment rate limited.");
  await expect(row).not.toContainText("Stale since");
  expect(reads).toBe(3);
});

test("sparse data and a curve outage do not hide the other indicators", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date(asOf));
  const good = fixture();
  const partial = structuredClone(good);
  const [fed, ecb] = partial.data.series;
  if ("error" in fed || "error" in ecb) throw new Error("Missing fixture");
  Object.assign(fed.data, {
    points: fed.data.points.slice(-1), change: null, previousAsOf: null,
    nextRelease: null, releaseNote: "No future date published.",
  });
  ecb.data.points = [ecb.data.points[0], ecb.data.points.at(-1)!];
  ecb.data.previousAsOf = ecb.data.points[0].t;
  ecb.data.change = 3.5;
  partial.data.curve = { source: "U.S. Treasury", asOf,
    error: { code: "service_unavailable", message: "Curve unavailable." } };
  let recover = false;
  await page.route(dashboard, route => route.fulfill({ json: recover ? good : partial }));
  await page.goto("/?cmd=MACRO");
  const table = page.getByRole("table", { name: "Economic indicators" });
  const target = table.getByRole("row").filter({ hasText: "Fed target" });
  await expect(target).toContainText("No future date published.");
  await expect(target).toContainText("No prior reading");
  await expect(target).toContainText("No history");
  const sparse = table.getByRole("row").filter({ hasText: "ECB deposit" });
  await expect(sparse.getByRole("img")).toHaveAccessibleName(/2 observations/);
  await expect(sparse.locator("path")).toHaveAttribute("d", /^M[^L]*M[^L]*$/);
  await expect(sparse.locator("circle")).toHaveCount(2);
  const curve = page.getByRole("region", { name: /Treasury yield curve/i });
  await expect(curve).toHaveAttribute("data-status", "error");
  await expect(curve).toContainText("Curve unavailable.");
  await expect(table).toContainText("159,288 k jobs");
  await capture(page, info, "macro-curve-outage");
  recover = true;
  await curve.getByRole("button", { name: "Retry" }).press("Enter");
  await expect(curve.getByRole("img")).toBeVisible();
});

test("a trading weekend differs from missing daily rates and explicit gaps", async ({ page }) => {
  await page.clock.setFixedTime(new Date(asOf));
  const data = fixture();
  for (const row of data.data.series) {
    if ("error" in row || !["ECBDFR", "DGS2", "DGS10"].includes(row.data.id)) continue;
    // 27–31 Dec 2024: Friday, weekend, Monday and Tuesday.
    const [fri, sat, sun, mon, tue] = row.data.points.slice(-5);
    row.data.points = row.data.id === "DGS10"
      ? [fri, { ...sat, v: null }, { ...sun, v: null }, mon, tue]
      : [fri, mon, tue];
  }
  await page.route(dashboard, route => route.fulfill({ json: data }));
  await page.goto("/?cmd=MACRO");
  const history = (title: string) => page.getByRole("row").filter({ hasText: title }).locator("path");
  await expect(history("US Treasury · 2Y")).toHaveAttribute("d", /^M[^M]+L[^M]+L[^M]+$/);
  await expect(history("US Treasury · 10Y")).toHaveAttribute("d", /M.*M/);
  await expect(history("ECB deposit rate")).toHaveAttribute("d", /M.*M/);
});

test("the API dropping out keeps last-good values until recovery", async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  const data = fixture();
  data.expiresAt = "2024-12-31T23:15:10Z";
  let offline = false;
  await page.route(dashboard, route => offline ? route.abort() : route.fulfill({ json: data }));
  await page.goto("/?cmd=MACRO");
  const panel = page.getByRole("region", { name: "Economic indicators" });
  await expect(panel).toContainText("1.0389 USD");
  offline = true;
  await page.clock.fastForward(12_000);
  await expect(panel).toHaveAttribute("data-status", "stale");
  await expect(panel).toContainText("Cannot reach the data service.");
  await expect(panel).toContainText("1.0389 USD");
  const curve = page.getByRole("region", { name: /Treasury yield curve/i });
  await expect(curve).toHaveAttribute("data-status", "stale");
  await expect(curve).toContainText("4.37%");
  offline = false;
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toHaveAttribute("data-status", "ok");
  await expect(curve).toHaveAttribute("data-status", "ok");
});

test("configured API supplies a live macro dashboard", async ({ page }, info) => {
  test.skip(!process.env.LIVE_FRED, "Requires FRED_API_KEY on the API");
  await page.goto("/?cmd=MACRO");
  const table = page.getByRole("table", { name: "Economic indicators" });
  await expect(table).toBeVisible({ timeout: 22_000 });
  await expect(table.getByRole("img")).toHaveCount(indicators.length);
  await expect(table).not.toContainText("Stale since");
  await expect(page.getByRole("region", { name: /Treasury yield curve/i }).getByRole("img")).toBeVisible();
  await capture(page, info, "macro-live");
});
