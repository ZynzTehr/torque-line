import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { planLegacyImport, type LegacyImportPlan } from "@/domain/legacyImport";
import type { AppDb } from "./fleetStore";
import { invalid, type Actor, type Failure } from "./result";

export interface ImportIdMap {
  equipment: Record<number, string>;
  serviceRecords: Record<number, string>;
  fuelStops: Record<number, string>;
  permits: Record<number, string>;
  insurancePolicies: Record<number, string>;
}

export interface ImportCommitResult {
  ok: true;
  counts: LegacyImportPlan["counts"];
  skipped: LegacyImportPlan["skipped"];
  idMap: ImportIdMap;
}

type DbLike = Pick<AppDb, "select">;

/** True only when a fleet has zero equipment (active or archived), fuel stops, and insurance policies. */
export async function isFleetEmpty(db: DbLike, fleetId: string): Promise<boolean> {
  const [eqRow, fuelRow, polRow] = await Promise.all([
    db.select({ id: schema.equipment.id }).from(schema.equipment).where(eq(schema.equipment.fleetId, fleetId)).limit(1),
    db.select({ id: schema.fuelStops.id }).from(schema.fuelStops).where(eq(schema.fuelStops.fleetId, fleetId)).limit(1),
    db.select({ id: schema.insurancePolicies.id }).from(schema.insurancePolicies).where(eq(schema.insurancePolicies.fleetId, fleetId)).limit(1),
  ]);
  return eqRow.length === 0 && fuelRow.length === 0 && polRow.length === 0;
}

const BATCH_SIZE = 500;

