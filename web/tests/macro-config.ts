import type { Page } from "@playwright/test";

// Dashboard visits in unrelated tests must not spend the API's request budget.
export function withoutMacroKey(page: Page) {
  return page.route("**/api/macro/dashboard*", route => route.fulfill({
    status: 503,
    json: {
      source: "FRED", asOf: "2026-01-02T12:15:00Z",
      error: { code: "not_configured", message: "Set FRED_API_KEY in .env and restart the API." },
    },
  }));
}
