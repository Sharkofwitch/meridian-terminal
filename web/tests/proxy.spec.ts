import { expect, test } from "@playwright/test";
import { GET } from "../app/api/[...path]/route";

test("the proxy contacts the API only for documented paths", async () => {
  const allowed = [
    "/health", "/quote/BRK-B", "/quotes?symbols=AAPL,MSFT", "/search?q=a%20b",
    "/bars?symbols=AAPL,MSFT&range=1m",
    "/bars/%5EGSPC?range=1y", "/quote/EURUSD%3DX", "/fundamentals/aapl?wait=true",
  ];
  const rejected = [
    "/openapi.json", "/docs", "/internal", "/health/extra", "/quotes/MSFT",
    "/quote", "/bars/MSFT/extra", "/search/foo", "/fundamentals",
    "/fundamentals/AAPL/details", "/fundamentals/AAPL%2Fdetails", "/quote/%252Fhealth",
  ];
  const received: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    received.push(url.pathname + url.search);
    return Response.json({}, { status: 429, headers: { "Retry-After": "30" } });
  };
  try {
    const get = (path: string) => GET(new Request(`http://localhost/api${path}`));
    for (const path of allowed) {
      const response = await get(path);
      expect(response.status, path).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("30");
    }
    for (const path of rejected) {
      expect.soft((await get(path)).status, path).toBe(404);
    }
    expect(received).toEqual(allowed);
  } finally {
    globalThis.fetch = original;
  }
});

test("undocumented API paths return a local 404", async ({ request }) => {
  const response = await request.get("/api/openapi.json");
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ source: "Meridian web", error: { code: "not_found" } });
});
