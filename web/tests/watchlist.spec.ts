import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { components } from "../lib/api";
import { withoutMacroKey } from "./macro-config";
import { withoutNews } from "./news";

type Schema = components["schemas"];
const source = "Test provider";
const asOf = "2026-03-09T14:00:00Z";
const delay = "Delayed · lag varies";
const stamp = { source, asOf };

test.use({ timezoneId: "Europe/Berlin" });
test.beforeEach(({ page }) => withoutMacroKey(page));
test.beforeEach(({ page }) => withoutNews(page));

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

const failure = (symbol: string) => ({
  ...stamp, error: { code: "not_found", message: `No prices found for ${symbol}.` },
});
const batch = <T,>(items: T[]) => ({ data: items, source: "Meridian API", asOf, stale: false });
const batchSymbols = (url: string) =>
  new URL(url).searchParams.get("symbols")!.split(",");

async function mockMarket(page: Page, prices: Record<string, number>) {
  // Watchlist rows read through the batch endpoints.
  await page.route(/\/api\/quotes\?/, (route) =>
    route.fulfill({
      json: batch(batchSymbols(route.request().url()).map((symbol) =>
        symbol in prices ? quote(symbol, prices[symbol]) : failure(symbol))),
    }));
  await page.route(/\/api\/bars\?/, (route) =>
    route.fulfill({
      json: batch(batchSymbols(route.request().url()).map((symbol) =>
        symbol in prices ? history(symbol, prices[symbol]) : failure(symbol))),
    }));
  // The security page still reads per symbol.
  await page.route(/\/api\/quote\/([A-Z.^]+)/, (route) => {
    const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return symbol in prices
      ? route.fulfill({ json: quote(symbol, prices[symbol]) })
      : route.fulfill({ status: 404, json: failure(symbol) });
  });
  await page.route(/\/api\/bars\/([A-Z.^]+)/, (route) => {
    const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return symbol in prices
      ? route.fulfill({ json: history(symbol, prices[symbol]) })
      : route.fulfill({ status: 404, json: failure(symbol) });
  });
}

async function seedWatchlist(page: Page, symbols: string[], names?: Record<string, string>) {
  await page.addInitScript(([list, nameCache]) => {
    localStorage.setItem("meridian.watchlist.v1", JSON.stringify(
      (list as string[]).map((symbol) => ({ symbol, addedAt: "2026-12-20T10:00:00.000Z" })),
    ));
    if (nameCache) localStorage.setItem("meridian.watchlist.names.v1", JSON.stringify(nameCache));
  }, [symbols, names ?? null] as const);
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true, animations: "disabled" });
}

const rowSymbols = (page: Page) =>
  page.locator(".watch-row .watch-symbol code").allTextContents();

test("WATCH exports all fifty in order with one header and no partial download on failure", async ({ page }) => {
  const symbols = ["^GSPC", "EURUSD=X", ...Array.from({ length: 48 }, (_, n) => `TEST${n}`)];
  await seedWatchlist(page, symbols);
  await mockMarket(page, Object.fromEntries(symbols.map(symbol => [symbol, 20])));
  const csvHeader = `# source: ${source}\r\n# asOf: ${asOf}\r\nsymbol,name,source,asOf,delay\r\n`;
  let fail = true;
  const batches: string[][] = [];
  await page.route("**/api/export/watchlist.csv?*", route => {
    const batch = batchSymbols(route.request().url());
    batches.push(batch);
    if (fail && batch.includes("TEST14")) return route.abort();
    return route.fulfill({ contentType: "text/csv", body: csvHeader +
      batch.map(s => `${s},"A, B",${source},${asOf},Delayed\r\n`).join("") });
  });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toHaveCount(50);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.keyboard.press("e");
  await expect(page.getByRole("region", { name: "Watchlist" }).getByRole("alert")).toContainText(/export/i);
  expect(downloads).toBe(0);
  fail = false;
  batches.length = 0;
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("meridian-watchlist.csv");
  expect(batches).toHaveLength(5);
  expect(batches.every(batch => batch.length === 10)).toBe(true);
  expect(await readFile(await file.path(), "utf8")).toBe(
    csvHeader + symbols.map(s => `${s},"A, B",${source},${asOf},Delayed\r\n`).join(""));
  expect(downloads).toBe(1);
});

