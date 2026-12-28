import { expect, test } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { Panel } from "../app/Panel";
import type { components } from "../lib/api";

test("panel preserves provenance through loading, stale, empty and error states", async ({
  page,
  request,
}) => {
  const response = await request.get("/api/health");
  const snapshot: components["schemas"]["Envelope_Health_"] = await response.json();
  const { asOf, source } = snapshot;
  const staleSince = new Date().toISOString();
  const reason = "Refresh interrupted";
  const title = "Health";
  const panel = page.getByRole("region", { name: title });

  await page.setContent(renderToStaticMarkup(<Panel title={title} />));
  await expect(panel).toHaveAttribute("aria-busy", "true");
  await expect(panel.getByRole("progressbar", { name: "Loading Health" })).toHaveCount(1);
  await page.setContent(
    renderToStaticMarkup(
      <Panel title={title} state={{ ...snapshot, status: "stale", staleSince, reason }}>
        {(health) => <p>{health.status}</p>}
      </Panel>,
    ),
  );
  await expect(panel.getByText(snapshot.data.status, { exact: true })).toBeVisible();
  await expect(panel.getByRole("status")).toContainText("Stale since");
  await expect(panel.getByRole("status")).toContainText(reason);
  await expect(panel.locator("time").first()).toHaveAttribute("datetime", asOf);
  await expect(panel.locator("time").last()).toHaveAttribute("datetime", staleSince);
  await expect(panel).toContainText(source);
  for (const state of [
    { status: "empty", reason: "No samples", source, asOf },
    { status: "error", reason, source, asOf, retry: () => {} },
  ] as const) {
    await page.setContent(renderToStaticMarkup(<Panel title={title} state={state} />));
    await expect(panel).toHaveAttribute("aria-busy", "false");
    await expect(panel).toContainText(state.reason);
    await expect(panel.getByRole("button", { name: "Retry" })).toHaveCount(state.status === "error" ? 1 : 0);
  }
});
