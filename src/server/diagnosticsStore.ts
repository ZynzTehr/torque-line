import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { AppDb } from "./fleetStore";
import { getEquipment } from "./equipmentStore";
import { invalid, notFound, type Actor, type Failure } from "./result";

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

export type SessionRow = typeof schema.diagnosticSessions.$inferSelect;
export type CauseRow = typeof schema.diagnosticCauses.$inferSelect;
export type TurnRow = typeof schema.diagnosticTurns.$inferSelect;

export interface CauseInput {
  name: string; likelihood: "high" | "medium" | "low"; why: string; how_to_check: string;
  cost_tier: "free" | "low" | "medium" | "high"; safety_critical: boolean; needs_shop: boolean; tried: boolean;
}

const isUuid = (id: string) => z.uuid().safeParse(id).success;
const RESOLVED_MESSAGE = "This diagnosis is already marked fixed.";

/** Keep the opening user/assistant pair plus the last `maxTail` turns (12 max) so replay cost stays bounded. */
export function selectReplayTurns<T extends { role: "user" | "assistant" }>(turns: readonly T[], maxTail = 10): T[] {
  const limit = 2 + maxTail;
  if (turns.length <= limit) return [...turns];
  const head = turns.slice(0, 2);
  let tail = turns.slice(-maxTail);
  if (head.length === 2 && tail.length > 0 && head[1].role === tail[0].role) {
    tail = tail.slice(1);
  }
  return [...head, ...tail];
}

export async function createSession(db: AppDb, actor: Actor, input: { equipmentId: string; symptom: string }):
  Promise<{ ok: true; session: SessionRow } | Failure> {
  const symptom = input.symptom.trim();
  if (!symptom) return invalid("Describe what the unit is doing.");
  if (symptom.length > 4000) return invalid("Keep the description under 4,000 characters.");
  const unit = await getEquipment(db, actor.fleetId, input.equipmentId);
  if (!unit) return notFound("That unit");
  const [session] = await db.insert(schema.diagnosticSessions)
    .values({ fleetId: actor.fleetId, equipmentId: unit.id, symptom, createdBy: actor.userId }).returning();
  return { ok: true, session };
}

async function ownedSession(db: AppDb, fleetId: string, id: string): Promise<SessionRow | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select().from(schema.diagnosticSessions)
    .where(and(eq(schema.diagnosticSessions.fleetId, fleetId), eq(schema.diagnosticSessions.id, id)));
  return row ?? null;
}

async function lockSession(tx: Tx, fleetId: string, sessionId: string) {
  const [row] = await tx.select({ id: schema.diagnosticSessions.id, status: schema.diagnosticSessions.status })
    .from(schema.diagnosticSessions)
    .where(and(eq(schema.diagnosticSessions.fleetId, fleetId), eq(schema.diagnosticSessions.id, sessionId)))
    .for("update");
  return row ?? null;
}

async function insertTurn(tx: Tx, fleetId: string, sessionId: string, role: "user" | "assistant", content: unknown) {
  await tx.insert(schema.diagnosticTurns).values({
    fleetId, sessionId, role, content,
    seq: sql`(select coalesce(max(seq), 0) + 1 from diagnostic_turns where session_id = ${sessionId})`,
  });
}

export async function getSession(db: AppDb, fleetId: string, id: string) {
  const session = await ownedSession(db, fleetId, id);
  if (!session) return null;
  const [turns, causes] = await Promise.all([
    db.select().from(schema.diagnosticTurns)
      .where(and(eq(schema.diagnosticTurns.fleetId, fleetId), eq(schema.diagnosticTurns.sessionId, id)))
      .orderBy(asc(schema.diagnosticTurns.seq)),
    db.select().from(schema.diagnosticCauses)
      .where(and(eq(schema.diagnosticCauses.fleetId, fleetId), eq(schema.diagnosticCauses.sessionId, id)))
      .orderBy(asc(schema.diagnosticCauses.ruledOut), asc(schema.diagnosticCauses.rank)),
  ]);
  return { session, turns, causes };
}

export async function listSessions(db: AppDb, fleetId: string, limit = 20, offset = 0) {
  return db.select({
    id: schema.diagnosticSessions.id, symptom: schema.diagnosticSessions.symptom, status: schema.diagnosticSessions.status,
    createdAt: schema.diagnosticSessions.createdAt, unitNumber: schema.equipment.unitNumber, equipmentId: schema.equipment.id,
  }).from(schema.diagnosticSessions)
    .innerJoin(schema.equipment, eq(schema.equipment.id, schema.diagnosticSessions.equipmentId))
    .where(eq(schema.diagnosticSessions.fleetId, fleetId))
    .orderBy(desc(schema.diagnosticSessions.createdAt))
    .limit(limit)
    .offset(Math.max(0, Math.floor(offset)));
}

/** Append one turn of the model conversation. Turns are never edited, so replays stay cache-friendly. */
export async function appendTurn(db: AppDb, fleetId: string, sessionId: string, role: "user" | "assistant", content: unknown):
  Promise<{ ok: true } | Failure> {
  if (!isUuid(sessionId)) return notFound("That diagnosis");
  return db.transaction(async (tx) => {
    const session = await lockSession(tx, fleetId, sessionId);
    if (!session) return notFound("That diagnosis");
    if (session.status === "resolved") return invalid(RESOLVED_MESSAGE);
    await insertTurn(tx, fleetId, sessionId, role, content);
    return { ok: true as const };
  });
}

const normalizeName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

