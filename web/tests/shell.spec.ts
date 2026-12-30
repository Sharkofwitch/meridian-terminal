import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { withoutMacroKey } from "./macro-config";
import { withoutNews } from "./news";

test.beforeEach(({ page }) => withoutMacroKey(page));
test.beforeEach(({ page }) => withoutNews(page));

async function checkTheme(page: Page, theme: "light" | "dark") {
  const design = await readFile("../docs/design.md", "utf8");
  const tokens = design.split("```css")[1].split("```")[0].split("}");
  const values = [...tokens[theme === "light" ? 0 : 1].matchAll(/(--[\w-]+):\s*([^;]+);/g)];
  expect(values.length).toBeGreaterThan(0);
  const mismatches = await page.evaluate(
    (entries) => {
      const probe = document.body.appendChild(document.createElement("span"));
      const color = (value: string) => {
        probe.style.color = value;
        return getComputedStyle(probe).color;
      };
      const result = entries.filter(([name, value]) => color(`var(${name})`) !== color(value));
      probe.remove();
      return result;
    },
    values.map(([, name, value]) => [name, value]),
  );
  expect(mismatches).toEqual([]);
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true, animations: "disabled" });
}

test("shell, themes, local health and recovery", async ({ page, request }, info) => {
  for (const [path, source] of [
    ["/health", "Meridian web"],
    ["/api/health", "Meridian API"],
  ]) {
    const response = await request.get(path);
    expect(response.ok()).toBe(true);
    const value = await response.json();
    expect(value).toMatchObject({ data: { status: "ok" }, source, stale: false });
    expect(new Date(value.asOf).toISOString()).toBeTruthy();
  }
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Macro", exact: true })).toHaveAttribute("data-status", "empty");
  await expect(page.getByText("API reachable", { exact: false })).toBeVisible();
  await checkTheme(page, "light");
  await capture(page, info, "dashboard");
  await page.getByRole("button", { name: /theme/i }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await checkTheme(page, "dark");
  await capture(page, info, "dashboard-dark");
  await page.getByRole("button", { name: /theme/i }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  await page.route("**/api/health", (route) => route.abort());
  await page.reload();
  const retryHealth = page.getByRole("contentinfo").getByRole("button", { name: "Retry" });
  await expect(retryHealth).toBeVisible();
  await capture(page, info, "service-error");
  await page.unroute("**/api/health");
  await retryHealth.click();
  await expect(page.getByText(/API reachable/)).toBeVisible();
});

test("command bar, keyboard navigation and real empty states", async ({ page }, info) => {
  await page.route("**/api/search?*", (route) => route.fulfill({ json: {
    source: "Test listings", asOf: "2026-03-09T14:00:00Z", data: { results: [] },
    stale: false, refreshing: false, expiresAt: "2030-01-01T00:00:00Z",
  } }));
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  const command = page.getByRole("combobox", { name: /command/i });
  await page.keyboard.press("/");
  await expect(command).toBeFocused();
  await command.fill("hel");
  await expect(page.getByRole("option", { name: /HELP/i })).toBeVisible();
  await capture(page, info, "commands");
  await command.press("ArrowDown");
  await command.press("Enter");
  await expect(page.getByRole("heading", { name: /Help/i }).first()).toBeVisible();
  await capture(page, info, "help");
  await page.keyboard.press("Control+k");
  await expect(command).toBeFocused();
  await command.press("Escape");
  await expect(command).not.toBeFocused();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture(page, info, "shortcuts");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  for (const [key, title] of [
    ["w", "Watchlist"],
    ["m", "Macro"],
    ["n", "Headlines"],
    ["h", "Help"],
    ["d", "Dashboard"],
  ]) {
    await page.keyboard.press("g");
    await page.keyboard.press(key);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  }
  for (const [input, title] of [
    ["MACRO", "Macro"],
    ["news nvda", "NVDA"],
    ["zz ?!", "Not found"],
  ]) {
    await page.keyboard.press("/");
    await command.fill(input);
    await command.press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
    await expect(page.locator("main time").first()).toBeVisible();
    await capture(page, info, title.replace(" ", "-"));
  }
});

test("HELP covers the working commands and the shortcut sheet starts at the top", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/?cmd=HELP");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  await expect(page).toHaveTitle("Help · Meridian");
  const directory = page.getByRole("navigation", { name: "Functions" });
  for (const command of ["DASH", "WATCH", "PORT", "SCREEN", "CAL", "MACRO", "NEWS", "NEWS NVDA", "HELP", "AAPL", "$DASH"]) {
    await expect(directory.getByText(command, { exact: true })).toBeVisible();
  }
  await expect(directory).toContainText("Calendar");
  const keys = page.getByRole("region", { name: "Keyboard shortcuts" });
  for (const key of ["Ctrl+K", "⌘", "1D", "MAX", "Home", "End", "Tab", "Esc", "g h", "g n", "g s", "g c", "g p"]) {
    await expect(keys).toContainText(key);
  }
  const keyList = await keys.locator("dl").innerText();
  const opener = directory.getByRole("link", { name: /WATCH/ });
  await opener.focus();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();
  expect(await sheet.locator("dl").innerText()).toBe(keyList);
  await page.screenshot({ path: info.outputPath("shortcuts-320.png"), animations: "disabled" });
  await page.keyboard.press("End");
  await expect(sheet.locator("dd").last()).toBeInViewport({ ratio: 0.99 });
  await expect(sheet.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await page.keyboard.press("/");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await page.keyboard.press("?");
  await expect(sheet.locator("dd").first()).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Enter");
  await expect(opener).toBeFocused();
  await expect(page).toHaveTitle("Help · Meridian");
  await page.keyboard.press("/");
  const command = page.getByRole("combobox");
  await command.press("ArrowUp");
  await expect(page.getByRole("option", { selected: true })).toContainText("HELP");
  await command.press("Escape");
  await expect(opener).toBeFocused();
  await opener.press("Enter");
  await expect(page).toHaveTitle("Watchlist · Meridian");
  const add = page.getByLabel("Add ticker");
  await add.fill("g");
  await add.press("n");
  await expect(add).toHaveValue("gn");
  await add.press("Control+k");
  await expect(command).toBeFocused();
  await command.press("Escape");
  await expect(add).toBeFocused();
});

test("keyboard focus moves into the chosen view and stays clear of the command bar", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await page.keyboard.press("/");
  const command = page.getByRole("combobox");
  await command.fill("help");
  await command.press("Enter");
  await expect(page.locator("h1")).toHaveText("Help");
  await page.keyboard.press(tab);
  await expect(page.getByRole("link", { name: "Back to dashboard" })).toBeFocused();
  const links = page.getByRole("navigation", { name: "Functions" }).getByRole("link");
  for (const link of await links.all()) {
    await page.keyboard.press(tab);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 0.99 });
    expect(await link.evaluate(el => {
      const top = document.querySelector(".command-bar")!.getBoundingClientRect().bottom;
      const style = getComputedStyle(el);
      const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      const box = el.getBoundingClientRect();
      return style.outlineStyle !== "none" && box.top - ring >= top && box.bottom + ring <= innerHeight;
    })).toBe(true);
  }
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(page.locator("h1")).toBeInViewport({ ratio: 1 });
  await links.filter({ hasText: "WATCH" }).press("Enter");
  await expect(page.locator("h1")).toHaveText("Watchlist");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press(tab);
  await expect(page.getByRole("link", { name: "Back to dashboard" })).toBeFocused();
  await page.keyboard.press(tab);
  await expect(page.getByLabel("Add ticker")).toBeFocused();
});

