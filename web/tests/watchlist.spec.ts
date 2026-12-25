import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { components } from "../lib/api";

type Schema = components["schemas"];
const source = "Test provider";
const asOf = "2026-03-09T14:00:00Z";
const delay = "Delayed · lag varies";
const stamp = { source, asOf };

test.use({ timezoneId: "Europe/Berlin" });

function quote(symbol: string, price: number): Schema["MarketResponse_Quote_"] {
  return {
    ...stamp,
    data: {
      ...stamp, symbol, name: `${symbol} instrument`, currency: "USD", delay,
      price, change: price / 10, changePct: 10,
    },
    expiresAt: "2030-01-01T00:00:00Z", stale: false, refreshing: false,
  };
}

function history(symbol: string, base: number): Schema["MarketResponse_History_"] {
  return {
    ...stamp,
    data: {
      ...stamp, symbol, name: `${symbol} instrument`, currency: "USD", delay,
      interval: "1d", adjustment: "Split and dividend adjusted", omitted: 0,
      bars: Array.from({ length: 22 }, (_, i) => ({
        symbol, t: new Date(Date.UTC(2026, 1, i + 9)).toISOString().slice(0, 10),
        o: base + i, h: base + i + 1, l: base + i - 1, c: base + i, v: 100 + i,
      })),
      priorCloses: [],
    },
    expiresAt: "2030-01-01T00:00:00Z", stale: false, refreshing: false,
  };
}

async function mockMarket(page: Page, prices: Record<string, number>) {
  await page.route(/\/api\/quote\/([A-Z.^]+)/, (route) => {
    const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return symbol in prices
      ? route.fulfill({ json: quote(symbol, prices[symbol]) })
      : route.fulfill({ status: 404, json: { ...stamp, error: { code: "not_found", message: `No prices found for ${symbol}.` } } });
  });
  await page.route(/\/api\/bars\/([A-Z.^]+)/, (route) => {
    const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return symbol in prices
      ? route.fulfill({ json: history(symbol, prices[symbol]) })
      : route.fulfill({ status: 404, json: { ...stamp, error: { code: "not_found", message: `No prices found for ${symbol}.` } } });
  });
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true, animations: "disabled" });
}

const rowSymbols = (page: Page) =>
  page.locator(".watch-row .watch-symbol code").allTextContents();

test("watchlist: add, reorder, reload, export, wipe, import, remove — by keyboard", async ({ page }, info) => {
  await mockMarket(page, { AAPL: 200, MSFT: 400, "SAP.DE": 180 });
  await page.goto("/");
  await expect(page.getByText(/API connected/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Watchlist");
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();

  const add = page.getByLabel("Add ticker");
  for (const symbol of ["MSFT", "AAPL", "SAP.DE"]) {
    await add.focus();
    await page.keyboard.type(symbol);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: `${symbol} added` })).toBeVisible();
  }
  await expect.poll(() => rowSymbols(page)).toEqual(["MSFT", "AAPL", "SAP.DE"]);

  const panel = page.getByRole("region", { name: "Watchlist" });
  await expect(panel).toContainText("This browser · local storage");
  const msft = page.locator(".watch-row", { hasText: "MSFT" });
  await expect(msft).toContainText("400.00");
  await expect(msft).toContainText("+10.00%");
  await expect(msft).toContainText(delay);
  await expect(msft).toContainText("Sparkline 1M closes, same reading");
  await expect(msft).toContainText(source);
  await expect(msft.getByRole("img", { name: /MSFT one-month closes, 22 bars/ })).toBeVisible();
  await capture(page, info, "watchlist");

  // Duplicate and invalid input are explained, list unchanged.
  await add.focus();
  await page.keyboard.type("aapl");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "already on the watchlist" })).toBeVisible();
  await add.fill("not a ticker!");
  await add.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Enter a ticker" })).toBeVisible();
  await expect.poll(() => rowSymbols(page)).toEqual(["MSFT", "AAPL", "SAP.DE"]);

  // Reorder by keyboard; focus stays inside the moved row.
  const moveUp = page.getByRole("button", { name: "Move AAPL up" });
  await moveUp.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT", "SAP.DE"]);
  // At the edge the pressed button disables; focus hands over, not lost.
  await expect(page.getByRole("button", { name: "Move AAPL up" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move AAPL down" })).toBeFocused();

  // Reload: order survives in local storage.
  await page.reload();
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT", "SAP.DE"]);
  await expect(page.locator(".watch-row", { hasText: "AAPL" })).toContainText("200.00");

  // Export, wipe, import: the JSON roundtrip restores the exact order.
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("meridian-watchlist.json");
  const exported = await readFile((await download.path())!, "utf8");
  expect(JSON.parse(exported).entries.map((entry: { symbol: string }) => entry.symbol))
    .toEqual(["AAPL", "MSFT", "SAP.DE"]);

  // Cancelling the clear hands focus back to the add field, not the body.
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(add).toBeFocused();
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT", "SAP.DE"]);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Confirm clear" }).click();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();

  await page.getByLabel("Import watchlist JSON").setInputFiles({
    name: "meridian-watchlist.json", mimeType: "application/json", buffer: Buffer.from(exported),
  });
  await expect(page.getByRole("status").filter({ hasText: "Imported 3 symbols" })).toBeVisible();
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT", "SAP.DE"]);

  // A bad import file changes nothing.
  await page.getByLabel("Import watchlist JSON").setInputFiles({
    name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"version":2,"entries":[]}'),
  });
  await expect(page.getByRole("alert").filter({ hasText: "Import failed, watchlist unchanged" })).toBeVisible();
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT", "SAP.DE"]);

  // Remove by keyboard; dashboard shows the same list and the session strip.
  await page.getByRole("button", { name: "Remove SAP.DE from watchlist" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT"]);
  await page.keyboard.press("Escape"); // leave the add field, back to g-navigation
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL", "MSFT"]);
  await expect(page.getByRole("region", { name: "Sessions" })).toBeVisible();
  await capture(page, info, "dashboard-watchlist");
});