test("watchlist: add, reorder, reload, export, wipe, import, remove — by keyboard", async ({ page }, info) => {
  await mockMarket(page, { AAPL: 200, MSFT: 400, "SAP.DE": 180 });
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Watchlist");
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeDisabled();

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
  await expect(panel.locator("header")).toContainText(delay);
  const msft = page.locator(".watch-row", { hasText: "MSFT" });
  await expect(msft).toContainText("400.00");
  await expect(msft).toContainText("+10.00%");
  await expect(msft).toContainText(delay);
  await expect(msft).toContainText("Sparkline 1M closes, same source and time");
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
  await page.getByRole("button", { name: "Clear", exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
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
  const down = {
    ...stamp,
    error: { code: "service_unavailable", message: "Cannot reach the data service." },
  };
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      symbol === "STALE"
        ? { ...quote("STALE", 50), stale: true, refreshing: false, expiresAt: asOf, reason: "Source offline." }
        : recover ? quote("DOWN", 75) : down)),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      symbol === "STALE" ? history("STALE", 50) : recover ? history("DOWN", 75) : down)),
  }));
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
  await expect(downRow).toContainText(source);
  await expect(downRow.locator("time")).toHaveAttribute("datetime", asOf);
  await expect(downRow.getByRole("button", { name: "Remove DOWN from watchlist" })).toBeEnabled();
  await capture(page, info, "watchlist-stale-error");

  recover = true;
  await downRow.getByRole("button", { name: "Retry" }).first().click();
  await expect(downRow).toContainText("75.00");
  await expect(downRow).toHaveAttribute("data-status", "ok");
});

test("incomplete batches cannot shift a price onto another ticker or leave rows loading", async ({ page }) => {
  await seedWatchlist(page, ["MSFT", "AAPL"]);
  await mockMarket(page, { MSFT: 400, AAPL: 200 });
  await page.route(/\/api\/quotes\?/, route => route.fulfill({ json: batch([quote("AAPL", 200)]) }));
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row .sparkline")).toHaveCount(2);
  for (const row of await page.locator(".watch-row").all()) {
    await expect(row).toContainText("The response did not match the requested tickers.");
    await expect(row).not.toContainText("200.00");
    await expect(row.getByRole("button", { name: "Retry" })).toBeVisible();
  }
});

test("a single close explains the missing sparkline", async ({ page }) => {
  await seedWatchlist(page, ["TEST"]);
  await mockMarket(page, { TEST: 50 });
  const reading = history("TEST", 50);
  reading.data.bars = reading.data.bars.slice(-1);
  await page.route(/\/api\/bars\?/, route => route.fulfill({ json: batch([reading]) }));
  await page.goto("/?cmd=WATCH");
  const row = page.locator(".watch-row");
  await expect(row).toContainText("Only one close");
  await expect(row).not.toContainText("Sparkline 1M closes");
  await expect(row.locator("time")).toHaveAttribute("datetime", asOf);
});

test("a sparkline keeps its own delay and source when the quote fails", async ({ page }) => {
  await seedWatchlist(page, ["TEST"]);
  await mockMarket(page, { TEST: 50 });
  let historyRequests = 0;
  page.on("request", request => {
    if (request.url().includes("/api/bars?")) historyRequests++;
  });
  await page.route(/\/api\/quotes\?/, route => route.abort());
  await page.goto("/?cmd=WATCH");
  const row = page.locator(".watch-row");
  await expect(row).toContainText("Cannot reach the data service.");
  await expect(row).toContainText("Meridian web");
  await expect(row).toContainText(`Sparkline 1M closes · ${delay} · ${source}`);
  await expect(row.locator("time").last()).toHaveAttribute("datetime", asOf);
  await page.route(/\/api\/quotes\?/, route => route.fulfill({ json: batch([quote("TEST", 50)]) }));
  await row.getByRole("button", { name: "Retry" }).click();
  await expect(row).toContainText("50.00");
  expect(historyRequests).toBe(1);
});

