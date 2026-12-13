import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createPermit, deletePermit, fleetPermitSpend, getPermit, listPermits, listUnitPermits, renewPermit, updatePermit } from "@/server/permitsStore";
import { createTestDb, seedFleet, type TestDb } from "../helpers/testDb";

let db: TestDb;
let close: () => Promise<void>;
let a: { fleetId: string; equipmentId: string };
let b: { fleetId: string; equipmentId: string };
let trailerA: string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  a = await seedFleet(db, { userId: "user-a", unit: "101" });
  b = await seedFleet(db, { userId: "user-b", unit: "201" });
  const [tr] = await db.insert(schema.equipment).values({
    fleetId: a.fleetId, unitNumber: "T-10", normalizedUnitNumber: "T-10", type: "trailer",
  }).returning();
  trailerA = tr.id;
});
afterAll(() => close());

describe("permitsStore", () => {
  it("creates, edits, renews, lists, sums spend, and deletes permits with tenant isolation", async () => {
    const actorA = { fleetId: a.fleetId, userId: "user-a" };
    const actorB = { fleetId: b.fleetId, userId: "user-b" };

    // Rejects incompatible equipment type
    const badType = await createPermit(db, actorA, {
      equipmentId: trailerA, permitType: "ifta", permitNumber: "IFTA-BAD", expirationDate: "2027-01-01",
    });
    expect(badType).toMatchObject({ ok: false, code: "invalid" });

    // Rejects cross-fleet unit
    const crossUnit = await createPermit(db, actorA, {
      equipmentId: b.equipmentId, permitType: "ifta", permitNumber: "IFTA-X", expirationDate: "2027-01-01",
    });
    expect(crossUnit).toMatchObject({ ok: false, code: "not-found" });

    // Create valid tractor permit
    const created = await createPermit(db, actorA, {
      equipmentId: a.equipmentId, permitType: "irp", permitNumber: "IRP-2026-101", jurisdiction: "TX",
      issueDate: "2026-01-01", expirationDate: "2026-12-31", fee: 1850,
    });
    if (!created.ok) throw new Error(created.message);

    // Tenant B cannot see, update, renew, or delete Tenant A's permit
    expect(await getPermit(db, b.fleetId, created.permit.id)).toBeNull();
    expect(await listPermits(db, b.fleetId)).toEqual([]);
    expect(await updatePermit(db, b.fleetId, created.permit.id, {
      equipmentId: b.equipmentId, permitType: "irp", permitNumber: "HACK", expirationDate: "2027-01-01",
    })).toMatchObject({ ok: false, code: "not-found" });
    expect(await renewPermit(db, actorB, created.permit.id, {
      equipmentId: b.equipmentId, permitType: "irp", permitNumber: "HACK", expirationDate: "2027-12-31",
    })).toMatchObject({ ok: false, code: "not-found" });
    expect(await deletePermit(db, b.fleetId, created.permit.id)).toMatchObject({ ok: false, code: "not-found" });

    // Edit permit
    const edited = await updatePermit(db, a.fleetId, created.permit.id, {
      equipmentId: a.equipmentId, permitType: "irp", permitNumber: "IRP-2026-101-REV", jurisdiction: "TX",
      issueDate: "2026-01-01", expirationDate: "2026-12-31", fee: 1900, notes: "Updated plate",
    });
    if (!edited.ok) throw new Error(edited.message);
    expect(edited.permit.permitNumber).toBe("IRP-2026-101-REV");
    expect(edited.permit.fee).toBe(1900);

    // Renew permit -> creates linked new row
    const renewed = await renewPermit(db, actorA, created.permit.id, {
      equipmentId: a.equipmentId, permitType: "irp", permitNumber: "IRP-2027-101", jurisdiction: "TX",
      issueDate: "2027-01-01", expirationDate: "2027-12-31", fee: 1950,
    });
    if (!renewed.ok) throw new Error(renewed.message);
    expect(renewed.permit.renewedFromId).toBe(created.permit.id);

    expect(await listUnitPermits(db, a.fleetId, a.equipmentId)).toHaveLength(2);
    expect(await fleetPermitSpend(db, a.fleetId)).toBe(3850);
    expect(await fleetPermitSpend(db, b.fleetId)).toBe(0);

    // Delete old permit sets renewedFromId to null without deleting the new one
    expect(await deletePermit(db, a.fleetId, created.permit.id)).toEqual({ ok: true });
    const remaining = await getPermit(db, a.fleetId, renewed.permit.id);
    expect(remaining?.renewedFromId).toBeNull();
    expect(await fleetPermitSpend(db, a.fleetId)).toBe(1950);
  });
});
