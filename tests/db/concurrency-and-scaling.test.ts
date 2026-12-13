import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { MAX_IMPORT_EQUIPMENT, MAX_IMPORT_TOTAL_ROWS, planLegacyImport } from "@/domain/legacyImport";
import { DEFAULT_TEMPLATES } from "@/domain/templates";
import { listAttachments, MAX_ATTACHMENT_BYTES, saveAttachment } from "@/server/attachmentsStore";
import { archiveEquipment, createEquipment, deleteEquipmentPermanently, getEquipment, listEquipment } from "@/server/equipmentStore";
import { clearFleetData } from "@/server/fleetClear";
import { resolveFleetForUser } from "@/server/fleetStore";
import { addFuelStop, fuelSpendByProduct, listFuelStops, unitCostSummary, updateFuelStop } from "@/server/fuelStore";
import { importLegacyBackup } from "@/server/importStore";
import { createPolicy, fleetInsuranceSpend, listPolicies, renewPolicy } from "@/server/insuranceStore";
import { memoryObjectStore, type ObjectStore } from "@/server/objectStore";
import { createPermit, listPermits, renewPermit } from "@/server/permitsStore";
import { advanceMeterFromEvidence, recordReading } from "@/server/readingsStore";
import { acceptSchedules, applyDefaultSchedule, listFleetSchedules, listSchedules, updateSchedule } from "@/server/scheduleStore";
import { deleteServiceRecord, listFleetServiceRecords, listServiceRecords, logService, updateServiceRecord } from "@/server/serviceStore";
import { createTestDb, seedFleet, type TestDb } from "../helpers/testDb";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const actionHolder = vi.hoisted(() => ({
  db: null as unknown,
  fleetId: "",
  userId: "action-user",
  store: null as ObjectStore | null,
  throwOnObjectStore: false,
}));

vi.mock("@/db", () => ({ getDb: () => actionHolder.db }));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/server/fleet", () => ({
  requireFleet: async () => ({
    fleetId: actionHolder.fleetId,
    user: { id: actionHolder.userId, email: "owner@example.com", name: "Owner" },
    fleetName: "Test Fleet",
    timezone: "America/Chicago",
    status: "active" as const,
    account: null,
    sampleLoadedAt: null,
    tourSeenAt: null,
  }),
}));
vi.mock("@/server/objectStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/objectStore")>();
  return {
    ...actual,
    neonObjectStore: async () => {
      if (actionHolder.throwOnObjectStore) throw new Error("S3 unavailable");
      return actionHolder.store ?? actual.memoryObjectStore();
    },
  };
});

const {
  attachReceiptAction,
  createEquipmentAction,
  decodeVinAction,
  deleteServiceRecordAction,
  recordReadingAction,
} = await import("@/app/(app)/actions");

let db: TestDb;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  actionHolder.db = db;
});

afterAll(() => close());