test("quote ok but history down: reason and retry in the row, then it recovers itself", async ({ page }) => {
  let recover = false;
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      quote(symbol, symbol === "NOBARS" ? 60 : 30))),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      symbol === "NOHIST"
        ? { ...stamp, error: { code: "not_found", message: "No history found for NOHIST." } }
        : recover
          ? history("NOBARS", 60)
          : { ...stamp, error: { code: "service_unavailable", message: "History source offline." } })),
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

test("the dashboard mutes only the expired quote or history in each row", async ({ page }) => {
  const symbols = ["ALFA", "BETA", "CEDR", "PINE"];
  await seedWatchlist(page, symbols);
  const stale = { stale: true, expiresAt: asOf, reason: "Source offline." };
  await page.route(/\/api\/quotes\?/, route => route.fulfill({
    json: batch(symbols.map(symbol => ({
      ...quote(symbol, 50), ...(symbol !== "PINE" && stale),
    }))),
  }));
  await page.route(/\/api\/bars\?/, route => route.fulfill({
    json: batch(symbols.map(symbol => ({
      ...history(symbol, 50), ...(symbol === "PINE" && stale),
    }))),
  }));
  await page.goto("/");
  const rows = page.locator(".watch-row");
  await expect(rows.getByRole("img")).toHaveCount(4);
  await expect(rows.first()).toContainText("Quote · Stale since");
  await expect(rows.last()).toContainText("History · Stale since");
  for (const [index, symbol] of symbols.entries()) {
    const row = rows.nth(index);
    await expect(row.locator(".watch-spark")).toHaveCSS("filter", symbol === "PINE" ? /grayscale/ : "none");
    await expect(row.locator(".watch-price")).toHaveCSS("filter", symbol === "PINE" ? "none" : /grayscale/);
  }
});

test("stale history retries after a minute, not fifteen", async ({ page }) => {
  let recover = false;
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) => quote(symbol, 50))),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      recover
        ? history(symbol, 50)
        : {
            ...history(symbol, 50), stale: true, refreshing: false,
            expiresAt: asOf, reason: "History source offline.",
          })),
  }));
  await page.clock.install({ time: new Date("2026-01-05T14:45:00Z") });
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  await add.fill("STALE");
  await add.press("Enter");
  const row = page.locator(".watch-row", { hasText: "STALE" });
  await expect(row).toHaveAttribute("data-status", "stale");
  await expect(row).toContainText("History source offline.");
  await expect(row.getByRole("img", { name: /STALE one-month closes/ })).toBeVisible();

  // The stale sparkline is due again on the retry cadence, so a source
  // that comes back is picked up within a minute, not a quarter-hour.
  recover = true;
  await page.clock.fastForward(61_000);
  await expect(row).toHaveAttribute("data-status", "ok");
  await expect(row).not.toContainText("History source offline.");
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
  expect(await strip.evaluate(root => {
    const dot = root.querySelector(".session-now-dot")!.getBoundingClientRect();
    return [...root.querySelectorAll(".session-axis-track i")].every(label =>
      label.getBoundingClientRect().bottom <= dot.top);
  }), "The now marker must clear each hour as it crosses the axis").toBe(true);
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

