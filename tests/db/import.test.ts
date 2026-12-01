import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createSampleFleetBackup } from "@/domain/sampleFleet";
import { createEquipment } from "@/server/equipmentStore";
import { clearFleetData } from "@/server/fleetClear";
import { resolveFleetForUser } from "@/server/fleetStore";
import { importLegacyBackup, isFleetEmpty } from "@/server/importStore";
import { memoryObjectStore } from "@/server/objectStore";
import { createTestDb, type TestDb } from "../helpers/testDb";

describe("importLegacyBackup", () => {
  let db: TestDb;
  let close: () => Promise<void>;
  beforeAll(async () => { ({ db, close } = await createTestDb()); });
  afterAll(() => close());

  it("imports the 15-unit sample fleet into an empty fleet in one transaction and marks sampleLoadedAt", async () => {
    const fleetA = (await resolveFleetForUser(db, { id: "user-a", email: "a@test.com", name: null })).fleetId;
    const fleetB = (await resolveFleetForUser(db, { id: "user-b", email: "b@test.com", name: null })).fleetId;
    const actorA = { fleetId: fleetA, userId: "user-a" };

    expect(await isFleetEmpty(db, fleetA)).toBe(true);
    const res = await importLegacyBackup(db, actorA, createSampleFleetBackup(new Date("2026-10-26T12:00:00Z")), { markSample: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.counts.equipment).toBe(15);
    expect(res.counts.schedules).toBe(15);
    expect(res.counts.serviceRecords).toBe(10);
    expect(res.counts.fuelStops).toBe(16);
    expect(res.counts.permits).toBe(18);
    expect(res.counts.insurancePolicies).toBe(8);
    expect(Object.keys(res.idMap.equipment)).toHaveLength(15);

    expect(await isFleetEmpty(db, fleetA)).toBe(false);
    // Fleet B remains empty and isolated.
    expect(await isFleetEmpty(db, fleetB)).toBe(true);

    const [fleetRow] = await db.select().from(schema.fleets).where(eq(schema.fleets.id, fleetA));
    expect(fleetRow.sampleLoadedAt).not.toBeNull();

    // Re-importing on a non-empty fleet is refused.
    const second = await importLegacyBackup(db, actorA, createSampleFleetBackup());
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("not-empty");

    // Clearing the fleet allows importing again cleanly.
    await clearFleetData(db, memoryObjectStore(), fleetA);
    expect(await isFleetEmpty(db, fleetA)).toBe(true);
  });

  it("refuses import when a fleet already has a single unit", async () => {
    const fleetId = (await resolveFleetForUser(db, { id: "user-c", email: "c@test.com", name: null })).fleetId;
    await createEquipment(db, fleetId, { unitNumber: "1", type: "tractor" });
    const res = await importLegacyBackup(db, { fleetId, userId: "user-c" }, createSampleFleetBackup());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("not-empty");
  });
});
