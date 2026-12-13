import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db";
import { purgeDueAccounts } from "@/server/accountPurge";
import { extractErrorMeta, logError, logInfo } from "@/server/logger";
import { neonObjectStore } from "@/server/objectStore";
import { purgeStaleRateLimits } from "@/server/rateLimit";

export const maxDuration = 300;

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time comparison of SHA-256 digests so secret length never leaks via timing. */
function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
  return timingSafeEqual(sha256(header), sha256(`Bearer ${secret}`));
}

/**
 * Daily Vercel Cron (vercel.json): purges every account whose 30 days are up, retries stranded storage deletes,
 * and cleans expired rate-limit rows. Vercel sends "Authorization: Bearer $CRON_SECRET" when configured;
 * without it the route refuses everyone. Safe to call again at any time.
 */
export async function GET(request: Request) {
  if (!authorized(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const db = getDb();
  try {
    const summary = await purgeDueAccounts(db, await neonObjectStore());
    let rateLimitsPurged = 0;
    try {
      rateLimitsPurged = await purgeStaleRateLimits(db);
    } catch (error) {
      logError("cron.purge.rate_limits.failed", { ...extractErrorMeta(error) });
    }
    const unhealthy = summary.failed > 0 || summary.filesLeft > 0;
    const meta = { ...summary, rateLimitsPurged };
    if (unhealthy) logError("cron.purge.incomplete", meta);
    else logInfo("cron.purge.completed", meta);
    return Response.json(summary, {
      status: unhealthy ? 500 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    logError("cron.purge.failed", { ...extractErrorMeta(error) });
    return Response.json({ error: "Purge run failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