test("ticker links and suggestions disambiguate a function code; EARN opens a security", async ({ page }) => {
  await mockMarket(page, { DASH: 100, EARN: 200 });
  await page.route("**/api/fundamentals/*", route => route.abort());
  await page.route("**/api/search?*", route => route.fulfill({ json: {
    ...stamp, data: { ...stamp, results: [{ symbol: "DASH", name: "Test listing" }] },
    stale: false, refreshing: false, expiresAt: "2030-01-01T00:00:00Z",
  } }));
  await seedWatchlist(page, ["DASH", "EARN"]);
  await page.goto("/?cmd=WATCH");
  await page.getByRole("link", { name: "DASH", exact: true }).press("Enter");
  const quote = page.getByRole("region", { name: "Quote" });
  await expect(quote).toContainText("100.00");
  await expect(page).toHaveTitle("DASH · Meridian");
  await page.keyboard.press("/");
  const command = page.getByRole("combobox");
  await command.fill("EARN");
  await command.press("Enter");
  await expect(quote).toContainText("200.00");
  await page.keyboard.press("/");
  await command.fill("DA");
  const option = page.getByRole("option", { name: /Test listing/ });
  await expect(option).toContainText("100.00");
  await option.click();
  await expect(quote).toContainText("100.00");
  await page.keyboard.press("/");
  await command.fill("DASH");
  await command.press("Enter");
  await expect(page.locator("h1")).toHaveText("Dashboard");
  await page.keyboard.press("/");
  await command.fill("$DASH");
  await command.press("Enter");
  await expect(quote).toContainText("100.00");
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

test("850px and 320px: controls clickable, nothing overlaps or squeezes", async ({ page }) => {
  await seedWatchlist(page, ["AAPL", "MSFT"]);
  await mockMarket(page, { AAPL: 200, MSFT: 400 });
  await page.setViewportSize({ width: 850, height: 900 });
  await page.goto("/");
  const remove = page.getByRole("button", { name: "Remove AAPL from watchlist" });
  await expect(remove).toBeVisible();
  await expect(page.locator(".watch-row").first()).toContainText("200.00");
  // The remove button is the topmost element at its centre, not the
  // Functions panel drawn over it.
  expect(await remove.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit === button || button.contains(hit);
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Figures are tabular in the rendered page, not just in the stylesheet —
  // including code/kbd, whose font shorthand would reset the inheritance.
  expect(await page.evaluate(() => [
    getComputedStyle(document.body).fontVariantNumeric,
    getComputedStyle(document.querySelector(".watch-price strong")!).fontVariantNumeric,
    getComputedStyle(document.querySelector(".watch-symbol code")!).fontVariantNumeric,
    getComputedStyle(document.querySelector("kbd")!).fontVariantNumeric,
  ])).toEqual(["tabular-nums", "tabular-nums", "tabular-nums", "tabular-nums"]);

  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.reload();
    await expect(page.locator(".watch-row").first()).toContainText("200.00");
    await expect(page.locator(".watch-row .sparkline").first()).toBeVisible();
    await expect(page.locator(".session-place").first()).toBeVisible();
    expect(await page.locator(".watch-toolbar").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const geometry = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
      };
      return {
        scrollWidth: document.documentElement.scrollWidth,
        spark: box(".watch-row .sparkline"),
        price: box(".watch-row .watch-price"),
        place: box(".session-place"),
        symbol: box(".watch-row .watch-symbol"),
      };
    });
    expect(geometry.scrollWidth, `${width}px scroll`).toBeLessThanOrEqual(width);
    // Sparkline and price share no area.
    const overlapX = Math.min(geometry.spark.right, geometry.price.right) -
      Math.max(geometry.spark.x, geometry.price.x);
    const overlapY = Math.min(geometry.spark.bottom, geometry.price.bottom) -
      Math.max(geometry.spark.y, geometry.price.y);
    expect(overlapX <= 0 || overlapY <= 0, `${width}px spark/price overlap`).toBe(true);
    // The city name is a line, not a column of single characters.
    expect(geometry.place.width, `${width}px session place width`).toBeGreaterThan(120);
    expect(geometry.place.height, `${width}px session place height`).toBeLessThan(90);
    expect(geometry.symbol.width, `${width}px symbol width`).toBeGreaterThan(100);
  }
});

test("a full or blocked storage reports failure and changes nothing", async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "meridian.watchlist.v1") {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await mockMarket(page, { AAPL: 200 });
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  await add.fill("AAPL");
  await add.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Could not save" })).toBeVisible();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
});

