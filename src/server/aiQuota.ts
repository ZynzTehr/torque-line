import { sql } from "drizzle-orm";
import type { AppDb } from "./fleetStore";

const DEFAULT_GLOBAL_DAILY_LIMIT = 2000;

export type QuotaResult =
  | { ok: true; used: number }
  | { ok: false; code: "quota"; limit: number; scope?: "fleet" | "global" };

class GlobalQuotaExceeded extends Error {
  constructor(readonly limit: number) {
    super("global quota exceeded");
  }
}

function resolveGlobalLimit(override?: number): number {
  if (override !== undefined) {
    return Number.isFinite(override) && override >= 0 ? Math.floor(override) : DEFAULT_GLOBAL_DAILY_LIMIT;
  }
  const raw = process.env.AI_GLOBAL_DAILY_LIMIT?.trim();
  if (!raw) return DEFAULT_GLOBAL_DAILY_LIMIT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_GLOBAL_DAILY_LIMIT;
}

/** Calendar day (YYYY-MM-DD) in the fleet's IANA timezone, falling back to UTC on invalid timezones. */
export function dayInTimezone(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * Count one AI request against both the fleet's daily limit and the platform-wide daily ceiling.
 * Both checks run in a single transaction so a global ceiling denial rolls back the per-fleet increment.
 */
export async function consumeAiRequest(
  db: AppDb,
  fleetId: string,
  day: string,
  options?: { globalLimit?: number },
): Promise<QuotaResult> {
  const globalLimit = resolveGlobalLimit(options?.globalLimit);
  if (globalLimit <= 0) return { ok: false, code: "quota", limit: 0, scope: "global" };

  try {
    return await db.transaction(async (tx) => {
      const fleetRes = await tx.execute<{ requests: number }>(sql`
        insert into ai_usage (fleet_id, day, requests)
        select ${fleetId}::uuid, ${day}::date, 1
        from fleets f where f.id = ${fleetId}::uuid and f.ai_daily_limit >= 1
        on conflict (fleet_id, day) do update
          set requests = ai_usage.requests + 1
          where ai_usage.requests < (select ai_daily_limit from fleets where id = ${fleetId}::uuid)
        returning requests`);
      const fleetRow = (fleetRes as unknown as { rows: { requests: number }[] }).rows[0];
      if (!fleetRow) {
        const limitRes = await tx.execute<{ ai_daily_limit: number }>(sql`select ai_daily_limit from fleets where id = ${fleetId}::uuid`);
        const limit = Number((limitRes as unknown as { rows: { ai_daily_limit: number }[] }).rows[0]?.ai_daily_limit ?? 0);
        return { ok: false as const, code: "quota" as const, limit, scope: "fleet" as const };
      }

      const globalRes = await tx.execute<{ requests: number }>(sql`
        insert into ai_global_usage (day, requests)
        values (${day}::date, 1)
        on conflict (day) do update
          set requests = ai_global_usage.requests + 1
          where ai_global_usage.requests < ${globalLimit}
        returning requests`);
      const globalRow = (globalRes as unknown as { rows: { requests: number }[] }).rows[0];
      if (!globalRow) throw new GlobalQuotaExceeded(globalLimit);

      return { ok: true as const, used: Number(fleetRow.requests) };
    });
  } catch (error) {
    if (error instanceof GlobalQuotaExceeded) {
      return { ok: false, code: "quota", limit: error.limit, scope: "global" };
    }
    throw error;
  }
}

/** Refund one consumed AI request unit when the upstream provider was unavailable or unconfigured. */
export async function refundAiRequest(db: AppDb, fleetId: string, day: string): Promise<void> {
  await db.transaction(async (tx) => {
    const res = await tx.execute<{ requests: number }>(sql`
      update ai_usage
      set requests = requests - 1
      where fleet_id = ${fleetId}::uuid and day = ${day}::date and requests > 0
      returning requests`);
    const refunded = (res as unknown as { rows: { requests: number }[] }).rows.length > 0;
    if (!refunded) return;
    await tx.execute(sql`
      update ai_global_usage
      set requests = greatest(0, requests - 1)
      where day = ${day}::date and requests > 0`);
  });
}
