import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";
import { snapshot } from "./screener";

type Schema = components["schemas"];
const source = "Sample filings";
const asOf = "2026-03-09T15:40:00Z";
const reading = { source, asOf, expiresAt: "2030-01-01T00:00:00Z", stale: false, refreshing: false };
const forms = ["4", "8-K", "10-K", "DEF 14A", "10-Q"] as const;
const items = forms.map((form, i): Schema["Filing"] => ({
  form, filed: ["2026-03-09", "2026-03-03", "2026-02-11", "2026-01-09", "2025-11-07"][i],
  reportDate: ["2026-03-06", null, "2025-12-31", "2026-02-20", "2025-09-30"][i],
  accession: `0000000007-26-00000${i + 1}`,
  url: `https://www.sec.gov/Archives/edgar/data/7/00000000072600000${i + 1}/sample.htm`,
  readable: true,
}));
const annual = items[2];

function listing(symbol = "ALFA", form?: string | null): Schema["MarketResponse_FilingList_"] {
  return { ...reading, data: { symbol, name: "Alder Instruments", limit: 25, omitted: 0,
    items: items.filter(item => !form || item.form === form) } };
}

function documentBody(): Schema["MarketResponse_FilingDocument_"] {
  return { ...reading, data: { source, asOf, filing: annual, truncated: true, blocks: [
    { kind: "heading", text: "Item 1. Business" },
    { kind: "paragraph", text: "Alder Instruments develops precision sensors for laboratories and field research. The company operates two facilities and distributes its instruments through regional partners." },
    { kind: "heading", text: "Revenue by segment" },
    { kind: "paragraph", text: "Years ended 31 December. Figures in thousands of US dollars." },
    { kind: "table", rows: [
      ["Segment", "2025", "2024"], ["Instruments", "31,240", "29,110"],
      ["Service", "6,430", "6,105"], ["Total", "37,670", "35,215"],
    ].map((row, i) => row.map(text => ({ text, header: !i, colSpan: 1, rowSpan: 1 }))) },
    { kind: "heading", text: "Item 1A. Risk factors" },
    { kind: "paragraph", text: "Changes in the availability of specialised components may affect the timing of shipments." },
  ] } };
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

test("FILE opens a dated list, filters before reading and restores keyboard focus", async ({ page }, info) => {
  const requests: string[] = [];
  await page.route("**/api/filings/**", route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname + url.search);
    return route.fulfill({ json: listing(url.pathname.split("/").pop(), url.searchParams.get("form")) });
  });
  await page.route("**/api/filing/**", route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: documentBody() });
  });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await expect(page.getByRole("navigation")).toContainText("FILE");
  await expect(page.getByRole("region", { name: "Keyboard shortcuts" })).toContainText("g f");
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  const panel = page.getByRole("region", { name: "Recent filings" });
  await expect(panel).toContainText("AAPL");
  await page.keyboard.press("/");
  const command = page.getByRole("combobox", { name: "Command" });
  await command.fill("file alfa");
  await expect(page.getByRole("option", { name: /FILE ALFA/ })).toBeVisible();
  await command.press("Enter");
  await expect(panel).toContainText("ALFA");
  await expect(panel.locator("header")).toContainText(/Delayed.*Sample filings.*15:40 UTC/);
  await expect(panel).toContainText(/25.*newest/i);
  const list = panel.getByRole("listitem");
  await expect(list).toHaveCount(5);
  await expect(list.first()).toContainText("Form 4");
  await expect(list.nth(1)).toContainText(/8-K.*3 Mar 2026.*—/);
  await expect(list.nth(2)).toContainText(/10-K.*11 Feb 2026.*31 Dec 2025/);
  await expect(list.nth(2).getByRole("link")).toHaveAttribute("href", annual.url);
  const filter = panel.getByLabel("Form type");
  if (info.project.name !== "desktop") expect((await filter.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await filter.selectOption("DEF 14A");
  await expect(list).toHaveCount(1);
  await expect(list).toContainText("DEF 14A");
  await filter.selectOption("10-K");
  const open = panel.getByRole("button", { name: /Read 10-K/ });
  await expect(open).toBeVisible();
  expect(requests.some(path => path.startsWith("/api/filing/"))).toBe(false);
  await filter.selectOption("");
  await expect(list).toHaveCount(5);
  await open.press("Enter");
  const reader = page.getByRole("region", { name: "Filing reader" });
  const back = reader.getByRole("button", { name: "Back to filings" });
  await expect(back).toBeFocused();
  await expect(reader.getByRole("heading", { name: "Item 1. Business" })).toBeVisible();
  await expect(reader.getByRole("columnheader", { name: "2025" })).toBeVisible();
  await expect(reader.getByRole("cell", { name: "31,240" })).toBeVisible();
  await expect(reader.locator("header")).toContainText(/Sample filings.*15:40 UTC/);
  await expect(reader).toContainText(/truncated/i);
  const original = reader.getByRole("link", { name: /original/i }).first();
  await expect(original).toHaveAttribute("href", annual.url);
  await expect(original).toHaveAttribute("rel", /noreferrer/);
  expect(requests.at(-1)).toBe(`/api/filing/ALFA/${annual.accession}`);
  await capture(page, info, "filings-light");
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "filings-dark");
  await reader.getByText("Document headings", { exact: true }).press("Enter");
  await reader.getByRole("button", { name: "Item 1A. Risk factors" }).press("Enter");
  const section = reader.getByRole("heading", { name: "Item 1A. Risk factors" });
  await expect(section).toBeFocused();
  await expect(back).toBeInViewport();
  const bar = await page.locator(".command-bar").boundingBox();
  const tools = await back.boundingBox();
  expect(tools!.y).toBeGreaterThanOrEqual(bar!.height - 1);
  expect((await section.boundingBox())!.y).toBeGreaterThan(tools!.y + tools!.height);
  await back.press("Enter");
  await expect(open).toBeFocused();
  await expect(reader).toHaveCount(0);
});

