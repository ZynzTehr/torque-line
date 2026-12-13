import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { AppDb } from "./fleetStore";
import { extractErrorMeta, logError } from "./logger";
import type { ObjectStore } from "./objectStore";

/**
 * Empty all operational data for a fleet while keeping the account, fleet row, memberships,
 * and daily AI usage counter intact (clearing data must never reset AI quota).
 */
export async function clearFleetData(db: AppDb, store: ObjectStore, fleetId: string): Promise<{ ok: true }> {
  const storageKeys = await db.transaction(async (tx) => {
    const removed = await tx
      .delete(schema.attachments)
      .where(eq(schema.attachments.fleetId, fleetId))
      .returning({ storageKey: schema.attachments.storageKey });

    // Master insurance policies have null equipment_id so delete policies explicitly first.
    await tx.delete(schema.insurancePolicies).where(eq(schema.insurancePolicies.fleetId, fleetId));
    // Cascades fuel_lines.
    await tx.delete(schema.fuelStops).where(eq(schema.fuelStops.fleetId, fleetId));
    // Cascades readings, maintenance_schedules, service_records, diagnostic_sessions (+ turns & causes), and permits.
    await tx.delete(schema.equipment).where(eq(schema.equipment.fleetId, fleetId));
    await tx.update(schema.fleets).set({ sampleLoadedAt: null }).where(eq(schema.fleets.id, fleetId));

    return removed.map((r) => r.storageKey);
  });

  if (storageKeys.length > 0) {
    let failedKeys: string[] = [];
    if (store.deleteMany) {
      try {
        const res = await store.deleteMany(storageKeys);
        failedKeys = res.failed;
      } catch (error) {
        failedKeys = storageKeys;
        logError("storage.delete.failed", { op: "clearFleetData", fleetId, ...extractErrorMeta(error) });
      }
    } else {
      for (const key of storageKeys) {
        try {
          await store.delete(key);
        } catch (error) {
          failedKeys.push(key);
          logError("storage.delete.failed", { op: "clearFleetData", fleetId, ...extractErrorMeta(error) });
        }
      }
    }
    if (failedKeys.length > 0) {
      logError("storage.delete.failed", { op: "clearFleetData", fleetId, failedCount: failedKeys.length });
      await db.insert(schema.purgeFailedObjects)
        .values(failedKeys.map((storageKey) => ({ storageKey, lastError: "clearFleetData" })))
        .onConflictDoNothing()
        .catch(() => undefined);
    }
  }
  return { ok: true };
}