test("add-to-watchlist at the cap explains itself on the security page", async ({ page }) => {
  await seedWatchlist(page, Array.from({ length: 50 }, (_, i) => `T${i}`));
  await mockMarket(page, { AAPL: 200 });
  await page.route("**/api/fundamentals/AAPL*", (route) => route.fulfill({
    status: 404, json: { ...stamp, error: { code: "not_found", message: "No EDGAR coverage." } },
  }));
  await page.goto("/?cmd=AAPL");
  await page.getByRole("button", { name: "Add to watchlist" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "at most 50" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to watchlist" }))
    .toHaveAttribute("aria-pressed", "false");
});

test("50 symbols refresh in batches, never a request per row", async ({ page }) => {
  const symbols = Array.from({ length: 50 }, (_, i) => `T${i}`);
  await seedWatchlist(page, symbols);
  const counts = { quotes: 0, bars: 0, single: 0 };
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/quotes") counts.quotes++;
    else if (url.pathname === "/api/bars") counts.bars++;
    else if (/^\/api\/(quote|bars)\//.test(url.pathname)) counts.single++;
  });
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) => quote(symbol, 100))),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) => history(symbol, 100))),
  }));
  await page.clock.install({ time: new Date("2026-01-05T14:45:00Z") });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toHaveCount(50);
  await expect(page.locator(".watch-row .sparkline")).toHaveCount(50);
  expect(counts).toEqual({ quotes: 5, bars: 5, single: 0 });
  // A minute later quotes poll once more in five batches; bars wait.
  await page.clock.fastForward(61_000);
  await expect.poll(() => counts.quotes).toBe(10);
  expect(counts.bars).toBe(5);
  expect(counts.single).toBe(0);
});

test("adding a new ticker does not postpone existing quotes or refresh the new one twice", async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  await seedWatchlist(page, ["MSFT"]);
  const prices = { MSFT: 400, AAPL: 200 };
  await mockMarket(page, prices);
  const reads: string[][] = [];
  page.on("request", request => {
    if (request.url().includes("/api/quotes?")) reads.push(batchSymbols(request.url()));
  });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toContainText("400.00");
  await page.clock.fastForward(30_000);
  const add = page.getByLabel("Add ticker");
  await add.fill("AAPL");
  await add.press("Enter");
  await expect(page.locator(".watch-row").last()).toContainText("200.00");
  prices.MSFT = 410;
  await page.clock.fastForward(31_000);
  await expect(page.locator(".watch-row").first()).toContainText("410.00");
  expect(reads).toEqual([["MSFT"], ["AAPL"], ["MSFT"]]);
});

test("a longer provider cooldown defers only the affected rows", async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  await seedWatchlist(page, ["MSFT", "AAPL"]);
  await mockMarket(page, { MSFT: 400, AAPL: 200 });
  const reads: string[][] = [];
  await page.route(/\/api\/quotes\?/, route => {
    const symbols = batchSymbols(route.request().url());
    reads.push(symbols);
    return route.fulfill({ json: batch(symbols.map(symbol =>
      symbol === "MSFT" && reads.length === 1
        ? { ...stamp, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 120 } }
        : quote(symbol, symbol === "MSFT" ? 400 : 200 + reads.length))) });
  });
  await page.goto("/?cmd=WATCH");
  const rows = page.locator(".watch-row");
  await expect(rows.first()).toContainText("Rate limited. Try again in 120 s.");
  await page.clock.fastForward(61_000);
  await expect(rows.last()).toContainText("202.00");
  expect(reads[1]).toEqual(["AAPL"]);
  await page.clock.fastForward(61_000);
  await expect(rows.first()).toContainText("400.00");
  await expect(rows.first()).not.toContainText("Rate limited");
});

