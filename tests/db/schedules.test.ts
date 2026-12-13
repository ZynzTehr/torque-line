import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { DEFAULT_TEMPLATES } from "@/domain/templates";
import { acceptSchedules, addSchedule, applyDefaultSchedule, deleteSchedule, listSchedules, updateSchedule } from "@/server/scheduleStore";
import { logService } from "@/server/serviceStore";
import { createTestDb, seedFleet, type TestDb } from "../helpers/testDb";

let db: TestDb;
let close: () => Promise<void>;
let a: { fleetId: string; equipmentId: string };
let b: { fleetId: string; equipmentId: string };
let trailerId: string;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  a = await seedFleet(db, { userId: "user-a" });
  b = await seedFleet(db, { userId: "user-b" });
  const [t] = await db.insert(schema.equipment).values({ fleetId: a.fleetId, unitNumber: "T-9", normalizedUnitNumber: "T-9", type: "trailer" }).returning();
  trailerId = t.id;
});
afterAll(() => close());

describe("schedule store", () => {
  it("applies the default schedule for the unit type once", async () => {
    expect(await applyDefaultSchedule(db, a.fleetId, a.equipmentId)).toEqual({ ok: true, added: DEFAULT_TEMPLATES.tractor.length });
    expect(await applyDefaultSchedule(db, a.fleetId, a.equipmentId)).toEqual({ ok: true, added: 0 });
    expect(await listSchedules(db, a.fleetId, a.equipmentId)).toHaveLength(DEFAULT_TEMPLATES.tractor.length);
  });

  it("adds a custom item and requires at least one trigger", async () => {
    expect(await addSchedule(db, a.fleetId, a.equipmentId, { name: "DPF clean", category: "PM-C", mileageInterval: 250000 })).toMatchObject({ ok: true });
    expect(await addSchedule(db, a.fleetId, a.equipmentId, { name: "Nothing", category: "PM-A" })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("refuses mileage triggers on equipment without an odometer", async () => {
    expect(await addSchedule(db, a.fleetId, trailerId, { name: "Brake check", category: "PM-A", mileageInterval: 10000 }))
      .toMatchObject({ ok: false, code: "invalid" });
    expect(await addSchedule(db, a.fleetId, trailerId, { name: "Brake check", category: "PM-A", timeInterval: 90 })).toMatchObject({ ok: true });
  });

  it("cannot read, add to, edit or delete another fleet's schedule", async () => {
    expect(await listSchedules(db, a.fleetId, b.equipmentId)).toEqual([]);
    expect(await addSchedule(db, a.fleetId, b.equipmentId, { name: "x", category: "PM-A", timeInterval: 30 })).toMatchObject({ ok: false, code: "not-found" });
    await applyDefaultSchedule(db, b.fleetId, b.equipmentId);
    const [theirs] = await listSchedules(db, b.fleetId, b.equipmentId);
    expect(await updateSchedule(db, a.fleetId, theirs.id, { enabled: false })).toMatchObject({ ok: false, code: "not-found" });
    expect(await deleteSchedule(db, a.fleetId, theirs.id)).toMatchObject({ ok: false, code: "not-found" });
    expect((await listSchedules(db, b.fleetId, b.equipmentId))[0].enabled).toBe(true);
  });

  it("pauses and edits intervals", async () => {
    const [item] = await listSchedules(db, a.fleetId, a.equipmentId);
    expect(await updateSchedule(db, a.fleetId, item.id, { enabled: false, mileageInterval: 20000 })).toMatchObject({ ok: true });
    const after = (await listSchedules(db, a.fleetId, a.equipmentId)).find((s) => s.id === item.id);
    expect(after).toMatchObject({ enabled: false, mileageInterval: 20000 });
  });

  it("replaces schedules in place by name so linked service_records keep their schedule_id and last-service baseline", async () => {
    const [existing] = await listSchedules(db, a.fleetId, a.equipmentId);
    const logged = await logService(db, { fleetId: a.fleetId, userId: "user-a" }, {
      equipmentId: a.equipmentId,
      scheduleId: existing.id,
      date: "2026-10-01",
      reading: 450000,
      cost: 350,
    });
    expect(logged.ok).toBe(true);
    if (!logged.ok) return;

    // Replace with the same name (case-insensitive) at a new interval + one brand-new item.
    const replaced = await acceptSchedules(db, a.fleetId, a.equipmentId, [
      { name: existing.name.toUpperCase(), category: "PM-A", mileageInterval: 25000, timeInterval: 120, description: "OEM updated" },
      { name: "Valve lash adjustment", category: "PM-C", mileageInterval: 150000, timeInterval: null, description: "OEM overhead" },
    ], "replace");
    expect(replaced).toMatchObject({ ok: true, added: 1, updated: 1, skipped: 0 });
    expect(replaced.ok && replaced.removed).toBeGreaterThan(0);

    const after = await listSchedules(db, a.fleetId, a.equipmentId);
    expect(after).toHaveLength(2);
    const updatedRow = after.find((s) => s.id === existing.id);
    expect(updatedRow).toBeDefined();
    expect(updatedRow?.mileageInterval).toBe(25000);
    expect(updatedRow?.lastServiceDate).toBe("2026-10-01");
    expect(updatedRow?.lastServiceMileage).toBe(450000);

    // Service record still points to the same schedule row!
    const [svc] = await db.select().from(schema.serviceRecords).where(eq(schema.serviceRecords.id, logged.record.id));
    expect(svc.scheduleId).toBe(existing.id);

    // Add mode skips existing names and inserts only new ones.
    const added = await acceptSchedules(db, a.fleetId, a.equipmentId, [
      { name: "Valve lash adjustment", category: "PM-C", mileageInterval: 150000, timeInterval: null },
      { name: "Air dryer cartridge", category: "PM-B", mileageInterval: 60000, timeInterval: 365 },
    ], "add");
    expect(added).toEqual({ ok: true, added: 1, updated: 0, removed: 0, skipped: 1 });
  });
});
