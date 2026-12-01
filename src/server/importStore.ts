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

    for (const eqItem of plan.equipment) {
      const observedAt = eqItem.readingUpdatedAt ? new Date(eqItem.readingUpdatedAt) : null;
      const [inserted] = await tx.insert(schema.equipment).values({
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
        readingUpdatedAt: observedAt,
        notes: eqItem.notes,
      }).returning({ id: schema.equipment.id });

      idMap.equipment[eqItem.refIndex] = inserted.id;

      if (eqItem.type === "tractor" && eqItem.currentMileage != null) {
        await tx.insert(schema.readings).values({
          fleetId: actor.fleetId,
          equipmentId: inserted.id,
          kind: "odometer",
          value: eqItem.currentMileage,
          observedAt: observedAt ?? new Date(),
          source: "manual",
          createdBy: actor.userId,
        });
      } else if (eqItem.type === "reefer" && eqItem.currentHours != null) {
        await tx.insert(schema.readings).values({
          fleetId: actor.fleetId,
          equipmentId: inserted.id,
          kind: "hours",
          value: eqItem.currentHours,
          observedAt: observedAt ?? new Date(),
          source: "manual",
          createdBy: actor.userId,
        });
      }
    }

    for (const s of plan.schedules) {
      const equipmentId = idMap.equipment[s.equipmentRefIndex];
      const [inserted] = await tx.insert(schema.maintenanceSchedules).values({
        fleetId: actor.fleetId,
        equipmentId,
        name: s.name,
        category: s.category,
        description: s.description,
        mileageInterval: s.mileageInterval,
        timeIntervalDays: s.timeIntervalDays,
        lastServiceMileage: s.lastServiceMileage,
        lastServiceDate: s.lastServiceDate,
        enabled: s.enabled,
        source: "manual",
      }).returning({ id: schema.maintenanceSchedules.id });
      scheduleIds[s.refIndex] = inserted.id;
    }

    for (const r of plan.serviceRecords) {
      const equipmentId = idMap.equipment[r.equipmentRefIndex];
      const scheduleId = r.scheduleRefIndex != null ? scheduleIds[r.scheduleRefIndex] ?? null : null;
      const [inserted] = await tx.insert(schema.serviceRecords).values({
        fleetId: actor.fleetId,
        equipmentId,
        scheduleId,
        date: r.date,
        serviceType: r.serviceType,
        mileage: r.mileage,
        hours: r.hours,
        cost: r.cost,
        shop: r.shop,
        notes: r.notes,
        createdBy: actor.userId,
      }).returning({ id: schema.serviceRecords.id });
      idMap.serviceRecords[r.refIndex] = inserted.id;
    }

    for (const stop of plan.fuelStops) {
      const [insertedStop] = await tx.insert(schema.fuelStops).values({
        fleetId: actor.fleetId,
        date: stop.date,
        station: stop.station,
        notes: stop.notes,
        total: stop.total,
        createdBy: actor.userId,
      }).returning({ id: schema.fuelStops.id });
      idMap.fuelStops[stop.refIndex] = insertedStop.id;

      await tx.insert(schema.fuelLines).values(
        stop.lines.map((line) => ({
          fleetId: actor.fleetId,
          stopId: insertedStop.id,
          equipmentId: idMap.equipment[line.equipmentRefIndex],
          product: line.product,
          gallons: line.gallons,
          pricePerGallon: line.pricePerGallon,
          subtotal: line.subtotal,
          odometer: line.odometer,
          hours: line.hours,
        })),
      );
    }

    for (const p of plan.permits) {
      const [inserted] = await tx.insert(schema.permits).values({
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
      }).returning({ id: schema.permits.id });
      idMap.permits[p.refIndex] = inserted.id;
    }

    for (const pol of plan.insurancePolicies) {
      const [inserted] = await tx.insert(schema.insurancePolicies).values({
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
      }).returning({ id: schema.insurancePolicies.id });
      idMap.insurancePolicies[pol.refIndex] = inserted.id;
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
