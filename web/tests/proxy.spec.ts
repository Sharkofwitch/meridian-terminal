import { expect, test } from "@playwright/test";
import { GET, POST } from "../app/api/[...path]/route";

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
    "/compare?symbols=AMD,MSFT&range=3m", "/export/screener.csv",
    "/export/watchlist.csv?symbols=AAPL", "/export/compare.csv?symbols=AAPL,MSFT",
    "/calendar", "/calendar?wait=true", "/earnings?symbols=ALFA,BETA&wait=true",
    "/filings/BRK-B?form=DEF%2014A", "/filing/ALFA/0000000007-26-000001?wait=true",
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
    "/compare/AAPL", "/export", "/export/portfolio", "/export/%70ortfolio.csv",
    "/export/portfolio.csv/extra", "/export%2Fportfolio.csv", "/export/arbitrary.csv",
    "/filings", "/filings/ALFA/extra", "/filing/ALFA", "/filings/ALFA%2Fother",
    "/filing/ALFA/report.htm", "/filing/ALFA/0000000007-26-000001/extra",
    "/filing/ALFA%2FB/0000000007-26-000001", "/filing/ALFA/0000000007-26-00000X",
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

test("private CSV checks the web opt-in before contacting the API and forwards only safe headers", async () => {
  const mode = process.env.PORTFOLIO_WEB;
  const key = process.env.API_SHARED_SECRET;
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    expect(new URL(String(input)).pathname).toBe("/export/portfolio.csv");
    expect(init?.cache).toBe("no-store");
    return new Response("sample", { headers: {
      "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "inline", "X-Leak": "no",
    } });
  };
  try {
    process.env.API_SHARED_SECRET = "test";
    const request = new Request("http://localhost/api/export/portfolio.csv?PORTFOLIO_WEB=private", {
      headers: { PORTFOLIO_WEB: "private" },
    });
    for (const setting of ["", "true", "PRIVATE"]) {
      process.env.PORTFOLIO_WEB = setting;
      const disabled = await GET(request);
      expect((await disabled.json()).error.code).toBe("not_configured");
      expect(disabled.headers.get("cache-control")).toContain("no-store");
    }
    expect(calls).toBe(0);
    process.env.PORTFOLIO_WEB = "private";
    const response = await GET(request);
    expect(calls).toBe(1);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="meridian-portfolio.csv"');
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-leak")).toBeNull();
    expect(await response.text()).toBe("sample");
  } finally {
    globalThis.fetch = original;
    if (mode === undefined) delete process.env.PORTFOLIO_WEB;
    else process.env.PORTFOLIO_WEB = mode;
    if (key === undefined) delete process.env.API_SHARED_SECRET;
    else process.env.API_SHARED_SECRET = key;
  }
});