test("failed, stale and truncated documents keep the list, original and safe text at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const data = listing();
  data.data.omitted = 1;
  data.data.items[0].readable = false;
  const failure = { source, asOf, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 120 } };
  await page.route("**/api/filings/**", route => route.fulfill({ json: {
    ...data, stale: true, expiresAt: "2026-03-10T10:00:00Z", reason: "Index offline.",
  } }));
  let count = 0;
  await page.route("**/api/filing/**", route => {
    if (!count++) return route.fulfill({ status: 429, json: failure });
    const body = documentBody();
    if (count > 2) return route.fulfill({ json: body });
    body.data.blocks.push({ kind: "paragraph", text: "<img src='https://invalid.test/a'><script>bad()</script>" });
    body.data.blocks.push({ kind: "table", rows: [Array.from({ length: 20 }, () =>
      ({ text: "100,000,000", header: false, colSpan: 1, rowSpan: 1 }))] });
    return route.fulfill({ json: { ...body, stale: true, reason: "Document offline.", expiresAt: asOf } });
  });
  await page.goto("/?cmd=FILE%20ALFA");
  const panel = page.getByRole("region", { name: "Recent filings" });
  await expect(panel).toContainText(/Stale since.*Index offline/);
  expect((await panel.getByLabel("Form type").boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await expect(panel).toContainText(/1.*omitted/);
  await expect(panel.getByRole("listitem").first()).toContainText(/EDGAR only/i);
  await panel.getByRole("button", { name: /Read 10-K/ }).click();
  const reader = page.getByRole("region", { name: "Filing reader" });
  await expect(reader.getByRole("alert")).toContainText(/Rate limited.*120 s/);
  await expect(reader.getByRole("link", { name: /original/i })).toHaveAttribute("href", annual.url);
  await expect(panel.getByRole("listitem")).toHaveCount(5);
  await reader.getByRole("button", { name: "Retry" }).click();
  await expect(reader).toContainText(/Stale since.*Document offline/);
  await expect(reader).toContainText("<script>bad()</script>");
  await expect(reader.locator("img,iframe,script,style")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const wide = reader.getByRole("table").last().locator("..");
  await wide.focus();
  await expect(wide).toBeFocused();
  expect(await wide.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === "auto")).toBe(true);
  await reader.getByRole("button", { name: "Retry" }).click();
  await expect(reader).toHaveAttribute("data-status", "ok");
  await expect(reader.getByRole("table")).toHaveCount(1);
  await expect(panel).toContainText("Index offline.");
  await panel.getByLabel("Form type").selectOption("4");
  await expect(reader).toHaveCount(0);
});

