import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { normalizeUnitNumber } from "@/domain/units";
import type { AppDb } from "./fleetStore";
import { extractErrorMeta, logError } from "./logger";
import type { ObjectStore } from "./objectStore";
import { invalid, notFound, type Failure } from "./result";

export type EquipmentRow = typeof schema.equipment.$inferSelect;
type DbOrTx = AppDb | Parameters<Parameters<AppDb["transaction"]>[0]>[0];

const optionalText = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const equipmentInput = z.object({
  unitNumber: z.string().trim().min(1, "Enter a unit number.").max(32, "Unit numbers are at most 32 characters."),
  type: z.enum(["tractor", "trailer", "reefer"], { message: "Choose tractor, trailer, or reefer." }),
  year: optionalText(4),
  make: optionalText(60),
  model: optionalText(60),
  engineSize: optionalText(60),
  vin: optionalText(17),
  notes: optionalText(2000),
});
export type EquipmentInput = z.input<typeof equipmentInput>;

const isUniqueViolation = (error: unknown) => {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
};

const duplicate = (unit: string): Failure => ({
  ok: false, code: "duplicate-unit", message: `Unit ${unit} already exists in this fleet.`,
});

export async function listEquipment(db: AppDb, fleetId: string): Promise<EquipmentRow[]> {
  return db.select().from(schema.equipment)
    .where(and(eq(schema.equipment.fleetId, fleetId), isNull(schema.equipment.archivedAt)))
    .orderBy(asc(schema.equipment.normalizedUnitNumber));
}

/**
 * Null when the id is unknown, belongs to another fleet, or was removed; the cases are indistinguishable by design.
 * Removed units keep their service and fuel history but accept nothing new.
 */
export async function getEquipment(db: DbOrTx, fleetId: string, id: string): Promise<EquipmentRow | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select().from(schema.equipment)
    .where(and(eq(schema.equipment.fleetId, fleetId), eq(schema.equipment.id, id), isNull(schema.equipment.archivedAt)));
  return row ?? null;
}

export async function createEquipment(db: AppDb, fleetId: string, input: EquipmentInput):
  Promise<{ ok: true; equipment: EquipmentRow } | Failure> {
  const parsed = equipmentInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error.issues[0].message);
  const data = parsed.data;
  try {
    const [equipment] = await db.insert(schema.equipment)
      .values({ ...data, fleetId, normalizedUnitNumber: normalizeUnitNumber(data.unitNumber) })
      .returning();
    return { ok: true, equipment };
  } catch (error) {
    if (isUniqueViolation(error)) return duplicate(data.unitNumber);
    throw error;
  }
}

export async function updateEquipment(db: AppDb, fleetId: string, id: string, input: Partial<EquipmentInput>):
  Promise<{ ok: true; equipment: EquipmentRow } | Failure> {
  const existing = await getEquipment(db, fleetId, id);
  if (!existing) return notFound("That unit");
  const parsed = equipmentInput.partial().safeParse(input);
  if (!parsed.success) return invalid(parsed.error.issues[0].message);
  const data = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
  if (data.type && data.type !== existing.type) return invalid("Equipment type can't change once a unit has history.");
  try {
    const [equipment] = await db.update(schema.equipment)
      .set({
        ...data,
        ...(data.unitNumber ? { normalizedUnitNumber: normalizeUnitNumber(data.unitNumber as string) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.equipment.fleetId, fleetId), eq(schema.equipment.id, id)))
      .returning();
    return { ok: true, equipment };
  } catch (error) {
    if (isUniqueViolation(error)) return duplicate(String(data.unitNumber));
    throw error;
  }
}

/** Archive instead of delete so service, fuel, and reading history keep their unit. */
export async function archiveEquipment(db: AppDb, fleetId: string, id: string): Promise<{ ok: true } | Failure> {
  const existing = await getEquipment(db, fleetId, id);
  if (!existing) return notFound("That unit");
  await db.update(schema.equipment).set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.equipment.fleetId, fleetId), eq(schema.equipment.id, id)));
  return { ok: true };
}

/**
 * Permanently delete a unit and everything tied to it: schedules, readings, service records,
 * permits, unit-specific insurance policies, diagnostic sessions, fuel lines, and all attached files.
 * Multi-unit fuel stops keep the other units' lines and have their total recomputed; fuel stops that
 * become empty are deleted along with their receipt photos. Master insurance policies (null unit) stay.
 */
