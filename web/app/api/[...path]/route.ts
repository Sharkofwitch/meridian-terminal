import { isIP } from "node:net";
import { symbolPattern } from "../../commands";

const api = process.env.API_URL ?? "http://127.0.0.1:8000";

function failure(status: number, code: string, message: string) {
  return Response.json({
    error: { code, message },
    source: "Meridian web", asOf: new Date().toISOString(),
  }, { status, headers: { "Cache-Control": "no-store" } });
}

function clientIp(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded && isIP(forwarded) ? forwarded : undefined;
}

function allowed(path: string) {
  if (["/api/health", "/api/quotes", "/api/bars", "/api/search", "/api/news", "/api/sentiment",
    "/api/screener", "/api/calendar", "/api/earnings", "/api/portfolio", "/api/compare"].includes(path)) return true;
  if (/^\/api\/macro\/(?:dashboard|[A-Z][A-Z0-9]{0,11})$/.test(path)) return true;
  const listing = /^\/api\/(?:quote|bars|fundamentals|filings)\/([^/]+)$/.exec(path)
    ?? /^\/api\/filing\/([^/]+)\/[0-9]{10}-[0-9]{2}-[0-9]{6}$/.exec(path);
  try {
    return listing && symbolPattern.test(decodeURIComponent(listing[1]).toUpperCase());
  } catch {
    return false;
  }
}

function sameOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return request.method === "GET";
  try {
    // The standalone server's internal hostname can differ from the browser's.
    const url = new URL(origin);
    return url.origin === origin && url.protocol === new URL(request.url).protocol
      && url.host === request.headers.get("host")?.toLowerCase();
  } catch {
    return false;
  }
}

async function proxy(request: Request) {
  const { pathname, search } = new URL(request.url);
  const write = request.method === "POST";
  const alerts = pathname === "/api/alerts";
  const csv = /^\/api\/export\/(watchlist|screener|compare|portfolio)\.csv$/.exec(pathname);
  if (alerts ? search || (!write && request.method !== "GET") : write || (!csv && !allowed(pathname))) {
    return failure(404, "not_found", "Unknown API path.");
  }
  // The shared API key authenticates this server, not the person using it.
  if ((pathname === "/api/portfolio" || csv?.[1] === "portfolio") && process.env.PORTFOLIO_WEB !== "private") {
    return failure(503, "not_configured", "Portfolio access is off.");
  }
  if (alerts && process.env.ALERTS_WEB !== "private") {
    return failure(503, "not_configured",
      "Alert access is off. Set ALERTS_WEB=private on both services for a private installation.");
  }
  if (alerts && (request.headers.get("x-meridian-alerts") !== "1" || !sameOrigin(request))) {
    return failure(403, "forbidden", "Use the Alerts view on this site.");
  }
  const secret = process.env.API_SHARED_SECRET;
  if (!secret) {
    return failure(503, "service_unavailable", "The data service is not configured.");
  }
  // Forward only server-owned fields; client-supplied key or IP copies are dropped.
  const forwarded: Record<string, string> = { "X-Meridian-Key": secret };
  const ip = clientIp(request);
  if (ip) forwarded["X-Meridian-Client-IP"] = ip;
  try {
    let body: ArrayBuffer | undefined;
    if (write) {
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return failure(415, "unsupported_media_type", "Send the alert settings as JSON.");
      }
      const length = request.headers.get("content-length") ?? "";
      if (!/^\d{1,4}$/.test(length) || Number(length) > 4096 ||
          (body = await request.arrayBuffer()).byteLength !== Number(length)) {
        return failure(413, "payload_too_large", "Send at most 4096 bytes of JSON.");
      }
      forwarded["Content-Type"] = "application/json";
    }
    const response = await fetch(api + pathname.slice("/api".length) + search, {
      method: write ? "POST" : "GET",
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: forwarded,
    });
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    if (alerts) headers.set("Cache-Control", "private, no-store");
    if (csv && response.ok) {
      if (response.headers.get("Content-Type")?.split(";")[0] !== "text/csv") {
        return failure(502, "bad_gateway", "Invalid export response.");
      }
      headers.set("Content-Type", "text/csv; charset=utf-8");
      headers.set("Content-Disposition", `attachment; filename="meridian-${csv[1]}.csv"`);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Cache-Control", "private, no-store");
    }
    const retry = response.headers.get("Retry-After");
    if (retry) headers.set("Retry-After", retry);
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  } catch {
    return failure(503, "service_unavailable", "Cannot reach the data service.");
  }
}

export { proxy as GET, proxy as POST };
