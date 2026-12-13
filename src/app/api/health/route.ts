/** Lightweight liveness probe for uptime monitoring. Always uncached and touches no downstream dependencies. */
export async function GET() {
  return Response.json(
    { status: "ok", ts: new Date().toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