test("empty, missing and rate-limited listings have distinct recovery paths", async ({ page }) => {
  let attempt = 0;
  await page.route("**/api/filings/**", route => {
    if (++attempt === 1) return route.fulfill({ status: 429, json: {
      source, asOf, error: { code: "too_many_requests", message: "Rate limited.", retryAfter: 60 },
    } });
    if (attempt === 2) return route.fulfill({ json: listing("ALFA", "none") });
    return route.fulfill({ status: 404, json: {
      source, asOf, error: { code: "not_found", message: "No EDGAR coverage for NONE." },
    } });
  });
  await page.goto("/?cmd=FILE%20ALFA");
  const panel = page.getByRole("region", { name: "Recent filings" });
  await expect(panel.getByRole("alert")).toContainText("Rate limited.");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).toContainText(/No .*filings/);
  const ticker = panel.getByRole("textbox", { name: "Ticker" });
  await ticker.fill("none");
  await ticker.press("Enter");
  await expect(panel).toContainText("No EDGAR coverage for NONE.");
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
});

test("watchlist, screener and security links carry the exact ticker, including FILE", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("meridian.watchlist.v1",
    JSON.stringify([{ symbol: "FILE", addedAt: "2026-01-01T00:00:00Z" }])));
  await page.route(/\/api\/(quotes?|bars|fundamentals|news|search)\b/, route =>
    route.fulfill({ status: 503, json: { source, asOf, error: { code: "service_unavailable", message: "Offline." } } }));
  await page.route("**/api/screener*", route => route.fulfill({ json: snapshot() }));
  await page.route("**/api/filings/*", route => route.fulfill({ json: listing(new URL(route.request().url()).pathname.split("/").pop()) }));
  for (const [command, ticker] of [["WATCH", "FILE"], ["SCREEN", "ALFA"], ["BETA", "BETA"]]) {
    await page.goto(`/?cmd=${command}`);
    await page.getByRole("link", { name: `Filings for ${ticker}`, exact: true }).press("Enter");
    const panel = page.getByRole("region", { name: "Recent filings" });
    await expect(panel).toContainText(ticker);
    await expect(panel.getByRole("link", { name: ticker, exact: true }))
      .toHaveAttribute("href", `/?cmd=${ticker === "FILE" ? "%24" : ""}${ticker}`);
  }
  await page.getByRole("link", { name: "BETA", exact: true }).press("Enter");
  await expect(page.getByRole("link", { name: "Filings for BETA" })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await expect(page).toHaveURL(/cmd=FILE%20BETA$/);
  await expect(page.getByRole("region", { name: "Recent filings" })).toContainText("BETA");
});

test("live EDGAR index and reading blocks through the production proxy", async ({ page }) => {
  test.skip(!process.env.LIVE_FILINGS, "Opt in to SEC requests");
  test.setTimeout(120000);
  await page.goto("/?cmd=FILE%20AAPL");
  const panel = page.getByRole("region", { name: "Recent filings" });
  await expect(panel.getByRole("listitem").first()).toBeVisible({ timeout: 25000 });
  await expect(panel.locator("header")).toContainText(/Delayed.*SEC EDGAR/);
  for (const form of forms) {
    await panel.getByLabel("Form type").selectOption(form);
    await panel.getByRole("button", { name: `Read ${form === "4" ? "Form 4" : form}` }).first().click();
    const reader = page.getByRole("region", { name: "Filing reader" });
    await expect(reader.locator("table, h4, p").filter({ hasNotText: "Primary document only" }).first())
      .toBeVisible({ timeout: 25000 });
    await expect(reader.locator("header")).toContainText("SEC EDGAR");
    await expect(reader.locator("img,script,style,iframe")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await reader.getByRole("button", { name: "Back to filings" }).click();
  }
});
