import { expect, test } from "@playwright/test";
import { GET } from "../app/api/[...path]/route";

test("the proxy contacts the API only for documented paths with the shared key", async () => {
  const previous = process.env.API_SHARED_SECRET;
  process.env.API_SHARED_SECRET = "proxy-test-secret";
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
  const received: { path: string; key: string | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    received.push({
      path: url.pathname + url.search,
      key: new Headers(init?.headers).get("x-meridian-key"),
    });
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
    expect(received).toEqual(allowed.map((path) => ({ path, key: "proxy-test-secret" })));
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.API_SHARED_SECRET;
    else process.env.API_SHARED_SECRET = previous;
  }
});

test("the proxy keeps the shared key server-side and fails closed without it", async () => {
  const secret = "proxy-test-secret-never-in-browser";
  const previous = process.env.API_SHARED_SECRET;
  const original = globalThis.fetch;
  try {
    process.env.API_SHARED_SECRET = secret;
    let forwarded: string | null = null;
    globalThis.fetch = async (_input, init) => {
      forwarded = new Headers(init?.headers).get("x-meridian-key");
      return Response.json(
        { data: { status: "ok" }, asOf: new Date().toISOString(), source: "Meridian API", stale: false },
        { headers: { "X-Meridian-Key": secret, "Retry-After": "12", "X-Leak": secret } },
      );
    };
    const response = await GET(new Request("http://localhost/api/health"));
    expect(forwarded).toBe(secret);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(secret);
    expect(response.headers.get("x-meridian-key")).toBeNull();
    expect(response.headers.get("x-leak")).toBeNull();
    expect(response.headers.get("retry-after")).toBe("12");
    expect(response.headers.get("cache-control")).toBe("no-store");

    delete process.env.API_SHARED_SECRET;
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return Response.json({});
    };
    const missing = await GET(new Request("http://localhost/api/health"));
    expect(missing.status).toBe(503);
    expect(called).toBe(false);
    const body = await missing.json();
    expect(body).toMatchObject({
      source: "Meridian web",
      error: { code: "service_unavailable", message: "The data service is not configured." },
    });
    expect(new Date(body.asOf).toISOString()).toBeTruthy();
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.API_SHARED_SECRET;
    else process.env.API_SHARED_SECRET = previous;
  }
});

test("undocumented API paths return a local 404", async ({ request }) => {
  const response = await request.get("/api/openapi.json");
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ source: "Meridian web", error: { code: "not_found" } });
});
