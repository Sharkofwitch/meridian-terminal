import { symbolPattern } from "../../commands";

const api = process.env.API_URL ?? "http://127.0.0.1:8000";

function allowed(path: string) {
  if (["/api/health", "/api/quotes", "/api/bars", "/api/search"].includes(path)) return true;
  const listing = /^\/api\/(?:quote|bars|fundamentals)\/([^/]+)$/.exec(path);
  try {
    return listing && symbolPattern.test(decodeURIComponent(listing[1]).toUpperCase());
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  const { pathname, search } = new URL(request.url);
  if (!allowed(pathname)) {
    return Response.json({
      error: { code: "not_found", message: "Unknown API path." },
      source: "Meridian web", asOf: new Date().toISOString(),
    }, { status: 404 });
  }
  try {
    const response = await fetch(api + pathname.slice("/api".length) + search, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    const retry = response.headers.get("Retry-After");
    if (retry) headers.set("Retry-After", retry);
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  } catch {
    return Response.json(
      {
        error: { code: "service_unavailable", message: "Cannot reach the data service." },
        source: "Meridian web",
        asOf: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