function chunk<T>(items: readonly T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Commit a FleetPulse backup (or the built-in 15-unit sample fleet) into an empty Torqueline fleet
 * in one transaction. Photos are uploaded separately afterwards through attachReceiptAction.
 */
export async function importLegacyBackup(
  db: AppDb,
  actor: Actor,
  rawPayload: unknown,
  options?: { markSample?: boolean; now?: Date },
): Promise<ImportCommitResult | Failure | { ok: false; code: "not-empty"; message: string }> {
  const plan = planLegacyImport(rawPayload, options?.now);
  if (!plan.ok) return invalid(plan.message);

  if (
    plan.counts.equipment === 0
    && plan.counts.insurancePolicies === 0
  ) {
    return invalid("That backup doesn't contain any importable units or policies.");
  }

  return db.transaction(async (tx) => {
    await tx.select({ id: schema.fleets.id })
      .from(schema.fleets)
      .where(eq(schema.fleets.id, actor.fleetId))
      .for("update");

    if (!(await isFleetEmpty(tx, actor.fleetId))) {
      return {
        ok: false as const,
        code: "not-empty",
        message: "Import works on an empty fleet only. Clear your fleet data in Settings first.",
      };
    }

    const idMap: ImportIdMap = {
      equipment: {},
      serviceRecords: {},
      fuelStops: {},
      permits: {},
      insurancePolicies: {},
    };
    const scheduleIds: Record<number, string> = {};
    const fallbackNow = new Date();

    const readingRows: (typeof schema.readings.$inferInsert)[] = [];
    for (const batch of chunk(plan.equipment)) {
      const inserted = await tx.insert(schema.equipment).values(
        batch.map((eqItem) => ({
          fleetId: actor.fleetId,
          unitNumber: eqItem.unitNumber,
          normalizedUnitNumber: eqItem.normalizedUnitNumber,
          type: eqItem.type,
          year: eqItem.year,
          make: eqItem.make,
          model: eqItem.model,
          engineSize: eqItem.engineSize,
          vin: eqItem.vin,
          currentMileage: eqItem.currentMileage,
          currentHours: eqItem.currentHours,
          readingUpdatedAt: eqItem.readingUpdatedAt ? new Date(eqItem.readingUpdatedAt) : null,
          notes: eqItem.notes,
        })),
      ).returning({ id: schema.equipment.id });

      for (let i = 0; i < batch.length; i++) {
        const eqItem = batch[i];
        const equipmentId = inserted[i].id;
        idMap.equipment[eqItem.refIndex] = equipmentId;
        const observedAt = eqItem.readingUpdatedAt ? new Date(eqItem.readingUpdatedAt) : fallbackNow;
        if (eqItem.type === "tractor" && eqItem.currentMileage != null) {
          readingRows.push({
            fleetId: actor.fleetId,
            equipmentId,
            kind: "odometer",
            value: eqItem.currentMileage,
            observedAt,
            source: "manual",
            createdBy: actor.userId,
          });
        } else if (eqItem.type === "reefer" && eqItem.currentHours != null) {
          readingRows.push({
            fleetId: actor.fleetId,
            equipmentId,
            kind: "hours",
            value: eqItem.currentHours,
            observedAt,
            source: "manual",
            createdBy: actor.userId,
          });
        }
      }
    }

    for (const batch of chunk(readingRows)) {
      await tx.insert(schema.readings).values(batch).returning({ id: schema.readings.id });
    }

    for (const batch of chunk(plan.schedules)) {
      const inserted = await tx.insert(schema.maintenanceSchedules).values(
        batch.map((s) => ({
          fleetId: actor.fleetId,
          equipmentId: idMap.equipment[s.equipmentRefIndex],
          name: s.name,
          category: s.category,
          description: s.description,
          mileageInterval: s.mileageInterval,
          timeIntervalDays: s.timeIntervalDays,
          lastServiceMileage: s.lastServiceMileage,
          lastServiceDate: s.lastServiceDate,
          enabled: s.enabled,
          source: "manual" as const,
        })),
      ).returning({ id: schema.maintenanceSchedules.id });
      for (let i = 0; i < batch.length; i++) {
        scheduleIds[batch[i].refIndex] = inserted[i].id;
      }
    }

    for (const batch of chunk(plan.serviceRecords)) {
      const inserted = await tx.insert(schema.serviceRecords).values(
        batch.map((r) => ({
          fleetId: actor.fleetId,
          equipmentId: idMap.equipment[r.equipmentRefIndex],
          scheduleId: r.scheduleRefIndex != null ? scheduleIds[r.scheduleRefIndex] ?? null : null,
          date: r.date,
          serviceType: r.serviceType,
          mileage: r.mileage,
          hours: r.hours,
          cost: r.cost,
          shop: r.shop,
          notes: r.notes,
          createdBy: actor.userId,
        })),
      ).returning({ id: schema.serviceRecords.id });
      for (let i = 0; i < batch.length; i++) {
        idMap.serviceRecords[batch[i].refIndex] = inserted[i].id;
      }
    }

    const fuelLineRows: (typeof schema.fuelLines.$inferInsert)[] = [];
    for (const batch of chunk(plan.fuelStops)) {
      const insertedStops = await tx.insert(schema.fuelStops).values(
        batch.map((stop) => ({
          fleetId: actor.fleetId,
          date: stop.date,
          station: stop.station,
          notes: stop.notes,
          total: stop.total,
          createdBy: actor.userId,
        })),
      ).returning({ id: schema.fuelStops.id });
      for (let i = 0; i < batch.length; i++) {
        const stop = batch[i];
        const stopId = insertedStops[i].id;
        idMap.fuelStops[stop.refIndex] = stopId;
        for (const line of stop.lines) {
          fuelLineRows.push({
            fleetId: actor.fleetId,
            stopId,
            equipmentId: idMap.equipment[line.equipmentRefIndex],
            product: line.product,
            gallons: line.gallons,
            pricePerGallon: line.pricePerGallon,
            subtotal: line.subtotal,
            odometer: line.odometer,
            hours: line.hours,
          });
        }
      }
    }

    for (const batch of chunk(fuelLineRows)) {
      await tx.insert(schema.fuelLines).values(batch).returning({ id: schema.fuelLines.id });
    }

    for (const batch of chunk(plan.permits)) {
      const inserted = await tx.insert(schema.permits).values(
        batch.map((p) => ({
          fleetId: actor.fleetId,
          equipmentId: idMap.equipment[p.equipmentRefIndex],
          permitType: p.permitType,
          permitNumber: p.permitNumber,
          jurisdiction: p.jurisdiction,
          issueDate: p.issueDate,
          expirationDate: p.expirationDate,
          permanent: p.permanent,
          fee: p.fee,
          notes: p.notes,
          createdBy: actor.userId,
        })),
      ).returning({ id: schema.permits.id });
      for (let i = 0; i < batch.length; i++) {
        idMap.permits[batch[i].refIndex] = inserted[i].id;
      }
    }

    for (const batch of chunk(plan.insurancePolicies)) {
      const inserted = await tx.insert(schema.insurancePolicies).values(
        batch.map((pol) => ({
          fleetId: actor.fleetId,
          equipmentId: pol.equipmentRefIndex != null ? idMap.equipment[pol.equipmentRefIndex] : null,
          coverageType: pol.coverageType,
          carrier: pol.carrier,
          policyNumber: pol.policyNumber,
          broker: pol.broker,
          coverageLimit: pol.coverageLimit,
          deductible: pol.deductible,
          annualPremium: pol.annualPremium,
          effectiveDate: pol.effectiveDate,
          expirationDate: pol.expirationDate,
          notes: pol.notes,
          createdBy: actor.userId,
        })),
      ).returning({ id: schema.insurancePolicies.id });
      for (let i = 0; i < batch.length; i++) {
        idMap.insurancePolicies[batch[i].refIndex] = inserted[i].id;
      }
    }

    if (options?.markSample) {
      await tx.update(schema.fleets).set({ sampleLoadedAt: new Date() }).where(eq(schema.fleets.id, actor.fleetId));
    }

    return {
      ok: true as const,
      counts: plan.counts,
      skipped: plan.skipped,
      idMap,
    };
  });
}