test("the running proxy serves CSV for an empty selection and JSON for invalid input", async ({ request }) => {
  const empty = await request.get("/api/export/watchlist.csv?symbols=");
  expect(empty.status()).toBe(200);
  expect(empty.headers()["content-type"]).toContain("text/csv");
  expect(empty.headers()["content-disposition"]).toContain("meridian-watchlist.csv");
  expect(await empty.text()).toMatch(/^# source: .+\r\n# asOf: .+\r\nsymbol,.*source,asOf/);
  const invalid = await request.get("/api/export/compare.csv?symbols=ALFA,ALFA");
  expect(invalid.status()).toBe(422);
  expect(invalid.headers()["content-disposition"]).toBeUndefined();
  expect((await invalid.json()).error.message).toBeTruthy();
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

test("the running proxy denies unmarked alert reads and writes to other functions", async ({ request }) => {
  const alerts = await request.get("/api/alerts");
  expect([403, 503]).toContain(alerts.status());
  expect(alerts.headers()["cache-control"]).toContain("no-store");
  expect((await alerts.json()).error.code).toBe(alerts.status() === 403 ? "forbidden" : "not_configured");
  for (const path of ["/api/alerts?wait=true", "/api/portfolio", "/api/quote/ALFA"]) {
    const response = await request.post(path, { data: {} });
    expect(response.status()).toBe(404);
    expect((await response.json()).source).toBe("Meridian web");
  }
});

test("alerts require independent private access and a same-origin JSON write", async () => {
  const original = globalThis.fetch;
  const settings = { API_SHARED_SECRET: process.env.API_SHARED_SECRET,
    ALERTS_WEB: process.env.ALERTS_WEB, PORTFOLIO_WEB: process.env.PORTFOLIO_WEB };
  const key = crypto.randomUUID();
  const calls: Request[] = [];
  globalThis.fetch = async (target, options) => {
    calls.push(new Request(String(target), options));
    return Response.json({}, { headers: { "X-Leak": key, "Retry-After": "17" } });
  };
  try {
    const url = "https://internal.example/api/alerts";
    const headers = { host: "terminal.example:1234", "X-Meridian-Alerts": "1",
      "X-Forwarded-For": "192.0.2.1", "X-Meridian-Client-IP": "192.0.2.2",
      "X-Meridian-Key": "ignored", "X-Extra": "discard" };
    const payload = JSON.stringify({ action: "pause", id: 1 });
    const post = (override: Record<string, string> = {}, body = payload, path = url) =>
      POST(new Request(path, { method: "POST", body, headers: { ...headers,
        "Content-Type": "application/json", Origin: "https://terminal.example:1234",
        "Content-Length": String(payload.length), ...override } }));
    process.env.API_SHARED_SECRET = key;
    process.env.PORTFOLIO_WEB = "private";
    for (const setting of ["", "true", "PRIVATE"]) {
      process.env.ALERTS_WEB = setting;
      for (const response of [await GET(new Request(url, { headers })), await post()]) {
        expect(response.status).toBe(503);
        expect((await response.json()).error.code).toBe("not_configured");
        expect(response.headers.get("cache-control")).toContain("no-store");
      }
    }
    process.env.ALERTS_WEB = "private";
    delete process.env.API_SHARED_SECRET;
    expect((await post()).status).toBe(503);
    process.env.API_SHARED_SECRET = key;
    expect((await GET(new Request(url))).status).toBe(403);
    expect((await GET(new Request(`${url}?id=1`, { headers }))).status).toBe(404);
    for (const path of [`${url}/1`, `${url}?action=delete`, url.replace("alerts", "portfolio"), url.replace("alerts", "health")]) {
      expect((await post({}, payload, path)).status).toBe(404);
    }
    for (const origin of ["", "null", "https://other.example", "https://terminal.example",
      "http://terminal.example:1234", "https://terminal.example:1234/path"]) {
      expect((await post({ Origin: origin })).status).toBe(403);
    }
    for (const header of ["X-Meridian-Alerts", "host", "Sec-Fetch-Site"]) {
      expect((await post({ [header]: "cross-site" })).status).toBe(403);
    }
    expect((await post({ "Content-Type": "text/plain" })).status).toBe(415);
    for (const size of ["", "4", "100tail", "4097"]) {
      expect((await post({ "Content-Length": size })).status).toBe(413);
    }
    expect((await post({}, "x".repeat(4097))).status).toBe(413);
    expect(calls).toHaveLength(0);
    for (const response of [await GET(new Request(url, { headers })), await post(), await post({ "Sec-Fetch-Site": "same-origin" })]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("retry-after")).toBe("17");
      expect(response.headers.get("x-leak")).toBeNull();
      expect(response.headers.get("x-meridian-key")).toBeNull();
    }
    expect(calls.map(r => r.method)).toEqual(["GET", "POST", "POST"]);
    for (const call of calls) {
      const target = new URL(call.url);
      expect(target.pathname + target.search).toBe("/alerts");
      expect(call.redirect).toBe("error");
      expect(call.cache).toBe("no-store");
      expect(call.headers.get("x-meridian-key") === key).toBe(true);
      expect(call.headers.get("x-meridian-client-ip")).toBe("192.0.2.1");
      for (const name of ["x-forwarded-for", "origin", "x-extra", "x-meridian-alerts"]) {
        expect(call.headers.has(name)).toBe(false);
      }
      if (call.method === "POST") {
        expect(call.headers.get("content-type")).toBe("application/json");
        expect(await call.text()).toBe(payload);
      }
    }
  } finally {
    globalThis.fetch = original;
    for (const [name, value] of Object.entries(settings)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
