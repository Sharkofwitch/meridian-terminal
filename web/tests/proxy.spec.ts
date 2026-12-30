import { expect, test } from "@playwright/test";
import { GET } from "../app/api/[...path]/route";

test("the proxy contacts the API only for documented paths with the shared key", async () => {
  const previous = process.env.API_SHARED_SECRET;
  process.env.API_SHARED_SECRET = "proxy-test-secret";
  const allowed = [
    "/health", "/quote/BRK-B", "/quotes?symbols=AAPL,MSFT", "/search?q=a%20b",
    "/bars?symbols=AAPL,MSFT&range=1m",
    "/bars/%5EGSPC?range=1y", "/quote/EURUSD%3DX", "/fundamentals/aapl?wait=true",
    "/macro/dashboard?wait=true", "/macro/DGS2", "/macro/DFF", "/macro/DFEDTARU",
    "/news", "/news?topic=market", "/news?symbol=%5EGSPC&wait=true", "/sentiment?symbol=NVDA",
    "/screener", "/screener?wait=true",
    "/calendar", "/calendar?wait=true", "/earnings?symbols=ALFA,BETA&wait=true",
  ];
  const rejected = [
    "/openapi.json", "/docs", "/internal", "/health/extra", "/quotes/MSFT",
    "/quote", "/bars/MSFT/extra", "/search/foo", "/fundamentals",
    "/fundamentals/AAPL/details", "/fundamentals/AAPL%2Fdetails", "/quote/%252Fhealth",
    "/macro/dashboard/extra", "/macro/123", "/macro/abc", "/macro/ABC/DEF",
    "/macro/%20DGS2", "/macro/D%20GS2", "/macro/DGS2%2Fmore", "/macro/ABCDEFGHIJKLM",
    "/news/NVDA", "/sentiment/more", "/news%2Fextra", "/newspaper", "/sentiments",
    "/screener/extra", "/screener%2FAAPL", "/screeners",
    "/calendar/extra", "/calendar%2Fextra", "/calendars", "/earnings/AAPL", "/earning",
    "/portfolio/extra", "/portfolios", "/portfolio%2Fextra",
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

test("the portfolio proxy requires explicit private access on the web server", async () => {
  const mode = process.env.PORTFOLIO_WEB;
  const key = process.env.API_SHARED_SECRET;
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    expect(new URL(String(input)).pathname).toBe("/portfolio");
    expect(init?.cache).toBe("no-store");
    return Response.json({});
  };
  try {
    process.env.API_SHARED_SECRET = "proxy-test-secret";
    delete process.env.PORTFOLIO_WEB;
    const request = new Request("http://localhost/api/portfolio?wait=true&PORTFOLIO_WEB=private", {
      headers: { "PORTFOLIO_WEB": "private" },
    });
    const disabled = await GET(request);
    expect((await disabled.json()).error.code).toBe("not_configured");
    expect(disabled.headers.get("cache-control")).toContain("no-store");
    expect(calls).toBe(0);
    process.env.PORTFOLIO_WEB = "private";
    const enabled = await GET(new Request("http://localhost/api/portfolio?wait=true"));
    expect(enabled.status).toBe(200);
    expect(enabled.headers.get("cache-control")).toContain("no-store");
    expect(calls).toBe(1);
  } finally {
    globalThis.fetch = original;
    if (mode === undefined) delete process.env.PORTFOLIO_WEB;
    else process.env.PORTFOLIO_WEB = mode;
    if (key === undefined) delete process.env.API_SHARED_SECRET;
    else process.env.API_SHARED_SECRET = key;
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

test("the proxy forwards the real client IP and ignores browser-supplied copies", async () => {
  const previous = process.env.API_SHARED_SECRET;
  const original = globalThis.fetch;
  const seen: { path: string; ip: string | null }[] = [];
  try {
    process.env.API_SHARED_SECRET = "proxy-test-secret";
    globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({ path: new URL(String(input)).pathname, ip: headers.get("x-meridian-client-ip") });
      return Response.json(
        { data: { status: "ok" }, asOf: new Date().toISOString(), source: "Meridian API", stale: false },
      );
    };
    const first = await GET(new Request("http://localhost/api/health", {
      headers: {
        "X-Forwarded-For": "203.0.113.10, 10.0.0.1",
        "X-Meridian-Client-IP": "198.51.100.99",
      },
    }));
    const second = await GET(new Request("http://localhost/api/health", {
      headers: {
        "X-Forwarded-For": "203.0.113.11",
        "X-Meridian-Client-IP": "198.51.100.98",
      },
    }));
    const invalid = await GET(new Request("http://localhost/api/health", {
      headers: {
        "X-Forwarded-For": "not-an-ip",
        "X-Meridian-Client-IP": "198.51.100.97",
      },
    }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(invalid.status).toBe(200);
    expect(await first.text()).not.toContain("203.0.113.10");
    expect(first.headers.get("x-meridian-client-ip")).toBeNull();
    expect(seen).toEqual([
      { path: "/health", ip: "203.0.113.10" },
      { path: "/health", ip: "203.0.113.11" },
      { path: "/health", ip: null },
    ]);
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.API_SHARED_SECRET;
    else process.env.API_SHARED_SECRET = previous;
  }
});

test("through the proxy, real client IPs get separate limit buckets and spoofed copies are ignored", async ({
  request,
}, testInfo) => {
  const ranges: Record<string, [number, number]> = {
    desktop: [101, 102],
    phone: [111, 112],
    "webkit-phone": [121, 122],
  };
  const [first, second] = ranges[testInfo.project.name] ?? [131, 132];
  const firstIp = `198.51.100.${first}`;
  const secondIp = `198.51.100.${second}`;
  const path = "/api/bars/AAPL?range=invalid";
  for (let i = 0; i < 60; i++) {
    const response = await request.get(path, { headers: { "X-Forwarded-For": firstIp } });
    expect(response.status()).toBe(422);
  }
  const blocked = await request.get(path, {
    headers: { "X-Forwarded-For": firstIp, "X-Meridian-Client-IP": secondIp },
  });
  expect(blocked.status()).toBe(429);
  const other = await request.get(path, {
    headers: { "X-Forwarded-For": secondIp, "X-Meridian-Client-IP": firstIp },
  });
  expect(other.status()).toBe(422);
});

test("undocumented API paths return a local 404", async ({ request }) => {
  const response = await request.get("/api/openapi.json");
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ source: "Meridian web", error: { code: "not_found" } });
});