test("stale rows mute with a reason; a dead source errors per row and recovers", async ({ page }, info) => {
  let recover = false;
  await page.route("**/api/quote/STALE*", (route) => route.fulfill({
    json: {
      ...quote("STALE", 50), stale: true, refreshing: false,
      expiresAt: asOf, reason: "Source offline.",
    },
  }));
  await page.route("**/api/bars/STALE*", (route) => route.fulfill({ json: history("STALE", 50) }));
  await page.route("**/api/quote/DOWN*", (route) => recover
    ? route.fulfill({ json: quote("DOWN", 75) })
    : route.fulfill({
        status: 503,
        json: { ...stamp, error: { code: "service_unavailable", message: "Cannot reach the data service." } },
      }));
  await page.route("**/api/bars/DOWN*", (route) => recover
    ? route.fulfill({ json: history("DOWN", 75) })
    : route.abort());
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  for (const symbol of ["STALE", "DOWN"]) {
    await add.fill(symbol);
    await add.press("Enter");
  }
  const staleRow = page.locator(".watch-row", { hasText: "STALE" });
  await expect(staleRow).toHaveAttribute("data-status", "stale");
  await expect(staleRow).toContainText("Stale since");
  await expect(staleRow).toContainText("Source offline.");
  await expect(staleRow).toContainText("50.00");
  const downRow = page.locator(".watch-row", { hasText: "DOWN" });
  await expect(downRow).toContainText("Cannot reach the data service.");
  await expect(downRow.getByRole("button", { name: "Remove DOWN from watchlist" })).toBeEnabled();
  await capture(page, info, "watchlist-stale-error");

  recover = true;
  await downRow.getByRole("button", { name: "Retry" }).first().click();
  await expect(downRow).toContainText("75.00");
  await expect(downRow).toHaveAttribute("data-status", "ok");
});

test("quote ok but history down: reason and retry in the row, then it recovers itself", async ({ page }) => {
  let recover = false;
  await page.route("**/api/quote/NOBARS*", (route) => route.fulfill({ json: quote("NOBARS", 60) }));
  await page.route("**/api/bars/NOBARS*", (route) => recover
    ? route.fulfill({ json: history("NOBARS", 60) })
    : route.fulfill({
        status: 503,
        json: { ...stamp, error: { code: "service_unavailable", message: "History source offline." } },
      }));
  await page.route("**/api/quote/NOHIST*", (route) => route.fulfill({ json: quote("NOHIST", 30) }));
  await page.route("**/api/bars/NOHIST*", (route) => route.fulfill({
    status: 404,
    json: { ...stamp, error: { code: "not_found", message: "No history found for NOHIST." } },
  }));
  await page.clock.install({ time: new Date("2026-01-05T14:45:00Z") });
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  for (const symbol of ["NOBARS", "NOHIST"]) {
    await add.fill(symbol);
    await add.press("Enter");
  }
  // The price stands; the dead history names its reason and offers Retry.
  const noBars = page.locator(".watch-row", { hasText: "NOBARS" });
  await expect(noBars).toContainText("60.00");
  await expect(noBars).toContainText("History unavailable");
  await expect(noBars).toContainText("History source offline.");
  await expect(noBars.getByRole("button", { name: "Retry" })).toBeVisible();
  // Empty history names its reason too, without a retry that cannot help.
  const noHist = page.locator(".watch-row", { hasText: "NOHIST" });
  await expect(noHist).toContainText("30.00");
  await expect(noHist).toContainText("No history found for NOHIST.");
  await expect(noHist.getByRole("button", { name: "Retry" })).toHaveCount(0);

  // A refresh is scheduled even without pressing Retry.
  recover = true;
  await page.clock.fastForward(61_000);
  await expect(noBars.getByRole("img", { name: /NOBARS one-month closes/ })).toBeVisible();
  await expect(noBars).not.toContainText("History unavailable");
});

