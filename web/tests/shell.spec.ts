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
  await page.route("**/api/search?*", (route) => route.abort());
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
    ["d", "Dashboard"],
  ]) {
    await page.keyboard.press("g");
    await page.keyboard.press(key);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  }
  for (const [input, title] of [
    ["MACRO", "Macro"],
    ["news nvda", "NVDA"],
    ["EARN", "Earnings"],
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
