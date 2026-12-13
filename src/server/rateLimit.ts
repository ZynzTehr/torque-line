import { sql } from "drizzle-orm";
import type { AppDb } from "./fleetStore";

export type RateLimitResult =
  | { ok: true; count: number; remaining: number }
  | { ok: false; retryAfterSeconds: number };

export interface RateLimitRule {
  /** Logical bucket name (e.g. "export", "vin", "ai-burst", "auth-reset"). */
  bucket: string;
  /** Caller identifier (fleetId, userId, or hashed/normalized IP). */
  subject: string;
  /** Maximum allowed hits per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

/**
 * Atomic single-statement Postgres fixed-window rate limiter.
 * Resets expired windows inline on conflict so no background sweeper is required for correctness.
 */
export async function checkRateLimit(db: AppDb, rule: RateLimitRule): Promise<RateLimitResult> {
  const key = `${rule.bucket}:${rule.subject}`;
  const windowSec = Math.max(1, Math.floor(rule.windowSeconds));
  const limit = Math.max(1, Math.floor(rule.limit));

  const res = await db.execute<{ count: number; retry_after: number }>(sql`
    insert into rate_limits (key, window_start, count)
    values (${key}, now(), 1)
    on conflict (key) do update
      set
        window_start = case
          when rate_limits.window_start + make_interval(secs => ${windowSec}) <= now() then now()
          else rate_limits.window_start
        end,
        count = case
          when rate_limits.window_start + make_interval(secs => ${windowSec}) <= now() then 1
          else rate_limits.count + 1
        end
    returning
      count,
      greatest(1, ceil(extract(epoch from (window_start + make_interval(secs => ${windowSec}) - now()))))::int as retry_after
  `);

  const row = (res as unknown as { rows: { count: number; retry_after: number }[] }).rows[0];
  const count = Number(row?.count ?? 1);
  if (count > limit) {
    return { ok: false, retryAfterSeconds: Number(row?.retry_after ?? windowSec) };
  }
  return { ok: true, count, remaining: Math.max(0, limit - count) };
}

/** Opportunistic cleanup for old expired rate-limit rows (called from daily cron). */
export async function purgeStaleRateLimits(db: AppDb, olderThanHours = 24): Promise<number> {
  const hours = Math.max(1, Math.floor(olderThanHours));
  const res = await db.execute<{ key: string }>(sql`
    delete from rate_limits
    where window_start < now() - make_interval(hours => ${hours})
    returning key
  `);
  return (res as unknown as { rows: { key: string }[] }).rows.length;
}