test("50 stale-refreshing symbols wait once per chunk, then retry on the minute", async ({ page }) => {
  const symbols = Array.from({ length: 50 }, (_, i) => `T${i}`);
  await seedWatchlist(page, symbols);
  const counts = { quotes: 0, bars: 0, single: 0 };
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/quotes") counts.quotes++;
    else if (url.pathname === "/api/bars") counts.bars++;
    else if (/^\/api\/(quote|bars)\//.test(url.pathname)) counts.single++;
  });
  let recover = false;
  const staleQuote = (symbol: string, wait: boolean) => recover
    ? quote(symbol, 100)
    : {
        ...quote(symbol, 100), stale: true, refreshing: !wait,
        expiresAt: asOf, reason: "Quote source still offline.",
      };
  const staleHistory = (symbol: string) => recover
    ? history(symbol, 100)
    : {
        ...history(symbol, 100), stale: true, refreshing: true,
        expiresAt: symbol === "T1" ? asOf : "2026-03-09T12:00:00Z",
        reason: symbol === "T1" ? "Quote source still offline." : "History refresh still running.",
      };
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      staleQuote(symbol, new URL(route.request().url()).searchParams.has("wait")))),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map(staleHistory)),
  }));
  await page.clock.install({ time: new Date("2026-01-05T14:45:00Z") });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toHaveCount(50);
  // Each stale-refreshing chunk is re-read once with wait=true: at the
  // cap that is five initial plus five follow-up requests per kind.
  await expect.poll(() => counts).toEqual({ quotes: 10, bars: 10, single: 0 });
  const first = page.locator(".watch-row").first();
  await expect(first).toHaveAttribute("data-status", "stale");
  await expect(first).toContainText("Quote source still offline.");
  await expect(first).toContainText("History refresh still running.");
  await expect(first).toContainText(/Quote · Stale since .*14:00 UTC/);
  await expect(first).toContainText(/History · Stale since .*12:00 UTC/);
  const second = page.locator(".watch-row").nth(1);
  await expect(second).toContainText("Quote and history · Stale since");
  expect((await second.innerText()).match(/Quote source still offline\./g)).toHaveLength(1);

  // Still stale after the wait: both kinds retry a minute later (the
  // bars do not wait out the quarter-hour), five batches each.
  recover = true;
  await page.clock.fastForward(61_000);
  await expect.poll(() => counts).toEqual({ quotes: 15, bars: 15, single: 0 });
  await expect(first).toHaveAttribute("data-status", "ok");
});

test("re-adding a removed symbol does not resurrect its old reading", async ({ page }) => {
  let down = false;
  await page.route(/\/api\/(quotes|bars)\?/, (route) => {
    if (down) return route.abort();
    const symbols = batchSymbols(route.request().url());
    return route.fulfill({
      json: batch(symbols.map((symbol) =>
        route.request().url().includes("/quotes")
          ? quote(symbol, 200)
          : history(symbol, 200))),
    });
  });
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  await add.fill("AAPL");
  await add.press("Enter");
  const row = page.locator(".watch-row", { hasText: "AAPL" });
  await expect(row).toContainText("200.00");
  await page.getByRole("button", { name: "Remove AAPL from watchlist" }).click();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();

  // The source is down now: the re-added row must error, not present
  // the removed reading as if it were current.
  down = true;
  await add.fill("AAPL");
  await add.press("Enter");
  await expect(row).toContainText("Cannot reach the data service.");
  await expect(row).not.toContainText("200.00");
});

test("a late batch updates retained rows only, even after re-adding a symbol", async ({ page }) => {
  await seedWatchlist(page, ["MSFT", "AAPL"]);
  await mockMarket(page, { MSFT: 400, AAPL: 200 });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/quotes\?/, async route => {
    const symbols = batchSymbols(route.request().url());
    if (symbols.length === 1) return route.abort();
    await pending;
    await route.fulfill({ json: batch([quote("MSFT", 400), quote("AAPL", 200)]) });
  });
  const first = page.waitForRequest(/\/api\/quotes\?symbols=MSFT,AAPL/);
  await page.goto("/?cmd=WATCH");
  await first;
  await page.getByRole("button", { name: "Remove MSFT from watchlist" }).press("Enter");
  const add = page.getByLabel("Add ticker");
  await add.fill("MSFT");
  await add.press("Enter");
  const row = page.locator(".watch-row", { hasText: "MSFT" });
  await expect(row).toBeVisible();
  release();
  await expect(page.locator(".watch-row", { hasText: "AAPL" })).toContainText("200.00");
  await expect(row).toContainText("Cannot reach the data service.");
  await expect(row).not.toContainText("400.00");
});