test("session strip: open sessions in sage, one red now-dot, honest limits", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date("2026-01-05T14:45:00Z")); // Mon 15:45 Berlin
  await page.goto("/");
  const strip = page.getByRole("region", { name: "Sessions" });
  await expect(strip).toContainText("Regular hours · Mon–Fri");
  await expect(strip).toContainText("holidays and early closes not included");
  await expect(strip).toContainText("now 15:45");
  for (const [city, status] of [
    ["Tokyo", "Closed"],
    ["Frankfurt", "Open"],
    ["London", "Open"],
    ["New York", "Open"],
  ] as const) {
    const row = strip.locator(".session-row", { hasText: city });
    await expect(row).toHaveAttribute("data-status", status.toLowerCase());
    await expect(row.locator(".session-pill")).toHaveText(status);
  }
  await expect(strip.locator(".session-row", { hasText: "Tokyo" }))
    .toContainText("09:00–11:30, 12:30–15:30");
  await expect(strip.locator(".session-row", { hasText: "Frankfurt" }))
    .toContainText("closes 17:30 Frankfurt time");
  await expect(strip.locator(".session-now-dot")).toHaveCount(1);
  // The now-dot is the only red point in the view: the brand dot yields,
  // and the per-row now-lines are muted, not signal red.
  expect(await page.evaluate(() =>
    getComputedStyle(document.querySelector(".brand")!, "::after").display)).toBe("none");
  const colours = await strip.evaluate((root) => {
    const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : "");
    const dot = bg(root.querySelector(".session-now-dot"));
    const lines = [...root.querySelectorAll(".session-now-line")].map(bg);
    const muted = getComputedStyle(root.querySelector(".session-place span")!).color;
    const segment = (city: string) => bg(
      [...root.querySelectorAll(".session-row")]
        .find((row) => row.textContent?.includes(city))
        ?.querySelector(".session-band i") ?? null,
    );
    const signalCount = [...root.querySelectorAll("*")].filter((el) => bg(el) === dot).length;
    return { dot, lines, muted, signalCount, tokyo: segment("Tokyo"), frankfurt: segment("Frankfurt") };
  });
  expect(colours.signalCount).toBe(1);
  expect(colours.lines).toHaveLength(4);
  expect(colours.lines.every((line) => line === colours.muted)).toBe(true);
  // Closed sessions mute their band segments toward ink-muted; open stays sage.
  expect(colours.tokyo).toBe(colours.muted);
  expect(colours.frankfurt).not.toBe(colours.muted);
  // The screen-reader summary is not a live region: no per-minute announcements.
  await expect(strip.locator(".sr-only")).not.toHaveAttribute("role", "status");
  await expect(strip.getByRole("status")).toHaveCount(0);
  await capture(page, info, "dashboard-sessions");

  // Saturday: every session is at the weekend, next opens are Monday.
  await page.clock.setFixedTime(new Date("2026-01-03T15:00:00Z"));
  await page.reload();
  for (const row of await strip.locator(".session-row").all()) {
    await expect(row).toHaveAttribute("data-status", "weekend");
  }
  await expect(strip.locator(".session-row", { hasText: "New York" }))
    .toContainText("opens Mon 5 Jan, 09:30 New York time");
  // Weekend bands mute toward ink-muted: segments where the viewer's day
  // has any, and the band track itself in every row.
  const weekend = await strip.evaluate((root) => ({
    muted: getComputedStyle(root.querySelector(".session-place span")!).color,
    line: getComputedStyle(root.querySelectorAll(".session-row")[1]).borderTopColor,
    segments: [...root.querySelectorAll(".session-band i")]
      .map((el) => getComputedStyle(el).backgroundColor),
    tracks: [...root.querySelectorAll(".session-band")]
      .map((el) => getComputedStyle(el).backgroundColor),
  }));
  expect(weekend.segments.every((segment) => segment === weekend.muted)).toBe(true);
  expect(weekend.tracks).toHaveLength(4);
  expect(weekend.tracks.every((track) => track === weekend.line)).toBe(true);
});

test("a security can join and leave the watchlist from its own page", async ({ page }) => {
  await mockMarket(page, { AAPL: 200 });
  await page.route("**/api/fundamentals/AAPL*", (route) => route.fulfill({
    status: 404, json: { ...stamp, error: { code: "not_found", message: "No EDGAR coverage." } },
  }));
  await page.goto("/?cmd=AAPL");
  const toggle = page.getByRole("button", { name: "Add to watchlist" });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "On watchlist — remove" }))
    .toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL"]);
  await page.goto("/?cmd=AAPL");
  await page.getByRole("button", { name: "On watchlist — remove" }).click();
  await expect(page.getByRole("button", { name: "Add to watchlist" })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
});