export async function deleteEquipmentPermanently(
  db: AppDb,
  store: ObjectStore,
  fleetId: string,
  id: string,
): Promise<{ ok: true } | Failure> {
  if (!z.uuid().safeParse(id).success) return notFound("That unit");

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: schema.equipment.id })
      .from(schema.equipment)
      .where(and(eq(schema.equipment.fleetId, fleetId), eq(schema.equipment.id, id), isNull(schema.equipment.archivedAt)));
    if (!existing) return null;

    const [serviceRows, permitRows, policyRows, diagRows, lineRows] = await Promise.all([
      tx.select({ id: schema.serviceRecords.id }).from(schema.serviceRecords)
        .where(and(eq(schema.serviceRecords.fleetId, fleetId), eq(schema.serviceRecords.equipmentId, id))),
      tx.select({ id: schema.permits.id }).from(schema.permits)
        .where(and(eq(schema.permits.fleetId, fleetId), eq(schema.permits.equipmentId, id))),
      tx.select({ id: schema.insurancePolicies.id }).from(schema.insurancePolicies)
        .where(and(eq(schema.insurancePolicies.fleetId, fleetId), eq(schema.insurancePolicies.equipmentId, id))),
      tx.select({ id: schema.diagnosticSessions.id }).from(schema.diagnosticSessions)
        .where(and(eq(schema.diagnosticSessions.fleetId, fleetId), eq(schema.diagnosticSessions.equipmentId, id))),
      tx.select({ stopId: schema.fuelLines.stopId }).from(schema.fuelLines)
        .where(and(eq(schema.fuelLines.fleetId, fleetId), eq(schema.fuelLines.equipmentId, id))),
    ]);

    const affectedStopIds = Array.from(new Set(lineRows.map((l) => l.stopId)));

    // Cascades readings, schedules, service records, fuel lines, diagnostics, permits, and unit policies.
    await tx.delete(schema.equipment).where(and(eq(schema.equipment.fleetId, fleetId), eq(schema.equipment.id, id)));

    const emptyStopIds: string[] = [];
    if (affectedStopIds.length > 0) {
      const remainingTotals = await tx
        .select({
          stopId: schema.fuelLines.stopId,
          total: sql<string>`sum(${schema.fuelLines.subtotal})`,
        })
        .from(schema.fuelLines)
        .where(and(
          eq(schema.fuelLines.fleetId, fleetId),
          inArray(schema.fuelLines.stopId, affectedStopIds),
        ))
        .groupBy(schema.fuelLines.stopId);

      const totalsByStop = new Map(
        remainingTotals.map((r) => [r.stopId, Math.round(Number(r.total) * 100) / 100]),
      );
      const now = new Date();
      for (const stopId of affectedStopIds) {
        const nextTotal = totalsByStop.get(stopId);
        if (nextTotal === undefined) {
          emptyStopIds.push(stopId);
        } else {
          await tx.update(schema.fuelStops)
            .set({ total: nextTotal, updatedAt: now })
            .where(and(eq(schema.fuelStops.fleetId, fleetId), eq(schema.fuelStops.id, stopId)));
        }
      }
      if (emptyStopIds.length > 0) {
        await tx.delete(schema.fuelStops)
          .where(and(eq(schema.fuelStops.fleetId, fleetId), inArray(schema.fuelStops.id, emptyStopIds)));
      }
    }

    const attachmentMatchers = [
      and(eq(schema.attachments.kind, "unit_photo"), eq(schema.attachments.parentId, id)),
      ...(serviceRows.length ? [and(eq(schema.attachments.kind, "service_receipt"), inArray(schema.attachments.parentId, serviceRows.map((r) => r.id)))] : []),
      ...(permitRows.length ? [and(eq(schema.attachments.kind, "permit_document"), inArray(schema.attachments.parentId, permitRows.map((r) => r.id)))] : []),
      ...(policyRows.length ? [and(eq(schema.attachments.kind, "insurance_document"), inArray(schema.attachments.parentId, policyRows.map((r) => r.id)))] : []),
      ...(diagRows.length ? [and(eq(schema.attachments.kind, "diagnostic_photo"), inArray(schema.attachments.parentId, diagRows.map((r) => r.id)))] : []),
      ...(emptyStopIds.length ? [and(eq(schema.attachments.kind, "fuel_receipt"), inArray(schema.attachments.parentId, emptyStopIds))] : []),
    ];

    const removedAttachments = await tx
      .delete(schema.attachments)
      .where(and(eq(schema.attachments.fleetId, fleetId), or(...attachmentMatchers)))
      .returning({ storageKey: schema.attachments.storageKey });

    return { storageKeys: removedAttachments.map((a) => a.storageKey) };
  });

  if (!result) return notFound("That unit");
  if (result.storageKeys.length > 0) {
    let failedKeys: string[] = [];
    if (store.deleteMany) {
      try {
        const res = await store.deleteMany(result.storageKeys);
        failedKeys = res.failed;
      } catch (error) {
        failedKeys = result.storageKeys;
        logError("storage.delete.failed", { op: "deleteEquipmentPermanently", fleetId, equipmentId: id, ...extractErrorMeta(error) });
      }
    } else {
      for (const key of result.storageKeys) {
        try {
          await store.delete(key);
        } catch (error) {
          failedKeys.push(key);
          logError("storage.delete.failed", { op: "deleteEquipmentPermanently", fleetId, equipmentId: id, ...extractErrorMeta(error) });
        }
      }
    }
    if (failedKeys.length > 0) {
      logError("storage.delete.failed", { op: "deleteEquipmentPermanently", fleetId, equipmentId: id, failedCount: failedKeys.length });
      await db.insert(schema.purgeFailedObjects)
        .values(failedKeys.map((storageKey) => ({ storageKey, lastError: "deleteEquipmentPermanently" })))
        .onConflictDoNothing()
        .catch(() => undefined);
    }
  }
  return { ok: true };
}