async function applyCauses(tx: Tx, fleetId: string, sessionId: string, causes: CauseInput[]) {
  const existing = await tx.select().from(schema.diagnosticCauses)
    .where(and(eq(schema.diagnosticCauses.fleetId, fleetId), eq(schema.diagnosticCauses.sessionId, sessionId)));
  const kept = new Map(existing.filter((c) => c.tried || c.ruledOut).map((c) => [normalizeName(c.name), c]));
  await tx.delete(schema.diagnosticCauses).where(and(
    eq(schema.diagnosticCauses.fleetId, fleetId), eq(schema.diagnosticCauses.sessionId, sessionId),
    eq(schema.diagnosticCauses.ruledOut, false), eq(schema.diagnosticCauses.tried, false)));

  let rank = 0;
  for (const c of causes) {
    const match = kept.get(normalizeName(c.name));
    if (match?.ruledOut) continue;
    rank += 1;
    const details = {
      rank, likelihood: c.likelihood, why: c.why.slice(0, 2000), howToCheck: c.how_to_check.slice(0, 2000),
      costTier: c.cost_tier, safetyCritical: c.safety_critical, needsShop: c.needs_shop, updatedAt: new Date(),
    };
    if (match) {
      await tx.update(schema.diagnosticCauses).set(details).where(eq(schema.diagnosticCauses.id, match.id));
      kept.delete(normalizeName(c.name));
    } else {
      await tx.insert(schema.diagnosticCauses).values({ ...details, fleetId, sessionId, name: c.name.slice(0, 200), tried: c.tried });
    }
  }
  // Tried causes the model no longer lists stay, ranked after the current list.
  for (const c of kept.values()) {
    if (c.ruledOut) continue;
    rank += 1;
    await tx.update(schema.diagnosticCauses).set({ rank, updatedAt: new Date() }).where(eq(schema.diagnosticCauses.id, c.id));
  }
  await tx.update(schema.diagnosticSessions).set({ updatedAt: new Date() })
    .where(and(eq(schema.diagnosticSessions.fleetId, fleetId), eq(schema.diagnosticSessions.id, sessionId)));
}

/**
 * Replace the open ranked list. Ruled-out and tried causes are kept: a tried cause the model dropped stays
 * visible, and a tried mark made while the model was thinking survives (the session row is locked and the
 * marks are read inside the transaction, after the model answered).
 */
export async function replaceCauses(db: AppDb, fleetId: string, sessionId: string, causes: CauseInput[]):
  Promise<{ ok: true } | Failure> {
  if (!isUuid(sessionId)) return notFound("That diagnosis");
  return db.transaction(async (tx) => {
    const session = await lockSession(tx, fleetId, sessionId);
    if (!session) return notFound("That diagnosis");
    if (session.status === "resolved") return invalid(RESOLVED_MESSAGE);
    await applyCauses(tx, fleetId, sessionId, causes);
    return { ok: true as const };
  });
}

/** Atomically append both user and assistant turns and update the ranked causes under a single session lock. */
export async function saveDiagnosisExchange(
  db: AppDb,
  fleetId: string,
  sessionId: string,
  exchange: { userContent: unknown; assistantContent: unknown; causes: CauseInput[] },
): Promise<{ ok: true } | Failure> {
  if (!isUuid(sessionId)) return notFound("That diagnosis");
  return db.transaction(async (tx) => {
    const session = await lockSession(tx, fleetId, sessionId);
    if (!session) return notFound("That diagnosis");
    if (session.status === "resolved") return invalid(RESOLVED_MESSAGE);
    await insertTurn(tx, fleetId, sessionId, "user", exchange.userContent);
    await insertTurn(tx, fleetId, sessionId, "assistant", exchange.assistantContent);
    await applyCauses(tx, fleetId, sessionId, exchange.causes);
    return { ok: true as const };
  });
}

export async function markCause(db: AppDb, fleetId: string, causeId: string, status: "tried" | "ruled_out" | "open"):
  Promise<{ ok: true } | Failure> {
  if (!isUuid(causeId)) return notFound("That cause");
  return db.transaction(async (tx) => {
    const [causeRow] = await tx.select({ id: schema.diagnosticCauses.id, sessionId: schema.diagnosticCauses.sessionId })
      .from(schema.diagnosticCauses)
      .where(and(eq(schema.diagnosticCauses.fleetId, fleetId), eq(schema.diagnosticCauses.id, causeId)));
    if (!causeRow) return notFound("That cause");
    const session = await lockSession(tx, fleetId, causeRow.sessionId);
    if (!session) return notFound("That cause");
    if (session.status === "resolved") return invalid(RESOLVED_MESSAGE);
    const updated = await tx.update(schema.diagnosticCauses)
      .set({ tried: status === "tried", ruledOut: status === "ruled_out", updatedAt: new Date() })
      .where(and(eq(schema.diagnosticCauses.fleetId, fleetId), eq(schema.diagnosticCauses.id, causeId)))
      .returning({ id: schema.diagnosticCauses.id });
    return updated.length ? { ok: true as const } : notFound("That cause");
  });
}

export async function resolveSession(db: AppDb, fleetId: string, id: string, note: string) {
  if (!(await ownedSession(db, fleetId, id))) return notFound("That diagnosis");
  await db.update(schema.diagnosticSessions)
    .set({ status: "resolved", resolutionNote: note.trim().slice(0, 2000) || null, updatedAt: new Date() })
    .where(and(eq(schema.diagnosticSessions.fleetId, fleetId), eq(schema.diagnosticSessions.id, id)));
  return { ok: true as const };
}
