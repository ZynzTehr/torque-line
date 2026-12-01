import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createPolicy, deletePolicy, fleetInsuranceSpend, getPolicy, listPolicies, listPoliciesForUnit, renewPolicy, updatePolicy } from "@/server/insuranceStore";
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

describe("insuranceStore", () => {
  it("handles fleet-wide and unit-specific policies, renewals without double-counting premium, and tenant isolation", async () => {
    const actorA = { fleetId: a.fleetId, userId: "user-a" };
    const actorB = { fleetId: b.fleetId, userId: "user-b" };

    // Incompatible scope rejected
    expect(await createPolicy(db, actorA, {
      equipmentId: trailerA, coverageType: "bobtail_ntl", carrier: "Canal", policyNumber: "NTL-1", expirationDate: "2027-01-01",
    })).toMatchObject({ ok: false, code: "invalid" });

    // Cross-fleet unit rejected
    expect(await createPolicy(db, actorA, {
      equipmentId: b.equipmentId, coverageType: "physical_damage", carrier: "Progressive", policyNumber: "PD-X", expirationDate: "2027-01-01",
    })).toMatchObject({ ok: false, code: "not-found" });

    // Master auto liability policy
    const master = await createPolicy(db, actorA, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Great West", policyNumber: "GW-2026",
      coverageLimit: 1000000, deductible: 2500, annualPremium: 14000, effectiveDate: "2026-01-01", expirationDate: "2026-12-31",
    });
    if (!master.ok) throw new Error(master.message);

    // Unit-specific physical damage policy
    const unitPol = await createPolicy(db, actorA, {
      equipmentId: a.equipmentId, coverageType: "physical_damage", carrier: "Progressive", policyNumber: "PGR-101",
      coverageLimit: 90000, deductible: 1000, annualPremium: 4200, effectiveDate: "2026-01-01", expirationDate: "2026-12-31",
    });
    if (!unitPol.ok) throw new Error(unitPol.message);

    // Tenant isolation
    expect(await getPolicy(db, b.fleetId, master.policy.id)).toBeNull();
    expect(await listPolicies(db, b.fleetId)).toEqual([]);
    expect(await updatePolicy(db, b.fleetId, master.policy.id, {
      coverageType: "auto_liability", carrier: "Hack", policyNumber: "HACK", expirationDate: "2027-01-01",
    })).toMatchObject({ ok: false, code: "not-found" });
    expect(await renewPolicy(db, actorB, master.policy.id, {
      coverageType: "auto_liability", carrier: "Hack", policyNumber: "HACK", expirationDate: "2027-12-31",
    })).toMatchObject({ ok: false, code: "not-found" });
    expect(await deletePolicy(db, b.fleetId, master.policy.id)).toMatchObject({ ok: false, code: "not-found" });

    // Unit policies list includes BOTH unit-specific policy and master fleet policy
    expect(await listPoliciesForUnit(db, a.fleetId, a.equipmentId)).toHaveLength(2);
    expect(await listPoliciesForUnit(db, a.fleetId, trailerA)).toHaveLength(1); // master only

    // Renew master policy: old premium ($14,000) must NOT double-count with new premium ($15,000)
    const renewed = await renewPolicy(db, actorA, master.policy.id, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Great West", policyNumber: "GW-2027",
      coverageLimit: 1000000, deductible: 2500, annualPremium: 15000, effectiveDate: "2027-01-01", expirationDate: "2027-12-31",
    });
    if (!renewed.ok) throw new Error(renewed.message);
    expect(renewed.policy.renewedFromId).toBe(master.policy.id);
    expect(await fleetInsuranceSpend(db, a.fleetId)).toBe(19200); // 15000 + 4200, NOT 33200!
    expect(await fleetInsuranceSpend(db, b.fleetId)).toBe(0);

    // Update and delete
    const edited = await updatePolicy(db, a.fleetId, unitPol.policy.id, {
      equipmentId: a.equipmentId, coverageType: "physical_damage", carrier: "Progressive", policyNumber: "PGR-101-B",
      coverageLimit: 95000, deductible: 1000, annualPremium: 4500, expirationDate: "2026-12-31",
    });
    if (!edited.ok) throw new Error(edited.message);
    expect(edited.policy.annualPremium).toBe(4500);
    expect(await fleetInsuranceSpend(db, a.fleetId)).toBe(19500);

    expect(await deletePolicy(db, a.fleetId, unitPol.policy.id)).toEqual({ ok: true });
    expect(await fleetInsuranceSpend(db, a.fleetId)).toBe(15000);
  });
});