test("a clear that cannot be saved keeps its confirmation open", async ({ page }) => {
  await seedWatchlist(page, ["AAPL"]);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "meridian.watchlist.v1") {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await mockMarket(page, { AAPL: 200 });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row", { hasText: "AAPL" })).toContainText("200.00");
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Confirm clear" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not save" })).toBeVisible();
  // Nothing was cleared, so the confirmation stays for a retry instead
  // of silently resetting as if the clear had happened.
  await expect(page.getByRole("button", { name: "Confirm clear" })).toBeVisible();
  await expect(page.locator(".watch-row", { hasText: "AAPL" })).toBeVisible();
});

test("cold offline: one wording, one retry, the known name stays", async ({ page }) => {
  await seedWatchlist(page, ["AAPL"], { AAPL: "Apple Inc." });
  await page.route(/\/api\/(quotes|bars)\?/, (route) => route.abort());
  await page.goto("/?cmd=WATCH");
  const row = page.locator(".watch-row", { hasText: "AAPL" });
  await expect(row).toContainText("Apple Inc.");
  await expect(row).toContainText("Cannot reach the data service.");
  const text = await row.innerText();
  expect(text.split("Cannot reach the data service.").length - 1).toBe(1);
  expect(text).not.toContain("History unavailable");
  await expect(row.getByRole("button", { name: "Retry" })).toHaveCount(1);
});

test("a denied read never turns a saved list into a writable empty one", async ({ page }, info) => {
  await mockMarket(page, { MSFT: 400 });
  await seedWatchlist(page, ["MSFT"]);
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key.startsWith("meridian.")) throw new DOMException("blocked", "SecurityError");
      return original.call(this, key);
    };
    window.addEventListener("restore-storage", () => { Storage.prototype.getItem = original; });
  });
  await page.goto("/?cmd=WATCH");
  const panel = page.getByRole("region", { name: "Watchlist" });
  await expect(panel.getByRole("alert")).toContainText(/cannot read/i);
  await expect(panel).not.toContainText("No symbols");
  await expect(page.getByLabel("Add ticker")).toBeDisabled();
  await expect(page.getByLabel("Import watchlist JSON")).toBeDisabled();
  await capture(page, info, "blocked-storage");
  await page.evaluate(() => window.dispatchEvent(new Event("restore-storage")));
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => rowSymbols(page)).toEqual(["MSFT"]);
  await expect(page.getByLabel("Add ticker")).toBeEnabled();
});

test("invalid or unreadable files preserve the list without echoing file contents", async ({ page }, info) => {
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await mockMarket(page, { MSFT: 400, AAPL: 200 });
  await seedWatchlist(page, ["MSFT"]);
  await page.goto("/?cmd=WATCH");
  const input = page.getByLabel("Import watchlist JSON");
  const alert = page.getByRole("region", { name: "Watchlist" }).getByRole("alert");
  const upload = (text: string) =>
    input.setInputFiles({ name: "watch.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await expect(input).toBeEnabled();
  const stored = () => page.evaluate(() => localStorage.getItem("meridian.watchlist.v1"));
  const original = await stored();
  for (const [file, problem] of [
    ['["AAPL",{"toString":0}]', /valid ticker/i],
    ['["AAPL","<b>private</b>"]', /valid ticker/i],
    ['{"version":1,"__proto__":{},"entries":[]}', /unknown field/i],
    ['["AAPL",', /valid JSON/i],
    [" ".repeat(65536) + '["AAPL"]', /64 KiB/],
    [JSON.stringify(Array(51).fill("AAPL")), /at most 50/],
  ] as const) {
    await upload(file);
    await expect(alert).toContainText("Import failed, watchlist unchanged");
    await expect(alert).toContainText(problem);
    await expect(alert).not.toContainText("private");
    expect(await stored()).toBe(original);
  }
  await page.evaluate(() => {
    File.prototype.text = () => Promise.reject(new DOMException("private", "NotReadableError"));
  });
  await upload('["AAPL"]');
  await expect(alert).toContainText(/could not read/i);
  await expect(alert).not.toContainText("private");
  expect(await stored()).toBe(original);
  await expect.poll(() => rowSymbols(page)).toEqual(["MSFT"]);
  await capture(page, info, "import-failed");
  expect(errors).toEqual([]);
});

test("a slow file read cannot replace a newer watchlist edit", async ({ page }) => {
  await mockMarket(page, { AAPL: 200, MSFT: 400 });
  await page.goto("/?cmd=WATCH");
  const add = page.getByLabel("Add ticker");
  await expect(add).toBeEnabled();
  await page.evaluate(() => {
    File.prototype.text = () => new Promise(resolve => {
      window.addEventListener("finish-read", () => resolve('["MSFT"]'), { once: true });
    });
  });
  await page.getByLabel("Import watchlist JSON").setInputFiles({
    name: "watch.json", mimeType: "application/json", buffer: Buffer.from('["MSFT"]'),
  });
  await add.fill("AAPL");
  await add.press("Enter");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-read")));
  await expect(page.getByRole("region", { name: "Watchlist" }).getByRole("alert")).toContainText(/changed/i);
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL"]);
  await page.reload();
  await expect.poll(() => rowSymbols(page)).toEqual(["AAPL"]);
});

test("storage corruption is distinct from an empty watchlist", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("meridian.watchlist.v1", "{invalid"));
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Watchlist" }).getByRole("alert")).toContainText(/invalid/i);
  await expect(page.getByLabel("Add ticker")).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem("meridian.watchlist.v1"))).toBe("{invalid");
});

