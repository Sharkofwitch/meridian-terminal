export function GET() {
  return Response.json({
    data: { status: "ok" },
    asOf: new Date().toISOString(),
    source: "Meridian web",
    stale: false,
  });
}
