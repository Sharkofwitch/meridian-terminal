import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { components } from "../lib/api";

type Schema = components["schemas"];
type Snapshot = Schema["Envelope_AlertSnapshot_"];
type Edit = Schema["CreateAlert"] | Schema["ManageAlert"];

const now = "2026-12-30T16:05:00Z";
const price = { kind: "price", symbol: "ALFA", direction: "atLeast", threshold: 100 } as const;
const reading = {
  value: 101.25, unit: "USD", delay: "15 min delayed", source: "Test prices", asOf: "2026-12-30T15:50:00Z",
};

function snapshot(): Snapshot {
  return {
    source: "Local alerts", asOf: now, stale: false,
    data: { rules: [], history: [], limit: 10, historyLimit: 50, intervalMinutes: 5 },
  };
}

function addEvent(body: Snapshot, id: number) {
  body.data.history.unshift({ id, rule: price, triggeredAt: now, reading });
}

async function capture(page: Page, info: TestInfo, file: string) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${file}.png`), fullPage: true, animations: "disabled" });
}

test("ALERT and g a reach the private view and keep the ticker accessible", async ({ page }) => {
  await page.route("**/api/alerts*", route => route.fulfill({ status: 503,
    json: { source: "Meridian web", asOf: now, error: {
      code: "not_configured", message: "Alert access is off. Set ALERTS_WEB=private on both services.",
    } },
  }));
  await page.goto("/?cmd=HELP");
  await expect(page.getByText("ALERT", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Keyboard shortcuts" }).getByText("g a", { exact: true })).toBeVisible();
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("a");
  await expect(page).toHaveTitle("Alerts · Meridian");
  const panel = page.getByRole("region", { name: "Alert rules" });
  await expect(panel).toContainText("ALERTS_WEB=private");
  await expect(panel.getByRole("button", { name: "Add alert" })).toHaveCount(0);
  await page.route(/\/api\/(quote|bars|fundamentals|news|search)/, route => route.abort());
  await page.keyboard.press("/");
  const command = page.getByRole("combobox", { name: "Command" });
  await command.fill("$ALERT");
  await command.press("Enter");
  await expect(page).toHaveURL(/cmd=%24ALERT$/);
  await page.keyboard.press("/");
  await command.fill("alert");
  await expect(page.getByRole("option", { name: /ALERT.*Alerts/ })).toBeVisible();
  await command.press("Enter");
  await expect(panel).toHaveAttribute("data-status", "empty");
});

test("private rules, distinct readings and history fit both themes and narrow widths", async ({ page }, info) => {
  const body = snapshot();
  body.data.rules = [
    { id: 1, rule: price, checkedAt: now, state: "met", reading, issue: null },
    { id: 2, rule: { symbol: "BETA", kind: "change", direction: "atMost", threshold: -2.5 },
      checkedAt: now, state: "watching", reading: { ...reading, unit: "%", value: -1.32 }, issue: null },
    { id: 3, rule: { symbol: "CEDR", kind: "earnings", days: 7 }, checkedAt: now, state: "met",
      reading: { ...reading, source: "Test calendar", delay: "Delayed · cached 6 h", unit: "",
        value: "2027-01-05 · Estimated" }, issue: null },
    { id: 4, rule: { symbol: "ELM", kind: "filing", form: "10-Q" }, checkedAt: now,
      state: "unavailable", issue: "Test filings: The filing list is incomplete.", reading: null },
    { id: 5, rule: { symbol: "OAK", kind: "rsi", direction: "atLeast", threshold: 55 },
      state: "paused", checkedAt: now, reading: null, issue: null },
  ];
  const earnings = body.data.rules[2];
  body.data.history.push({ id: 1, rule: earnings.rule, triggeredAt: "2026-12-30T16:00:00Z", reading: earnings.reading! });
  addEvent(body, 2);
  await page.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=ALERT");
  const rules = page.getByRole("region", { name: "Alert rules" });
  const history = page.getByRole("region", { name: "Alert history" });
  await expect(rules).toContainText("Cannot check");
  await expect(rules).toContainText("The filing list is incomplete");
  await expect(rules).toContainText("Paused");
  await expect(history).toContainText("101.25");
  await expect(history).toContainText("16:05 UTC");
  await expect(history).toContainText("15:50 UTC");
  await expect(history).toContainText("15 min delayed");
  await expect(history).toContainText("Test prices");
  await expect(history).toContainText("Estimated");
  await capture(page, info, "alerts-light");
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await capture(page, info, "alerts-dark");
  await page.setViewportSize({ width: 320, height: 640 });
  await capture(page, info, "alerts-320");
  for (const select of await rules.getByRole("combobox").all()) {
    expect((await select.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  }
});

test("management sends rule details only in the JSON body", async ({ page }) => {
  const body = snapshot();
  await page.clock.install({ time: new Date(now) });
  const edits: Edit[] = [];
  await page.route("**/api/alerts*", async route => {
    const request = route.request();
    expect(new URL(request.url()).search).toBe("");
    expect(request.headers()["x-meridian-alerts"]).toBe("1");
    if (request.method() === "POST") {
      const edit: Edit = request.postDataJSON();
      edits.push(edit);
      if (edit.action === "create") {
        body.data.rules.push({ id: edits.length, rule: edit.rule, checkedAt: null, reading: null, state: "pending", issue: null });
      } else if (edit.action === "delete") {
        body.data.rules = body.data.rules.filter(item => item.id !== edit.id);
        body.data.history = [];
      } else {
        body.data.rules.find(item => item.id === edit.id)!.state = edit.action === "pause" ? "paused" : "pending";
      }
    }
    await route.fulfill({ json: body });
  });
  await page.goto("/?cmd=ALERT");
  const panel = page.getByRole("region", { name: "Alert rules" });
  await page.getByLabel("Ticker", { exact: true }).fill("alfa");
  await page.getByLabel("Threshold", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Add alert" }).press("Enter");
  await expect(panel).toContainText("ALFA");
  await expect(panel.getByRole("textbox", { name: "Ticker" })).toBeFocused();
  await panel.getByRole("button", { name: /^Pause/ }).press("Enter");
  await expect(panel.getByRole("button", { name: /^Resume/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("button", { name: /^Pause/ })).toBeFocused();
  expect(edits).toEqual([{ action: "create", rule: price }, { action: "pause", id: 1 }, { action: "resume", id: 1 }]);
  const history = page.getByRole("region", { name: "Alert history" });
  await expect(panel).toContainText("Checking");
  Object.assign(body.data.rules[0], { state: "met", reading, checkedAt: now });
  addEvent(body, 1);
  await page.clock.fastForward(3100);
  await expect(panel).toContainText("Matched");
  await expect(history).toContainText("101.25 USD");
  const remove = panel.getByRole("button", { name: /^Delete / });
  await remove.press("Enter");
  await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  expect(edits).toHaveLength(3);
  await remove.press("Enter");
  await expect(panel).toContainText("Delete this rule and its history?");
  await panel.getByRole("button", { name: "Confirm delete" }).press("Enter");
  await expect(panel).toContainText("No rules yet");
  await expect(history).toContainText("No alerts triggered yet");
  await expect(panel.getByRole("textbox", { name: "Ticker" })).toBeFocused();
  expect(edits.slice(3)).toEqual([{ action: "delete", id: 1 }]);
  expect(page.url()).not.toContain("ALFA");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("ALFA");
});

test("the form validates each rule, sends only relevant fields and handles conflicts", async ({ page }) => {
  const body = snapshot();
  const saved: Schema["CreateAlert"][] = [];
  await page.route("**/api/alerts", route => {
    if (route.request().method() === "POST") {
      const edit: Schema["CreateAlert"] = route.request().postDataJSON();
      if (saved.length === 5) return route.fulfill({ status: 409, json: {
        error: { code: "conflict", message: "This rule already exists." }, source: body.source, asOf: now,
      } });
      saved.push(edit);
      body.data.rules.push({ id: saved.length, rule: edit.rule, checkedAt: now, reading: null,
        state: "unavailable", issue: "No reading for the current UTC day." });
    }
    return route.fulfill({ json: body });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/?cmd=ALERT");
  const rules = page.getByRole("region", { name: "Alert rules" });
  const ticker = rules.getByRole("textbox", { name: "Ticker" });
  const kind = rules.getByRole("combobox", { name: "Rule type" });
  const threshold = rules.getByRole("textbox", { name: "Threshold" });
  const submit = rules.getByRole("button", { name: "Add alert" });
  await ticker.fill("!invalid");
  await submit.click();
  await expect(rules.getByRole("alert")).toContainText("valid ticker");
  const examples: Schema["AlertRow"]["rule"][] = [
    { ...price, direction: "atMost", threshold: 1.2345 },
    { symbol: "BETA", kind: "change", direction: "atMost", threshold: -2.5 },
    { symbol: "CEDR", kind: "rsi", direction: "atLeast", threshold: 50 },
    { symbol: "ELM", kind: "filing", form: "4" },
    { symbol: "OAK", kind: "earnings", days: 30 },
  ];
  for (const [i, rule] of examples.entries()) {
    await ticker.fill(rule.symbol.toLowerCase());
    await kind.selectOption(rule.kind);
    if (rule.kind === "filing") {
      await rules.getByRole("combobox", { name: "Form" }).selectOption("4");
      await expect(threshold).toHaveCount(0);
    } else {
      const field = rule.kind === "earnings" ? rules.getByRole("textbox", { name: "Days" }) : threshold;
      await field.fill({ price: "0", change: "-101", rsi: "100.01", earnings: "2.5" }[rule.kind]);
      await submit.click();
      await expect(field).toBeFocused();
      await expect(rules.getByRole("alert")).toBeVisible();
      expect(saved).toHaveLength(i);
      if (rule.kind === "earnings") await field.fill(String(rule.days));
      else {
        await rules.getByRole("combobox", { name: "Direction" }).selectOption(rule.direction);
        await field.fill(String(rule.threshold).replace(".", ","));
      }
    }
    await submit.click();
    await expect(rules.getByRole("listitem")).toHaveCount(i + 1);
    expect(saved[i]).toEqual({ action: "create", rule });
    await expect(ticker).toHaveValue("");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await expect(rules).toContainText("Day change ≤ -2.5%");
  await expect(rules).toContainText("New Form 4 filing");
  await expect(rules).toContainText("Earnings within 30 days");
  await expect(rules.getByText("Cannot check", { exact: true })).toHaveCount(5);
  await ticker.fill("OAK");
  await submit.click();
  await expect(rules.getByRole("alert")).toHaveText("This rule already exists.");
  await expect(ticker).toHaveValue("OAK");
  await expect(rules.getByRole("listitem")).toHaveCount(5);
  await expect(page.getByRole("link", { name: /New alert activity/ })).toHaveCount(0);
});

test("new events retain threshold precision, source dates and the last usable reading", async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const body = snapshot();
  const rule = { ...price, threshold: 1.2345 };
  const fx = { ...reading, value: 1.23456 };
  body.data.rules.push({ id: 1, rule, state: "watching", checkedAt: now,
    reading: { ...reading, value: 1.2344 }, issue: null });
  await page.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=ALERT");
  const rules = page.getByRole("region", { name: "Alert rules" });
  const history = page.getByRole("region", { name: "Alert history" });
  await expect(rules).toContainText("Watching");
  Object.assign(body.data.rules[0], { state: "met", reading: fx });
  body.data.history.push({ id: 1, rule, triggeredAt: now, reading: fx });
  await page.clock.fastForward(61_000);
  await expect(history).toContainText("1.23456 USD");
  await expect(history).toContainText("Price ≥ 1.2345");
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  Object.assign(body.data.rules[0], { state: "unavailable", issue: "Test prices: The reading is stale." });
  await page.clock.fastForward(61_000);
  await expect(rules).toContainText("Cannot check");
  await expect(rules).toContainText("Last valid · 1.23456 USD");
  await expect(rules).toContainText("15:50 UTC");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("link", { name: /New alert activity/ })).toHaveCount(0);
});

test("a failed refresh disables writes and a revoked opt-in clears private readings", async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  let count = 0;
  const body = snapshot();
  body.data.rules.push({ id: 1, rule: price, checkedAt: now, reading, state: "met", issue: null });
  addEvent(body, 1);
  await page.route("**/api/alerts", route => {
    count++;
    if (count === 2) return route.abort();
    if (count === 4) return route.fulfill({ status: 503,
      json: { source: "Meridian API", asOf: now, error: {
        code: "not_configured", message: "Alert access is off.",
      } },
    });
    return route.fulfill({ json: body });
  });
  await page.goto("/?cmd=ALERT");
  const rules = page.getByRole("region", { name: "Alert rules" });
  const history = page.getByRole("region", { name: "Alert history" });
  await expect(history).toContainText("ALFA");
  await page.clock.fastForward(61_000);
  await expect(rules).toHaveAttribute("data-status", "stale");
  await expect(history).toContainText("Stale since");
  await expect(history).toContainText("ALFA");
  await expect(rules.locator(".panel-body button:enabled")).toHaveCount(0);
  await rules.getByRole("button", { name: "Retry" }).click();
  await expect(rules).toHaveAttribute("data-status", "ok");
  await expect(rules.getByRole("button", { name: /^Pause/ })).toBeEnabled();
  await page.clock.fastForward(61_000);
  await expect(rules).toHaveAttribute("data-status", "empty");
  await expect(page.locator("main")).not.toContainText("ALFA");
  await expect(page.getByRole("button", { name: /browser notifications/ })).toHaveCount(0);
});

test("an access denial hides private history even without an API error body", async ({ page }) => {
  const body = snapshot();
  addEvent(body, 1);
  await page.clock.install({ time: new Date(now) });
  let allowed = true;
  await page.route("**/api/alerts", route => allowed
    ? route.fulfill({ json: body }) : route.fulfill({ status: 403, body: "Forbidden" }));
  await page.goto("/?cmd=ALERT");
  const main = page.getByRole("main");
  await expect(main).toContainText("ALFA");
  allowed = false;
  await page.clock.fastForward(61_000);
  await expect(main).not.toContainText("ALFA");
  await expect(main.getByRole("region", { name: "Alert rules" })).toContainText(/access/i);
  await expect(main.getByRole("region", { name: "Alert history" })).toHaveCount(0);
});

test("browser messages need explicit permission, omit rule data and never replay history", async ({ page, context }) => {
  await context.addInitScript(() => {
    class LocalNotification {
      static permission = "default";
      static async requestPermission() {
        sessionStorage.setItem("prompted", "yes");
        return this.permission = "granted";
      }
      constructor(title: string, options: NotificationOptions) {
        sessionStorage.setItem("message", JSON.stringify({ title, options }));
        sessionStorage.setItem("count", String(Number(sessionStorage.getItem("count")) + 1));
      }
    }
    Object.defineProperty(window, "Notification", { value: LocalNotification });
  });
  await page.clock.install({ time: new Date(now) });
  const body = snapshot();
  addEvent(body, 1);
  await page.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=ALERT");
  const history = page.getByRole("region", { name: "Alert history" });
  const notice = page.getByRole("link", { name: /New alert activity/ });
  await expect(history).toContainText("ALFA");
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("prompted"))).toBeNull();
  const enable = page.getByRole("button", { name: "Enable browser notifications" });
  await enable.click();
  const disable = page.getByRole("button", { name: "Disable browser notifications" });
  await expect(disable).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("prompted"))).toBe("yes");
  const count = () => page.evaluate(() => Number(sessionStorage.getItem("count")));
  expect(await count()).toBe(0);
  addEvent(body, 2);
  await page.clock.fastForward(61_000);
  await expect(notice).toBeVisible();
  await expect.poll(count).toBe(1);
  const message = await page.evaluate(() => sessionStorage.getItem("message"));
  expect(message).toContain("Meridian");
  expect(message).not.toMatch(/ALFA|100|101\.25|USD|Test prices/);
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.clock.fastForward(61_000);
  await expect(notice).toHaveCount(0);
  await disable.click();
  await expect(enable).toBeVisible();
  addEvent(body, 3);
  await page.clock.fastForward(61_000);
  await expect(notice).toBeVisible();
  expect(await count()).toBe(1);
});

test("one local notification per browser across tabs", async ({ page, context }) => {
  await context.addInitScript(() => {
    class LocalNotification {
      static permission = "granted";
      constructor() {
        sessionStorage.setItem("alertCount", String(Number(sessionStorage.getItem("alertCount")) + 1));
      }
    }
    Object.defineProperty(window, "Notification", { value: LocalNotification });
  });
  const body = snapshot();
  await context.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.clock.install({ time: new Date(now) });
  await page.goto("/?cmd=ALERT");
  await page.getByRole("button", { name: "Enable browser notifications" }).click();
  const other = await context.newPage();
  await other.goto("/?cmd=ALERT");
  await expect(other.getByRole("button", { name: "Disable browser notifications" })).toBeVisible();
  addEvent(body, 1);
  await page.clock.fastForward(61_000);
  for (const tab of [page, other]) {
    await expect(tab.getByRole("link", { name: /New alert activity/ })).toBeVisible();
    await tab.evaluate(() => navigator.locks.request("meridian.alerts.notifications", () => {}));
  }
  const counts = await Promise.all([page, other].map(tab => tab.evaluate(() => Number(sessionStorage.getItem("alertCount")))));
  expect(counts[0] + counts[1]).toBe(1);
  await other.close();
});

test("permission denial and unavailable browser notifications keep in-app events", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Notification", {
      value: {
        permission: "default",
        async requestPermission() { return this.permission = "denied"; },
      },
    });
  });
  await page.clock.install({ time: new Date(now) });
  const body = snapshot();
  await page.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=ALERT");
  await page.getByRole("button", { name: "Enable browser notifications" }).click();
  await expect(page.getByText(/Browser notifications blocked/)).toBeVisible();
  addEvent(body, 1);
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("link", { name: /New alert activity/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Alert history" })).toContainText("ALFA");
});

test("a revoked permission or a failing browser stops messages without losing events", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Notification", { value: class {
      static permission = "granted";
      constructor() {
        sessionStorage.setItem("attempts", String(Number(sessionStorage.getItem("attempts")) + 1));
        throw new TypeError("Unsupported");
      }
    } });
  });
  const body = snapshot();
  await page.clock.install({ time: new Date(now) });
  await page.route("**/api/alerts", route => route.fulfill({ json: body }));
  await page.goto("/?cmd=ALERT");
  const enable = page.getByRole("button", { name: "Enable browser notifications" });
  await enable.click();
  await page.evaluate(() => Object.assign(Notification, { permission: "denied" }));
  addEvent(body, 1);
  await page.clock.fastForward(61_000);
  await expect(page.getByText(/Browser notifications blocked/)).toBeVisible();
  await page.evaluate(() => Object.assign(Notification, { permission: "granted" }));
  await page.reload();
  await enable.click();
  for (const id of [2, 3]) {
    addEvent(body, id);
    await page.clock.fastForward(61_000);
    await expect(page.getByRole("region", { name: "Alert history" }).getByRole("listitem")).toHaveCount(id);
    await expect(page.getByText(/Browser notifications unavailable/)).toBeVisible();
  }
  expect(await page.evaluate(() => Number(sessionStorage.getItem("attempts")))).toBe(1);
});

test("live price check while viewing another function on an empty private installation", async ({ page, request }) => {
  test.skip(process.env.LIVE_ALERTS !== "1", "Requires an isolated private instance and a Yahoo lookup");
  test.setTimeout(60_000);
  const initial = await request.get("/api/alerts", { headers: { "X-Meridian-Alerts": "1" } });
  expect(initial.status()).toBe(200);
  const before: Snapshot = await initial.json();
  if (before.data.rules.length || before.data.history.length) throw Error("Use an empty alert store.");

  await page.goto("/?cmd=ALERT");
  const rules = page.getByRole("region", { name: "Alert rules" });
  const history = page.getByRole("region", { name: "Alert history" });
  await rules.getByRole("textbox", { name: "Ticker" }).fill("BTC-USD");
  await rules.getByRole("textbox", { name: "Threshold" }).fill("1");
  const created = page.waitForResponse(r => r.url().endsWith("/api/alerts") && r.request().method() === "POST");
  await rules.getByRole("button", { name: "Add alert" }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  await expect(rules).toContainText("BTC-USD");
  await page.getByRole("heading", { name: "Alerts", exact: true }).click();
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(page).toHaveTitle("Help · Meridian");
  const notice = page.getByRole("link", { name: /New alert activity/ });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).not.toContainText("BTC-USD");
  await notice.click();
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(history).toContainText(/BTC-USD.*USD.*Yahoo Finance.*[Dd]elayed/);
  await expect(history.locator("li time")).toHaveCount(2);
  await page.reload();
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(notice).toHaveCount(0);
  await rules.getByRole("button", { name: "Delete BTC-USD Price ≥ 1", exact: true }).click();
  await rules.getByRole("button", { name: "Confirm delete" }).click();
  await expect(rules).toContainText("No rules yet");
  await expect(history).toContainText("No alerts triggered yet");
});