test("search failure and empty results are announced without offering an empty listbox", async ({ page }) => {
  let down = true;
  await page.route("**/api/search?*", route => down ? route.abort() : route.fulfill({ json: {
    source: "Test listings", asOf: "2026-03-09T14:00:00Z", data: { results: [] },
    stale: false, refreshing: false, expiresAt: "2030-01-01T00:00:00Z",
  } }));
  await page.goto("/?cmd=HELP");
  await expect(page.locator("h1")).toHaveText("Help");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  const command = page.getByRole("combobox");
  await command.fill("Example Company");
  const note = page.getByRole("search").getByRole("status");
  await expect(note).toContainText("Search unavailable");
  await expect(command).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await command.press("Enter");
  await expect(page.locator("h1")).toContainText("Search unavailable");
  down = false;
  await page.getByRole("region", { name: "Near matches" }).getByRole("button", { name: "Retry" }).press("Enter");
  await expect(page.locator("h1")).toContainText("Not found");
  await command.fill("Another Company");
  await expect(note).toContainText("No listings found");
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("pointer navigation, reduced motion and a narrow layout", async ({ page }, info) => {
  await page.route("**/api/search?*", (route) => route.abort());
  await page.emulateMedia({ reducedMotion: "reduce" });
  if (info.project.use.isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await expect(page.getByText(/API reachable/)).toBeVisible();
  const command = page.getByRole("combobox", { name: /command/i });
  await command.click();
  await command.fill("mac");
  await page.getByRole("option", { name: /MACRO/i }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Macro");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Macro");
  await page.getByRole("link", { name: "Meridian" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(page.locator(".panel-body").first()).toHaveCSS("animation-name", "none");
  await expect(page.locator(".icon-button").first()).toHaveCSS("transition-duration", "0s");
  await capture(page, info, "reduced-motion");
});

test("footer health is rechecked, not a standing claim", async ({ page }) => {
  let down = false;
  await page.route("**/api/health", (route) => down
    ? route.abort()
    : route.fulfill({
        json: {
          data: { status: "ok" }, source: "Meridian API",
          asOf: new Date().toISOString(), stale: false,
        },
      }));
  await page.clock.install({ time: new Date("2026-01-05T14:45:00Z") });
  await page.goto("/");
  await expect(page.getByText(/API reachable · checked/)).toBeVisible();
  down = true;
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("contentinfo")).toContainText("Cannot reach the data service.");
  await expect(page.getByText(/API reachable/)).toHaveCount(0);
  down = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/API reachable · checked/)).toBeVisible();
});
