import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createSampleFleetBackup } from "@/domain/sampleFleet";
import { createEquipment } from "@/server/equipmentStore";
import { clearFleetData } from "@/server/fleetClear";
import { resolveFleetForUser } from "@/server/fleetStore";
import { importLegacyBackup, isFleetEmpty } from "@/server/importStore";
import { memoryObjectStore } from "@/server/objectStore";
import { createTestDb } from "../helpers/testDb";

describe("importLegacyBackup", () => {
  const handles: { close: () => Promise<void> }[] = [];
  afterAll(async () => { for (const h of handles) await h.close(); });

  it("imports the 15-unit sample fleet into an empty fleet in one transaction and marks sampleLoadedAt", async () => {
    const t = await createTestDb();
    handles.push(t);
    const fleetA = (await resolveFleetForUser(t.db, { id: "user-a", email: "a@test.com", name: null })).fleetId;
    const fleetB = (await resolveFleetForUser(t.db, { id: "user-b", email: "b@test.com", name: null })).fleetId;
    const actorA = { fleetId: fleetA, userId: "user-a" };

    expect(await isFleetEmpty(t.db, fleetA)).toBe(true);
    const res = await importLegacyBackup(t.db, actorA, createSampleFleetBackup(new Date("2026-10-26T12:00:00Z")), { markSample: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.counts.equipment).toBe(15);
    expect(res.counts.schedules).toBe(15);
    expect(res.counts.serviceRecords).toBe(10);
    expect(res.counts.fuelStops).toBe(16);
    expect(res.counts.permits).toBe(18);
    expect(res.counts.insurancePolicies).toBe(8);
    expect(Object.keys(res.idMap.equipment)).toHaveLength(15);

    expect(await isFleetEmpty(t.db, fleetA)).toBe(false);
    // Fleet B remains empty and isolated.
    expect(await isFleetEmpty(t.db, fleetB)).toBe(true);

    const [fleetRow] = await t.db.select().from(schema.fleets).where(eq(schema.fleets.id, fleetA));
    expect(fleetRow.sampleLoadedAt).not.toBeNull();

    // Re-importing on a non-empty fleet is refused.
    const second = await importLegacyBackup(t.db, actorA, createSampleFleetBackup());
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("not-empty");

    // Clearing the fleet allows importing again cleanly.
    await clearFleetData(t.db, memoryObjectStore(), fleetA);
    expect(await isFleetEmpty(t.db, fleetA)).toBe(true);
  });

  it("refuses import when a fleet already has a single unit", async () => {
    const t = await createTestDb();
    handles.push(t);
    const fleetId = (await resolveFleetForUser(t.db, { id: "user-c", email: "c@test.com", name: null })).fleetId;
    await createEquipment(t.db, fleetId, { unitNumber: "1", type: "tractor" });
    const res = await importLegacyBackup(t.db, { fleetId, userId: "user-c" }, createSampleFleetBackup());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("not-empty");
  });
});
