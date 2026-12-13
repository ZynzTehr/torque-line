import { and, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { toAccountState, type AccountState } from "./accountStore";

/** Any Drizzle Postgres database over this schema: Neon in the app, PGlite in tests. */
export type AppDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface FleetUser { id: string; email: string; name: string | null; emailVerified?: boolean }
export type FleetStatus = (typeof schema.fleetStatus.enumValues)[number];
/** `account` is null while the account is open; otherwise the user closed it or scheduled its deletion. */
export interface FleetContext {
  user: FleetUser;
  fleetId: string;
  fleetName: string;
  timezone: string;
  status: FleetStatus;
  account: AccountState | null;
  sampleLoadedAt: Date | null;
  tourSeenAt: Date | null;
}

/** Refresh the owner's email and last-seen time, at most every 15 minutes per fleet. */
async function touchFleet(db: AppDb, fleetId: string, email: string) {
  await db.update(schema.fleets).set({ ownerEmail: email, lastSeenAt: sql`now()` }).where(and(
    eq(schema.fleets.id, fleetId),
    or(isNull(schema.fleets.lastSeenAt), lt(schema.fleets.lastSeenAt, sql`now() - interval '15 minutes'`),
      isNull(schema.fleets.ownerEmail), ne(schema.fleets.ownerEmail, email)),
  ));
}

/**
 * The signed-in user's fleet, created with an owner membership on first sign-in.
 * Concurrent first requests converge on one fleet: the unique owner column makes the
 * losing insert a no-op, and it then reads the winner's committed row.
 */
export async function resolveFleetForUser(db: AppDb, user: FleetUser): Promise<FleetContext> {
  const existing = await db
    .select({
      fleetId: schema.fleets.id, fleetName: schema.fleets.name, timezone: schema.fleets.timezone, status: schema.fleets.status,
      sampleLoadedAt: schema.fleets.sampleLoadedAt, tourSeenAt: schema.memberships.tourSeenAt,
      accountState: schema.accountStates.state, purgeAfter: schema.accountStates.purgeAfter,
    })
    .from(schema.memberships)
    .innerJoin(schema.fleets, eq(schema.fleets.id, schema.memberships.fleetId))
    .leftJoin(schema.accountStates, eq(schema.accountStates.userId, schema.memberships.userId))
    .where(eq(schema.memberships.userId, user.id))
    .limit(1);
  if (existing[0]) {
    const { accountState, purgeAfter, ...fleet } = existing[0];
    await touchFleet(db, fleet.fleetId, user.email);
    return { user, ...fleet, account: toAccountState(accountState, purgeAfter) };
  }

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(schema.fleets)
      .values({ ownerUserId: user.id, name: user.name ? `${user.name}'s fleet` : "My fleet", ownerEmail: user.email, lastSeenAt: sql`now()` })
      .onConflictDoNothing({ target: schema.fleets.ownerUserId })
      .returning({ id: schema.fleets.id, name: schema.fleets.name, timezone: schema.fleets.timezone, status: schema.fleets.status, sampleLoadedAt: schema.fleets.sampleLoadedAt });
    if (created) {
      await tx.insert(schema.memberships).values({ fleetId: created.id, userId: user.id, role: "owner" });
      return { user, fleetId: created.id, fleetName: created.name, timezone: created.timezone, status: created.status, account: null, sampleLoadedAt: created.sampleLoadedAt, tourSeenAt: null };
    }
    const [owned] = await tx
      .select({ id: schema.fleets.id, name: schema.fleets.name, timezone: schema.fleets.timezone, status: schema.fleets.status, sampleLoadedAt: schema.fleets.sampleLoadedAt })
      .from(schema.fleets)
      .where(eq(schema.fleets.ownerUserId, user.id));
    return { user, fleetId: owned.id, fleetName: owned.name, timezone: owned.timezone, status: owned.status, account: null, sampleLoadedAt: owned.sampleLoadedAt, tourSeenAt: null };
  });
}