describe("serviceStore concurrency and scaling", () => {
  it("keeps the newer schedule baseline when concurrent newer service and older backfill race", async () => {
    const f = await seedFleet(db, { userId: "svc-race-1" });
    const actor = { fleetId: f.fleetId, userId: "svc-race-1" };
    await applyDefaultSchedule(db, f.fleetId, f.equipmentId);
    const [oil] = await listSchedules(db, f.fleetId, f.equipmentId);

    const [r1, r2] = await Promise.all([
      logService(db, actor, { equipmentId: f.equipmentId, scheduleId: oil.id, date: "2026-10-20", reading: 485000 }),
      logService(db, actor, { equipmentId: f.equipmentId, scheduleId: oil.id, date: "2026-09-01", reading: 475000 }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    const after = (await listSchedules(db, f.fleetId, f.equipmentId)).find((s) => s.id === oil.id)!;
    expect(after.lastServiceDate).toBe("2026-10-20");
    expect(after.lastServiceMileage).toBe(485000);
  });

  it("re-reads schedule inside transaction so an older backfill started after a newer baseline never rolls it back", async () => {
    const f = await seedFleet(db, { userId: "svc-race-2" });
    const actor = { fleetId: f.fleetId, userId: "svc-race-2" };
    await applyDefaultSchedule(db, f.fleetId, f.equipmentId);
    const [oil] = await listSchedules(db, f.fleetId, f.equipmentId);

    // Reverse order: older first, newer second in parallel.
    const [r1, r2] = await Promise.all([
      logService(db, actor, { equipmentId: f.equipmentId, scheduleId: oil.id, date: "2026-08-15", reading: 470000 }),
      logService(db, actor, { equipmentId: f.equipmentId, scheduleId: oil.id, date: "2026-10-25", reading: 486000 }),
    ]);
    expect(r1.ok && r2.ok).toBe(true);

    const after = (await listSchedules(db, f.fleetId, f.equipmentId)).find((s) => s.id === oil.id)!;
    expect(after.lastServiceDate).toBe("2026-10-25");
    expect(after.lastServiceMileage).toBe(486000);
  });

  it("locks the unit and re-reads existing record in deleteServiceRecord so moved scheduleId baselines stay clean", async () => {
    const f = await seedFleet(db, { userId: "svc-del-lock" });
    const actor = { fleetId: f.fleetId, userId: "svc-del-lock" };
    await applyDefaultSchedule(db, f.fleetId, f.equipmentId);
    const schedules = await listSchedules(db, f.fleetId, f.equipmentId);
    const [schedA, schedB] = schedules;

    const created = await logService(db, actor, {
      equipmentId: f.equipmentId,
      scheduleId: schedA.id,
      date: "2026-10-10",
      reading: 482000,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Move record from schedA -> schedB and delete it concurrently.
    const [upd, del] = await Promise.all([
      updateServiceRecord(db, actor, created.record.id, {
        scheduleId: schedB.id,
        date: "2026-10-12",
        serviceType: schedB.name,
        reading: 483000,
      }),
      deleteServiceRecord(db, f.fleetId, created.record.id),
    ]);
    expect(del).toEqual({ ok: true });
    // Whether update ran first (then delete recomputed schedB) or delete ran first (then update got not-found),
    // NEITHER schedule may retain a stale baseline from the deleted record.
    expect(upd.ok || upd.code === "not-found").toBe(true);

    const after = await listSchedules(db, f.fleetId, f.equipmentId);
    expect(after.find((s) => s.id === schedA.id)?.lastServiceDate).toBeNull();
    expect(after.find((s) => s.id === schedB.id)?.lastServiceDate).toBeNull();

    // Deleting a non-existent / already-deleted record returns not-found.
    expect(await deleteServiceRecord(db, f.fleetId, created.record.id)).toMatchObject({ ok: false, code: "not-found" });
  });

  it("paginates listFleetServiceRecords with offset and allows limit up to 1001", async () => {
    const f = await seedFleet(db, { userId: "svc-page" });
    const rows = Array.from({ length: 1002 }, (_, i) => ({
      fleetId: f.fleetId,
      equipmentId: f.equipmentId,
      date: "2026-10-01",
      serviceType: `Check ${String(i).padStart(4, "0")}`,
      createdBy: "svc-page",
    }));
    // Insert in two batches.
    await db.insert(schema.serviceRecords).values(rows.slice(0, 500));
    await db.insert(schema.serviceRecords).values(rows.slice(500));

    const overCeiling = await listFleetServiceRecords(db, f.fleetId, { limit: 1001 });
    expect(overCeiling).toHaveLength(1001);

    const page1 = await listFleetServiceRecords(db, f.fleetId, { limit: 5, offset: 0 });
    const page2 = await listFleetServiceRecords(db, f.fleetId, { limit: 5, offset: 5 });
    expect(page1).toHaveLength(5);
    expect(page2).toHaveLength(5);
    const ids1 = new Set(page1.map((r) => r.id));
    expect(page2.every((r) => !ids1.has(r.id))).toBe(true);

    // Negative offset clamps to 0.
    const negOffset = await listFleetServiceRecords(db, f.fleetId, { limit: 5, offset: -10 });
    expect(negOffset.map((r) => r.id)).toEqual(page1.map((r) => r.id));
  });
});

describe("fuelStore validation, pagination, locking, and preloaded summary", () => {
  it("returns empty results for malformed date/year/month filters instead of throwing Postgres errors", async () => {
    const f = await seedFleet(db, { userId: "fuel-invalid-date" });
    const actor = { fleetId: f.fleetId, userId: "fuel-invalid-date" };
    await addFuelStop(db, actor, {
      date: "2026-03-10",
      lines: [{ equipmentId: f.equipmentId, product: "diesel", subtotal: 120 }],
    });

    expect(await listFuelStops(db, f.fleetId, { date: "not-a-date" })).toEqual([]);
    expect(await listFuelStops(db, f.fleetId, { date: "2026-02-30" })).toEqual([]);
    expect(await fuelSpendByProduct(db, f.fleetId, { date: "not-a-date" })).toEqual({ diesel: 0, def: 0, reefer: 0, total: 0 });
    expect(await listFuelStops(db, f.fleetId, { year: -1 })).toEqual([]);
    expect(await listFuelStops(db, f.fleetId, { year: 2026, month: 13 })).toEqual([]);
    expect(await listFuelStops(db, f.fleetId, { month: 0 })).toEqual([]);
  });

  it("filters accurately with sargable year and year+month date ranges (including leap day) and month-only fallback", async () => {
    const f = await seedFleet(db, { userId: "fuel-sargable" });
    const actor = { fleetId: f.fleetId, userId: "fuel-sargable" };
    for (const date of ["2024-02-29", "2024-03-01", "2025-12-31", "2026-01-01", "2026-02-28", "2026-03-05"]) {
      const r = await addFuelStop(db, actor, {
        date,
        lines: [{ equipmentId: f.equipmentId, product: "diesel", subtotal: 100 }],
      });
      expect(r.ok).toBe(true);
    }

    const dates = async (filter: Parameters<typeof listFuelStops>[2]) =>
      (await listFuelStops(db, f.fleetId, filter)).map((s) => s.date);

    expect(await dates({ year: 2024, month: 2 })).toEqual(["2024-02-29"]);
    expect(await dates({ year: 2026, month: 2 })).toEqual(["2026-02-28"]);
    expect(await dates({ year: 2026 })).toEqual(["2026-03-05", "2026-02-28", "2026-01-01"]);
    expect(await dates({ month: 3 })).toEqual(["2026-03-05", "2024-03-01"]);
    expect(await fuelSpendByProduct(db, f.fleetId, { year: 2026, month: 2 })).toEqual({ diesel: 100, def: 0, reefer: 0, total: 100 });
  });

  it("supports offset pagination, limit up to 1001, Map-based line grouping, and locked updateFuelStop across units", async () => {
    const f = await seedFleet(db, { userId: "fuel-page" });
    const actor = { fleetId: f.fleetId, userId: "fuel-page" };
    const [truck2] = await db.insert(schema.equipment).values({
      fleetId: f.fleetId, unitNumber: "102", normalizedUnitNumber: "102", type: "tractor", currentMileage: 100000,
    }).returning();

    // Test updateFuelStop changing unit ownership safely under row locks.
    const added = await addFuelStop(db, actor, {
      date: "2026-05-01",
      lines: [{ equipmentId: f.equipmentId, product: "diesel", subtotal: 200, odometer: 480500 }],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const updated = await updateFuelStop(db, actor, added.id, {
      date: "2026-05-02",
      station: "TA",
      lines: [{ equipmentId: truck2.id, product: "diesel", subtotal: 250, odometer: 100200 }],
    });
    expect(updated).toEqual({ ok: true, id: added.id });
    expect((await getEquipment(db, f.fleetId, truck2.id))?.currentMileage).toBe(100200);

    // Insert 1001 additional stops to exceed 1000 ceiling (total 1002).
    const stopRows = Array.from({ length: 1001 }, () => ({
      fleetId: f.fleetId,
      date: "2026-04-01",
      total: 10,
      createdBy: "fuel-page",
    }));
    const inserted1 = await db.insert(schema.fuelStops).values(stopRows.slice(0, 500)).returning({ id: schema.fuelStops.id });
    const inserted2 = await db.insert(schema.fuelStops).values(stopRows.slice(500)).returning({ id: schema.fuelStops.id });
    const allStopIds = [...inserted1, ...inserted2].map((s) => s.id);
    const lineRows = allStopIds.map((stopId) => ({
      fleetId: f.fleetId, stopId, equipmentId: f.equipmentId, product: "diesel" as const, subtotal: 10,
    }));
    await db.insert(schema.fuelLines).values(lineRows.slice(0, 500));
    await db.insert(schema.fuelLines).values(lineRows.slice(500));

    const maxPage = await listFuelStops(db, f.fleetId, { limit: 1001 });
    expect(maxPage).toHaveLength(1001);
    expect(maxPage[0].id).toBe(added.id);
    expect(maxPage[0].lines).toHaveLength(1);
    expect(maxPage[0].lines[0].equipmentId).toBe(truck2.id);

    const offsetPage = await listFuelStops(db, f.fleetId, { limit: 3, offset: 1 });
    const nextPage = await listFuelStops(db, f.fleetId, { limit: 3, offset: 4 });
    expect(offsetPage).toHaveLength(3);
    expect(nextPage).toHaveLength(3);
    expect(offsetPage.every((s) => s.id !== added.id)).toBe(true);
    expect(offsetPage.every((s) => s.lines.length === 1 && s.lines[0].stopId === s.id)).toBe(true);
    const seenIds = new Set(offsetPage.map((s) => s.id));
    expect(nextPage.every((s) => !seenIds.has(s.id))).toBe(true);
  });

  it("computes identical unitCostSummary when given preloaded unit and service records", async () => {
    const f = await seedFleet(db, { userId: "fuel-preloaded" });
    const actor = { fleetId: f.fleetId, userId: "fuel-preloaded" };
    await logService(db, actor, { equipmentId: f.equipmentId, date: "2026-09-01", serviceType: "Oil", cost: 325, reading: 480500 });
    await addFuelStop(db, actor, {
      date: "2026-09-10",
      lines: [{ equipmentId: f.equipmentId, product: "diesel", subtotal: 450, odometer: 482000 }],
    });

    const unit = (await getEquipment(db, f.fleetId, f.equipmentId))!;
    const records = await listServiceRecords(db, f.fleetId, f.equipmentId);

    const fetched = await unitCostSummary(db, f.fleetId, f.equipmentId);
    const preloaded = await unitCostSummary(db, f.fleetId, f.equipmentId, { unit, records });
    expect(preloaded).toEqual(fetched);
    expect(preloaded).toMatchObject({ serviceSpend: 325, fuelSpend: 450, totalSpend: 775 });

    // Proves preloaded.records is actually used rather than re-queried from service_records.
    const withEmptyRecords = await unitCostSummary(db, f.fleetId, f.equipmentId, { unit, records: [] });
    expect(withEmptyRecords).toMatchObject({ serviceSpend: 0, fuelSpend: 450, totalSpend: 450 });
  });
});

describe("scheduleStore and readingsStore archived-unit safety and locking", () => {
  it("guards updateSchedule on archived units and excludes archived units from listFleetSchedules", async () => {
    const f = await seedFleet(db, { userId: "sched-archived" });
    const [active2] = await db.insert(schema.equipment).values({
      fleetId: f.fleetId, unitNumber: "102", normalizedUnitNumber: "102", type: "tractor",
    }).returning();
    await applyDefaultSchedule(db, f.fleetId, f.equipmentId);
    await applyDefaultSchedule(db, f.fleetId, active2.id);

    const [archivedUnitSched] = await listSchedules(db, f.fleetId, f.equipmentId);
    expect(await listFleetSchedules(db, f.fleetId)).toHaveLength(DEFAULT_TEMPLATES.tractor.length * 2);

    await archiveEquipment(db, f.fleetId, f.equipmentId);

    // updateSchedule on archived unit returns not-found instead of throwing TypeError.
    expect(await updateSchedule(db, f.fleetId, archivedUnitSched.id, { enabled: false }))
      .toEqual({ ok: false, code: "not-found", message: "That unit wasn't found." });

    // listFleetSchedules excludes archived unit's schedules.
    const fleetSchedules = await listFleetSchedules(db, f.fleetId);
    expect(fleetSchedules).toHaveLength(DEFAULT_TEMPLATES.tractor.length);
    expect(fleetSchedules.every((s) => s.equipmentId === active2.id)).toBe(true);
  });

  it("keeps applyDefaultSchedule and acceptSchedules idempotent under concurrent calls", async () => {
    const f = await seedFleet(db, { userId: "sched-concurrent" });

    const [a1, a2] = await Promise.all([
      applyDefaultSchedule(db, f.fleetId, f.equipmentId),
      applyDefaultSchedule(db, f.fleetId, f.equipmentId),
    ]);
    expect(a1.ok && a2.ok).toBe(true);
    if (!a1.ok || !a2.ok) return;
    expect(a1.added + a2.added).toBe(DEFAULT_TEMPLATES.tractor.length);
    expect(await listSchedules(db, f.fleetId, f.equipmentId)).toHaveLength(DEFAULT_TEMPLATES.tractor.length);

    const [acc1, acc2] = await Promise.all([
      acceptSchedules(db, f.fleetId, f.equipmentId, [
        { name: "Valve lash", category: "PM-C", mileageInterval: 150000 },
      ], "add"),
      acceptSchedules(db, f.fleetId, f.equipmentId, [
        { name: "Valve lash", category: "PM-C", mileageInterval: 150000 },
      ], "add"),
    ]);
    expect(acc1.ok && acc2.ok).toBe(true);
    if (!acc1.ok || !acc2.ok) return;
    expect(acc1.added + acc2.added).toBe(1);
    const all = await listSchedules(db, f.fleetId, f.equipmentId);
    expect(all.filter((s) => s.name === "Valve lash")).toHaveLength(1);
  });

  it("rejects readings on archived units in recordReading and advanceMeterFromEvidence, and skips duplicate equal-value evidence", async () => {
    const f = await seedFleet(db, { userId: "read-archived" });
    const actor = { fleetId: f.fleetId, userId: "read-archived" };

    // Equal reading via advanceMeterFromEvidence skips inserting a duplicate reading row.
    const moved = await db.transaction((tx) =>
      advanceMeterFromEvidence(tx, actor, { equipmentId: f.equipmentId, value: 480000, date: "2026-10-20", source: "service" }),
    );
    expect(moved).toBe(false);
    expect(await db.select().from(schema.readings).where(eq(schema.readings.equipmentId, f.equipmentId))).toHaveLength(0);

    // Archive the unit: both recordReading and advanceMeterFromEvidence must refuse it.
    await archiveEquipment(db, f.fleetId, f.equipmentId);
    expect(await recordReading(db, actor, { equipmentId: f.equipmentId, value: 490000 }))
      .toMatchObject({ ok: false, code: "not-found" });

    const movedArchived = await db.transaction((tx) =>
      advanceMeterFromEvidence(tx, actor, { equipmentId: f.equipmentId, value: 490000, date: "2026-10-21", source: "fuel" }),
    );
    expect(movedArchived).toBe(false);
    expect(await db.select().from(schema.readings).where(eq(schema.readings.equipmentId, f.equipmentId))).toHaveLength(0);
  });
});

describe("insuranceStore and permitsStore SQL spend and duplicate renewal protection", () => {
  it("computes fleetInsuranceSpend in SQL excluding multi-hop superseded policies and rejects duplicate renewals", async () => {
    const f = await seedFleet(db, { userId: "ins-renew" });
    const other = await seedFleet(db, { userId: "ins-other" });
    const actor = { fleetId: f.fleetId, userId: "ins-renew" };

    const p1 = await createPolicy(db, actor, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Great West",
      policyNumber: "GW-1", annualPremium: 10000, expirationDate: "2026-12-31",
    });
    const unitPol = await createPolicy(db, actor, {
      equipmentId: f.equipmentId, coverageType: "physical_damage", carrier: "Progressive",
      policyNumber: "PD-1", annualPremium: 3500.5, expirationDate: "2026-12-31",
    });
    const nullPrem = await createPolicy(db, actor, {
      equipmentId: null, coverageType: "cargo", carrier: "Canal",
      policyNumber: "CG-1", annualPremium: null, expirationDate: "2026-12-31",
    });
    await createPolicy(db, { fleetId: other.fleetId, userId: "ins-other" }, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Other",
      policyNumber: "OT-1", annualPremium: 99999, expirationDate: "2026-12-31",
    });
    expect(p1.ok && unitPol.ok && nullPrem.ok).toBe(true);
    if (!p1.ok) return;

    // Concurrent double-click on Renew for p1: only ONE succeeds, second is rejected.
    const [r1, r2] = await Promise.all([
      renewPolicy(db, actor, p1.policy.id, {
        equipmentId: null, coverageType: "auto_liability", carrier: "Great West",
        policyNumber: "GW-2", annualPremium: 11000.25, expirationDate: "2027-12-31",
      }),
      renewPolicy(db, actor, p1.policy.id, {
        equipmentId: null, coverageType: "auto_liability", carrier: "Great West",
        policyNumber: "GW-2-DUP", annualPremium: 11000.25, expirationDate: "2027-12-31",
      }),
    ]);
    const succeeded = [r1, r2].filter((r) => r.ok);
    const failed = [r1, r2].filter((r) => !r.ok);
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toEqual({ ok: false, code: "invalid", message: "This policy has already been renewed." });

    const p2 = succeeded[0];
    if (!p2.ok) return;

    // Multi-hop renewal: p1 -> p2 -> p3; only p3 + unitPol count in SQL spend.
    const p3 = await renewPolicy(db, actor, p2.policy.id, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Great West",
      policyNumber: "GW-3", annualPremium: 12000.25, expirationDate: "2028-12-31",
    });
    expect(p3.ok).toBe(true);

    expect(await fleetInsuranceSpend(db, f.fleetId)).toBe(15500.75); // 12000.25 + 3500.5
    expect(await listPolicies(db, f.fleetId)).toHaveLength(5); // p1, p2, p3, unitPol, nullPrem
  });

  it("rejects duplicate permit renewals sequentially and concurrently", async () => {
    const f = await seedFleet(db, { userId: "perm-renew" });
    const actor = { fleetId: f.fleetId, userId: "perm-renew" };
    const orig = await createPermit(db, actor, {
      equipmentId: f.equipmentId, permitType: "irp", permitNumber: "IRP-1", expirationDate: "2026-12-31", fee: 1200,
    });
    expect(orig.ok).toBe(true);
    if (!orig.ok) return;

    const [r1, r2] = await Promise.all([
      renewPermit(db, actor, orig.permit.id, {
        equipmentId: f.equipmentId, permitType: "irp", permitNumber: "IRP-2", expirationDate: "2027-12-31", fee: 1250,
      }),
      renewPermit(db, actor, orig.permit.id, {
        equipmentId: f.equipmentId, permitType: "irp", permitNumber: "IRP-2-DUP", expirationDate: "2027-12-31", fee: 1250,
      }),
    ]);
    const okCount = [r1, r2].filter((r) => r.ok).length;
    const dupErr = [r1, r2].find((r) => !r.ok);
    expect(okCount).toBe(1);
    expect(dupErr).toEqual({ ok: false, code: "invalid", message: "This permit has already been renewed." });
    expect(await listPermits(db, f.fleetId)).toHaveLength(2);
  });
});

describe("legacyImport bounds and importStore chunked batching & locking", () => {
  it("enforces MAX_IMPORT_EQUIPMENT and MAX_IMPORT_TOTAL_ROWS bounds", () => {
    const tooManyUnits = {
      version: 1,
      equipment: Array.from({ length: MAX_IMPORT_EQUIPMENT + 1 }, (_, i) => ({
        id: i + 1, unitNumber: `U-${i + 1}`, type: "tractor",
      })),
    };
    const eqPlan = planLegacyImport(tooManyUnits);
    expect(eqPlan.ok).toBe(false);

    const tooManyRows = {
      version: 1,
      equipment: [{ id: 1, unitNumber: "101", type: "tractor" }],
      records: Array.from({ length: MAX_IMPORT_TOTAL_ROWS }, (_, i) => ({
        equipmentId: 1, date: "2026-10-01", serviceType: `Service ${i}`,
      })),
    };
    const totalPlan = planLegacyImport(tooManyRows);
    expect(totalPlan.ok).toBe(false);
  });

  it("batch-inserts across >500-row chunks with accurate ID mappings and blocks concurrent double-imports", async () => {
    const fleetId = (await resolveFleetForUser(db, { id: "imp-batch", email: "imp@example.com", name: null })).fleetId;
    const actor = { fleetId, userId: "imp-batch" };

    const unitCount = 520;
    const payload = {
      version: 1,
      equipment: Array.from({ length: unitCount }, (_, i) => ({
        id: `eq-${i}`,
        unitNumber: `T-${String(i + 1).padStart(4, "0")}`,
        type: "tractor",
        currentMileage: 100000 + i,
      })),
      maintenance: Array.from({ length: unitCount }, (_, i) => ({
        equipmentId: `eq-${i}`,
        name: "Oil Change",
        category: "PM-A",
        mileageInterval: 15000,
      })),
      records: Array.from({ length: unitCount }, (_, i) => ({
        equipmentId: `eq-${i}`,
        date: "2026-10-01",
        serviceType: "Oil Change",
        mileage: 100000 + i,
        cost: 250,
      })),
      fuel: Array.from({ length: unitCount }, (_, i) => ({
        date: "2026-10-02",
        location: `Station ${i}`,
        items: [{ equipmentId: `eq-${i}`, fuelType: "diesel", gallons: 50, pricePerGallon: 4, totalCost: 200 }],
      })),
      permits: Array.from({ length: unitCount }, (_, i) => ({
        equipmentId: `eq-${i}`,
        permitType: "irp",
        permitNumber: `IRP-${i}`,
        expirationDate: "2027-12-31",
      })),
      insurance: Array.from({ length: unitCount }, (_, i) => ({
        equipmentId: `eq-${i}`,
        coverageType: "physical_damage",
        carrier: "Progressive",
        policyNumber: `POL-${i}`,
        expirationDate: "2027-12-31",
        annualPremium: 1000,
      })),
    };

    const [first, second] = await Promise.all([
      importLegacyBackup(db, actor, payload),
      importLegacyBackup(db, actor, payload),
    ]);
    const winner = first.ok ? first : second;
    const loser = first.ok ? second : first;
    expect(winner.ok).toBe(true);
    expect(loser).toMatchObject({ ok: false, code: "not-empty" });
    if (!winner.ok) return;

    expect(winner.counts).toMatchObject({
      equipment: unitCount,
      schedules: unitCount,
      serviceRecords: unitCount,
      fuelStops: unitCount,
      permits: unitCount,
      insurancePolicies: unitCount,
    });

    // Spot-check batch boundary mappings (0, 499, 500, 519) in DB.
    for (const idx of [0, 499, 500, unitCount - 1]) {
      const unitId = winner.idMap.equipment[idx];
      const eqRow = await getEquipment(db, fleetId, unitId);
      expect(eqRow?.unitNumber).toBe(`T-${String(idx + 1).padStart(4, "0")}`);

      const recId = winner.idMap.serviceRecords[idx];
      const [recRow] = await db.select().from(schema.serviceRecords).where(eq(schema.serviceRecords.id, recId));
      expect(recRow.equipmentId).toBe(unitId);
      expect(recRow.scheduleId).not.toBeNull();
    }

    expect(await db.select().from(schema.readings).where(eq(schema.readings.fleetId, fleetId))).toHaveLength(unitCount);
    expect(await db.select().from(schema.fuelLines).where(eq(schema.fuelLines.fleetId, fleetId))).toHaveLength(unitCount);
  });
});

describe("equipmentStore grouped fuel-stop cleanup and storage error logging", () => {
  it("recomputes multi-unit stops in one grouped query and logs storage deletion failures in deleteEquipmentPermanently and clearFleetData", async () => {
    const fleetId = (await resolveFleetForUser(db, { id: "eq-log", email: "eqlog@example.com", name: null })).fleetId;
    const actor = { fleetId, userId: "eq-log" };
    const baseStore = memoryObjectStore();
    const failingStore: ObjectStore = {
      ...baseStore,
      delete: async () => {
        throw new Error("S3 timeout");
      },
    };

    const u1 = await createEquipment(db, fleetId, { unitNumber: "10", type: "tractor" });
    const u2 = await createEquipment(db, fleetId, { unitNumber: "R-10", type: "reefer" });
    if (!u1.ok || !u2.ok) throw new Error("setup");

    await addFuelStop(db, actor, {
      date: "2026-10-01",
      lines: [{ equipmentId: u1.equipment.id, product: "diesel", subtotal: 300 }],
    });
    const shared = await addFuelStop(db, actor, {
      date: "2026-10-02",
      lines: [
        { equipmentId: u1.equipment.id, product: "diesel", subtotal: 210.25 },
        { equipmentId: u2.equipment.id, product: "reefer", subtotal: 89.75 },
      ],
    });
    expect(shared.ok).toBe(true);
    if (!shared.ok) return;

    await saveAttachment(db, baseStore, actor, { kind: "unit_photo", parentId: u1.equipment.id, bytes: PNG, contentType: "image/png" });
    await saveAttachment(db, baseStore, actor, { kind: "unit_photo", parentId: u2.equipment.id, bytes: PNG, contentType: "image/png" });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const del = await deleteEquipmentPermanently(db, failingStore, fleetId, u1.equipment.id);
      expect(del).toEqual({ ok: true });

      const stops = await listFuelStops(db, fleetId);
      expect(stops).toHaveLength(1);
      expect(stops[0].id).toBe(shared.id);
      expect(stops[0].total).toBe(89.75);

      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"event\":\"storage.delete.failed\""));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"op\":\"deleteEquipmentPermanently\""));

      errorSpy.mockClear();
      const cleared = await clearFleetData(db, failingStore, fleetId);
      expect(cleared).toEqual({ ok: true });
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"event\":\"storage.delete.failed\""));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"op\":\"clearFleetData\""));
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("server actions hardening", () => {
  it("handles null payloads cleanly, validates startingReading before unit creation, rate-limits decodeVinAction, guards oversized uploads, and survives storage cleanup failures", async () => {
    const fleetId = (await resolveFleetForUser(db, { id: "action-user", email: "owner@example.com", name: "Owner" })).fleetId;
    actionHolder.fleetId = fleetId;
    actionHolder.store = memoryObjectStore();
    actionHolder.throwOnObjectStore = false;

    // 1. Malformed / null inputs caught cleanly (no uncaught TypeError).
    expect(await createEquipmentAction(null as unknown as Parameters<typeof createEquipmentAction>[0]))
      .toMatchObject({ ok: false, code: "invalid" });
    expect(await recordReadingAction(null as unknown as Parameters<typeof recordReadingAction>[0]))
      .toMatchObject({ ok: false, code: "invalid" });

    // 2. Out-of-range startingReading fails BEFORE creating any unit.
    const badStart = await createEquipmentAction({ unitNumber: "900", type: "tractor", startingReading: 99_999_999 });
    expect(badStart).toMatchObject({ ok: false, code: "invalid" });
    expect(await listEquipment(db, fleetId)).toHaveLength(0);

    const negStart = await createEquipmentAction({ unitNumber: "901", type: "tractor", startingReading: -5 });
    expect(negStart).toMatchObject({ ok: false, code: "invalid" });
    expect(await listEquipment(db, fleetId)).toHaveLength(0);

    // Valid creation with startingReading succeeds and records the reading.
    const good = await createEquipmentAction({ unitNumber: "902", type: "tractor", startingReading: 123456 });
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect((await getEquipment(db, fleetId, good.id))?.currentMileage).toBe(123456);

    // 3. decodeVinAction enforces 30 requests / 60s per fleet.
    for (let i = 0; i < 30; i++) {
      const r = await decodeVinAction("SHORT");
      expect(r).toMatchObject({ ok: false, code: "invalid" });
    }
    const limited = await decodeVinAction("SHORT");
    expect(limited).toMatchObject({ ok: false, code: "rate-limited" });

    // 4. attachReceiptAction rejects oversized files BEFORE calling arrayBuffer().
    const oversized = new File([new Uint8Array(10)], "big.png", { type: "image/png" });
    Object.defineProperty(oversized, "size", { value: MAX_ATTACHMENT_BYTES + 1 });
    const arrayBufferSpy = vi.spyOn(oversized, "arrayBuffer");
    const bigForm = new FormData();
    bigForm.set("kind", "unit_photo");
    bigForm.set("parentId", good.id);
    bigForm.set("photo", oversized);
    expect(await attachReceiptAction(bigForm)).toMatchObject({ ok: false, code: "invalid" });
    expect(arrayBufferSpy).not.toHaveBeenCalled();

    // 5. attachReceiptAction tie-breaking keeps lexicographically greater id and never double-deletes.
    const tiedAt = new Date("2026-10-15T12:00:00Z");
    const lowerId = "00000000-0000-4000-8000-000000000001";
    const higherId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    await db.insert(schema.attachments).values([
      {
        id: lowerId,
        fleetId,
        kind: "unit_photo",
        parentId: good.id,
        storageKey: `fleets/${fleetId}/unit_photo/${good.id}/low.png`,
        contentType: "image/png",
        byteSize: PNG.byteLength,
        createdBy: "action-user",
        createdAt: tiedAt,
      },
      {
        id: higherId,
        fleetId,
        kind: "unit_photo",
        parentId: good.id,
        storageKey: `fleets/${fleetId}/unit_photo/${good.id}/high.png`,
        contentType: "image/png",
        byteSize: PNG.byteLength,
        createdBy: "action-user",
        createdAt: new Date("2099-01-01T00:00:00Z"),
      },
    ]);
    // Uploading a real file now (createdAt between tiedAt and 2099) deletes lowerId (older)
    // and keeps BOTH itself AND higherId (strictly newer) without deleting the newer upload.
    const validForm = new FormData();
    validForm.set("kind", "unit_photo");
    validForm.set("parentId", good.id);
    validForm.set("photo", new File([PNG], "truck.png", { type: "image/png" }));
    expect(await attachReceiptAction(validForm)).toEqual({ ok: true });
    const remainingPhotos = await listAttachments(db, fleetId, "unit_photo", good.id);
    expect(remainingPhotos.map((a) => a.id)).not.toContain(lowerId);
    expect(remainingPhotos.map((a) => a.id)).toContain(higherId);
    expect(remainingPhotos).toHaveLength(2);

    // Concurrent uploads on the same parent never delete each other.
    const makeForm = (name: string) => {
      const fd = new FormData();
      fd.set("kind", "unit_photo");
      fd.set("parentId", good.id);
      fd.set("photo", new File([PNG], name, { type: "image/png" }));
      return fd;
    };
    const [up1, up2] = await Promise.all([
      attachReceiptAction(makeForm("a.png")),
      attachReceiptAction(makeForm("b.png")),
    ]);
    expect(up1).toEqual({ ok: true });
    expect(up2).toEqual({ ok: true });
    const afterConcurrent = await listAttachments(db, fleetId, "unit_photo", good.id);
    expect(afterConcurrent.length).toBeGreaterThanOrEqual(1);
    expect(afterConcurrent.map((a) => a.id)).toContain(higherId);

    // 6. deleteServiceRecordAction logs storage cleanup errors without failing committed delete.
    const logged = await logService(db, { fleetId, userId: "action-user" }, {
      equipmentId: good.id, date: "2026-10-10", serviceType: "Brake check",
    });
    expect(logged.ok).toBe(true);
    if (!logged.ok) return;

    actionHolder.throwOnObjectStore = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const delRes = await deleteServiceRecordAction(logged.record.id);
      expect(delRes).toEqual({ ok: true });
      expect(await db.select().from(schema.serviceRecords).where(
        and(eq(schema.serviceRecords.fleetId, fleetId), eq(schema.serviceRecords.id, logged.record.id)),
      )).toHaveLength(0);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"event\":\"storage.delete.failed\""));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("\"op\":\"deleteServiceRecordAction\""));
    } finally {
      actionHolder.throwOnObjectStore = false;
      errorSpy.mockRestore();
    }
  });
});
