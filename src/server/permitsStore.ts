import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { validatePermit, type PermitValidationInput } from "@/domain/permits";
import { getEquipment } from "./equipmentStore";
import type { AppDb } from "./fleetStore";
import { invalid, notFound, type Actor, type Failure } from "./result";

export type PermitRow = typeof schema.permits.$inferSelect;
type DbOrTx = AppDb | Parameters<Parameters<AppDb["transaction"]>[0]>[0];

export interface PermitInput {
  equipmentId: string;
  permitType: string;
  permitNumber: string;
  jurisdiction?: string | null;
  issueDate?: string | null;
  expirationDate?: string | null;
  permanent?: boolean;
  fee?: number | null;
  notes?: string | null;
  renewedFromId?: string | null;
}

const isUuid = (id: string) => z.uuid().safeParse(id).success;

export async function listPermits(db: AppDb, fleetId: string): Promise<PermitRow[]> {
  return db.select().from(schema.permits)
    .where(eq(schema.permits.fleetId, fleetId))
    .orderBy(asc(schema.permits.expirationDate), desc(schema.permits.createdAt));
}

export async function listUnitPermits(db: AppDb, fleetId: string, equipmentId: string): Promise<PermitRow[]> {
  if (!isUuid(equipmentId)) return [];
  return db.select().from(schema.permits)
    .where(and(eq(schema.permits.fleetId, fleetId), eq(schema.permits.equipmentId, equipmentId)))
    .orderBy(asc(schema.permits.expirationDate), desc(schema.permits.createdAt));
}

export async function getPermit(db: DbOrTx, fleetId: string, id: string): Promise<PermitRow | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select().from(schema.permits)
    .where(and(eq(schema.permits.fleetId, fleetId), eq(schema.permits.id, id)));
  return row ?? null;
}

export async function fleetPermitSpend(db: AppDb, fleetId: string): Promise<number> {
  const [row] = await db.select({ total: sql<number>`coalesce(sum(${schema.permits.fee}), 0)::float8` })
    .from(schema.permits)
    .where(eq(schema.permits.fleetId, fleetId));
  return Math.round((row?.total ?? 0) * 100) / 100;
}

async function validateForFleet(db: DbOrTx, fleetId: string, input: PermitValidationInput) {
  if (!isUuid(input.equipmentId)) return notFound("That unit");
  const unit = await getEquipment(db, fleetId, input.equipmentId);
  if (!unit) return notFound("That unit");

  if (input.renewedFromId) {
    const old = await getPermit(db, fleetId, input.renewedFromId);
    if (!old) return notFound("The permit being renewed");
  }

  try {
    const validated = validatePermit(input, [{ id: unit.id, type: unit.type, unitNumber: unit.unitNumber }]);
    return { ok: true as const, data: validated };
  } catch (err) {
    return invalid(err instanceof Error ? err.message : "Invalid permit details.");
  }
}

export async function createPermit(
  db: AppDb,
  actor: Actor,
  input: PermitInput,
): Promise<{ ok: true; permit: PermitRow } | Failure> {
  const checked = await validateForFleet(db, actor.fleetId, input);
  if (!checked.ok) return checked;
  const d = checked.data;
  const [permit] = await db.insert(schema.permits).values({
    fleetId: actor.fleetId,
    equipmentId: d.equipmentId,
    permitType: d.permitType,
    permitNumber: d.permitNumber,
    jurisdiction: d.jurisdiction,
    issueDate: d.issueDate,
    expirationDate: d.expirationDate,
    permanent: d.permanent,
    fee: d.fee,
    notes: d.notes,
    renewedFromId: d.renewedFromId,
    createdBy: actor.userId,
  }).returning();
  return { ok: true, permit };
}

export async function updatePermit(
  db: AppDb,
  fleetId: string,
  id: string,
  input: PermitInput,
): Promise<{ ok: true; permit: PermitRow } | Failure> {
  const existing = await getPermit(db, fleetId, id);
  if (!existing) return notFound("That permit");

  const checked = await validateForFleet(db, fleetId, {
    ...input,
    renewedFromId: existing.renewedFromId,
  });
  if (!checked.ok) return checked;
  const d = checked.data;

  const [permit] = await db.update(schema.permits).set({
    equipmentId: d.equipmentId,
    permitType: d.permitType,
    permitNumber: d.permitNumber,
    jurisdiction: d.jurisdiction,
    issueDate: d.issueDate,
    expirationDate: d.expirationDate,
    permanent: d.permanent,
    fee: d.fee,
    notes: d.notes,
    updatedAt: new Date(),
  }).where(and(eq(schema.permits.fleetId, fleetId), eq(schema.permits.id, id))).returning();

  return permit ? { ok: true, permit } : notFound("That permit");
}

/** Renew a permit by creating a new linked row pointing to the prior permit via renewedFromId. */
export async function renewPermit(
  db: AppDb,
  actor: Actor,
  oldPermitId: string,
  input: Omit<PermitInput, "renewedFromId">,
): Promise<{ ok: true; permit: PermitRow } | Failure> {
  if (!isUuid(oldPermitId)) return notFound("That permit");
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(schema.permits)
      .where(and(eq(schema.permits.fleetId, actor.fleetId), eq(schema.permits.id, oldPermitId)))
      .for("update");
    if (!existing) return notFound("That permit");

    const [alreadyRenewed] = await tx.select({ id: schema.permits.id })
      .from(schema.permits)
      .where(and(
        eq(schema.permits.fleetId, actor.fleetId),
        eq(schema.permits.renewedFromId, existing.id),
      ))
      .limit(1);
    if (alreadyRenewed) return invalid("This permit has already been renewed.");

    const checked = await validateForFleet(tx, actor.fleetId, { ...input, renewedFromId: existing.id });
    if (!checked.ok) return checked;
    const d = checked.data;
    const [permit] = await tx.insert(schema.permits).values({
      fleetId: actor.fleetId,
      equipmentId: d.equipmentId,
      permitType: d.permitType,
      permitNumber: d.permitNumber,
      jurisdiction: d.jurisdiction,
      issueDate: d.issueDate,
      expirationDate: d.expirationDate,
      permanent: d.permanent,
      fee: d.fee,
      notes: d.notes,
      renewedFromId: d.renewedFromId,
      createdBy: actor.userId,
    }).returning();
    return { ok: true as const, permit };
  });
}

export async function deletePermit(db: AppDb, fleetId: string, id: string): Promise<{ ok: true } | Failure> {
  if (!isUuid(id)) return notFound("That permit");
  const deleted = await db.delete(schema.permits)
    .where(and(eq(schema.permits.fleetId, fleetId), eq(schema.permits.id, id)))
    .returning({ id: schema.permits.id });
  return deleted.length ? { ok: true } : notFound("That permit");
}