test("a throwing localStorage getter renders designed states", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("blocked", "SecurityError"); },
    });
  });
  await mockMarket(page, { AAPL: 200 });
  await page.route("**/api/fundamentals/AAPL*", route => route.abort());
  await page.goto("/?cmd=AAPL");
  await expect(page.getByRole("region", { name: "Quote" })).toContainText("200.00");
  await expect(page.getByRole("button", { name: /Watchlist unavailable/ })).toBeDisabled();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  await expect(page.getByRole("region", { name: "Sessions" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Watchlist" }).getByRole("alert")).toContainText(/cannot read/i);
});

test("clear and remove prune the name cache to current symbols", async ({ page }) => {
  await seedWatchlist(page, ["AAPL", "MSFT"], { AAPL: "Apple Inc.", MSFT: "Microsoft", OLD: "Gone" });
  await mockMarket(page, { AAPL: 200, MSFT: 400 });
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toHaveCount(2);
  const names = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("meridian.watchlist.names.v1") ?? "null"));
  await expect.poll(names).toEqual({ AAPL: "AAPL instrument", MSFT: "MSFT instrument" });
  await page.getByRole("button", { name: "Remove MSFT from watchlist" }).click();
  await expect.poll(names).toEqual({ AAPL: "AAPL instrument" });
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Confirm clear" }).click();
  await expect(page.getByText(/No symbols are saved yet/)).toBeVisible();
  await expect.poll(names).toEqual({});
});

test("50 offline rows announce one summary, not fifty alerts", async ({ page }) => {
  await seedWatchlist(page, Array.from({ length: 50 }, (_, i) => `T${i}`));
  await page.route(/\/api\/(quotes|bars)\?/, (route) => route.abort());
  await page.goto("/?cmd=WATCH");
  await expect(page.locator(".watch-row")).toHaveCount(50);
  await expect(page.locator(".watch-row").first()).toContainText("Cannot reach the data service.");
  const panel = page.getByRole("region", { name: "Watchlist" });
  await expect(panel.getByRole("alert")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText("50");
  await expect(panel.locator(".watch-list [role='alert'], .watch-list [role='status']")).toHaveCount(0);
});

test("unknown ticker and history-only failure announce in the summary", async ({ page }) => {
  await seedWatchlist(page, ["AAPL", "NOPE"]);
  await page.route(/\/api\/quotes\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) =>
      symbol === "AAPL" ? quote(symbol, 200) : failure(symbol))),
  }));
  await page.route(/\/api\/bars\?/, (route) => route.fulfill({
    json: batch(batchSymbols(route.request().url()).map((symbol) => failure(symbol))),
  }));
  await page.goto("/?cmd=WATCH");
  const panel = page.getByRole("region", { name: "Watchlist" });
  // AAPL's quote loaded but its history failed; NOPE failed outright.
  await expect(panel.getByRole("alert")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText("2 of 2 rows could not load fully");
});
