import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { consumeAiRequest } from "@/server/aiQuota";
import { saveAttachment } from "@/server/attachmentsStore";
import { createEquipment, deleteEquipmentPermanently } from "@/server/equipmentStore";
import { clearFleetData } from "@/server/fleetClear";
import { resolveFleetForUser } from "@/server/fleetStore";
import { addFuelStop, listFuelStops } from "@/server/fuelStore";
import { createPolicy, listPolicies } from "@/server/insuranceStore";
import { memoryObjectStore } from "@/server/objectStore";
import { createPermit, listPermits } from "@/server/permitsStore";
import { recordReading } from "@/server/readingsStore";
import { applyDefaultSchedule } from "@/server/scheduleStore";
import { logService } from "@/server/serviceStore";
import { createTestDb } from "../helpers/testDb";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("deleteEquipmentPermanently & clearFleetData", () => {
  const handles: { close: () => Promise<void> }[] = [];
  afterAll(async () => { for (const h of handles) await h.close(); });

  it("permanently deletes a unit, its attachments, empty fuel stops, and recomputes multi-unit fuel stops", async () => {
    const t = await createTestDb();
    handles.push(t);
    const store = memoryObjectStore();
    const fleetA = (await resolveFleetForUser(t.db, { id: "user-a", email: "a@test.com", name: null })).fleetId;
    const fleetB = (await resolveFleetForUser(t.db, { id: "user-b", email: "b@test.com", name: null })).fleetId;
    const actorA = { fleetId: fleetA, userId: "user-a" };

    const u1 = await createEquipment(t.db, fleetA, { unitNumber: "101", type: "tractor" });
    const u2 = await createEquipment(t.db, fleetA, { unitNumber: "R-1", type: "reefer" });
    expect(u1.ok && u2.ok).toBe(true);
    if (!u1.ok || !u2.ok) return;

    await applyDefaultSchedule(t.db, fleetA, u1.equipment.id);
    await recordReading(t.db, actorA, { equipmentId: u1.equipment.id, value: 450000, source: "manual" });

    const svc = await logService(t.db, actorA, { equipmentId: u1.equipment.id, serviceType: "PM-A", date: "2026-10-01", cost: 400 });
    const perm = await createPermit(t.db, actorA, {
      equipmentId: u1.equipment.id, permitType: "irp", permitNumber: "IRP-1", expirationDate: "2027-06-01",
    });
    const unitPol = await createPolicy(t.db, actorA, {
      equipmentId: u1.equipment.id, coverageType: "physical_damage", carrier: "Progressive",
      policyNumber: "PD-1", expirationDate: "2027-06-01", annualPremium: 3000,
    });
    const masterPol = await createPolicy(t.db, actorA, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Progressive",
      policyNumber: "AL-1", expirationDate: "2027-06-01", annualPremium: 12000,
    });
    const soloStop = await addFuelStop(t.db, actorA, {
      date: "2026-10-02", station: "Love's",
      lines: [{ equipmentId: u1.equipment.id, product: "diesel", gallons: 100, pricePerGallon: 4, subtotal: 400 }],
    });
    const sharedStop = await addFuelStop(t.db, actorA, {
      date: "2026-10-03", station: "Pilot",
      lines: [
        { equipmentId: u1.equipment.id, product: "diesel", gallons: 50, pricePerGallon: 4, subtotal: 200 },
        { equipmentId: u2.equipment.id, product: "reefer", gallons: 20, pricePerGallon: 4, subtotal: 80 },
      ],
    });
    expect(svc.ok && perm.ok && unitPol.ok && masterPol.ok && soloStop.ok && sharedStop.ok).toBe(true);
    if (!svc.ok || !perm.ok || !unitPol.ok || !masterPol.ok || !soloStop.ok || !sharedStop.ok) return;

    const unitPhoto = await saveAttachment(t.db, store, actorA, { kind: "unit_photo", parentId: u1.equipment.id, bytes: PNG, contentType: "image/png" });
    const svcPhoto = await saveAttachment(t.db, store, actorA, { kind: "service_receipt", parentId: svc.record.id, bytes: PNG, contentType: "image/png" });
    const permPhoto = await saveAttachment(t.db, store, actorA, { kind: "permit_document", parentId: perm.permit.id, bytes: PNG, contentType: "image/png" });
    const polPhoto = await saveAttachment(t.db, store, actorA, { kind: "insurance_document", parentId: unitPol.policy.id, bytes: PNG, contentType: "image/png" });
    const soloPhoto = await saveAttachment(t.db, store, actorA, { kind: "fuel_receipt", parentId: soloStop.id, bytes: PNG, contentType: "image/png" });
    const sharedPhoto = await saveAttachment(t.db, store, actorA, { kind: "fuel_receipt", parentId: sharedStop.id, bytes: PNG, contentType: "image/png" });
    expect(unitPhoto.ok && svcPhoto.ok && permPhoto.ok && polPhoto.ok && soloPhoto.ok && sharedPhoto.ok).toBe(true);
    if (!unitPhoto.ok || !svcPhoto.ok || !permPhoto.ok || !polPhoto.ok || !soloPhoto.ok || !sharedPhoto.ok) return;

    // Cross-fleet delete is refused.
    const cross = await deleteEquipmentPermanently(t.db, store, fleetB, u1.equipment.id);
    expect(cross.ok).toBe(false);

    // Owner permanently deletes u1.
    const del = await deleteEquipmentPermanently(t.db, store, fleetA, u1.equipment.id);
    expect(del.ok).toBe(true);

    // u1 and all its dependent rows are gone; u2 and master policy remain.
    expect(await t.db.select().from(schema.equipment).where(eq(schema.equipment.fleetId, fleetA))).toHaveLength(1);
    expect(await listPermits(t.db, fleetA)).toHaveLength(0);
    const remainingPolicies = await listPolicies(t.db, fleetA);
    expect(remainingPolicies.map((p) => p.id)).toEqual([masterPol.policy.id]);

    // Solo fuel stop is deleted; shared fuel stop remains with total recomputed to $80.
    const remainingStops = await listFuelStops(t.db, fleetA);
    expect(remainingStops).toHaveLength(1);
    expect(remainingStops[0].id).toBe(sharedStop.id);
    expect(remainingStops[0].total).toBe(80);
    expect(remainingStops[0].lines).toHaveLength(1);
    expect(remainingStops[0].lines[0].equipmentId).toBe(u2.equipment.id);

    // Attachments & storage objects for u1 and soloStop are gone; sharedStop's receipt stays.
    expect(await store.get(unitPhoto.attachment.storageKey)).toBeNull();
    expect(await store.get(svcPhoto.attachment.storageKey)).toBeNull();
    expect(await store.get(permPhoto.attachment.storageKey)).toBeNull();
    expect(await store.get(polPhoto.attachment.storageKey)).toBeNull();
    expect(await store.get(soloPhoto.attachment.storageKey)).toBeNull();
    expect(await store.get(sharedPhoto.attachment.storageKey)).not.toBeNull();
  });

  it("clearFleetData wipes one fleet's business data and attachments while keeping account, ai_usage, and other fleets", async () => {
    const t = await createTestDb();
    handles.push(t);
    const store = memoryObjectStore();
    const fleetA = (await resolveFleetForUser(t.db, { id: "user-a", email: "a@test.com", name: null })).fleetId;
    const fleetB = (await resolveFleetForUser(t.db, { id: "user-b", email: "b@test.com", name: null })).fleetId;
    const actorA = { fleetId: fleetA, userId: "user-a" };
    const actorB = { fleetId: fleetB, userId: "user-b" };

    await t.db.update(schema.fleets).set({ sampleLoadedAt: new Date() }).where(eq(schema.fleets.id, fleetA));
    const uA = await createEquipment(t.db, fleetA, { unitNumber: "201", type: "tractor" });
    const uB = await createEquipment(t.db, fleetB, { unitNumber: "301", type: "tractor" });
    expect(uA.ok && uB.ok).toBe(true);
    if (!uA.ok || !uB.ok) return;

    const polA = await createPolicy(t.db, actorA, {
      equipmentId: null, coverageType: "auto_liability", carrier: "Progressive",
      policyNumber: "MASTER-A", expirationDate: "2027-06-01",
    });
    expect(polA.ok).toBe(true);
    if (!polA.ok) return;

    const attA = await saveAttachment(t.db, store, actorA, { kind: "unit_photo", parentId: uA.equipment.id, bytes: PNG, contentType: "image/png" });
    const attB = await saveAttachment(t.db, store, actorB, { kind: "unit_photo", parentId: uB.equipment.id, bytes: PNG, contentType: "image/png" });
    expect(attA.ok && attB.ok).toBe(true);
    if (!attA.ok || !attB.ok) return;

    // Spend 1 AI quota on Fleet A before clearing.
    const quota = await consumeAiRequest(t.db, fleetA, "2026-11-01");
    expect(quota.ok).toBe(true);

    await clearFleetData(t.db, store, fleetA);

    // Fleet A's data & attachments are gone and sampleLoadedAt is cleared.
    expect(await t.db.select().from(schema.equipment).where(eq(schema.equipment.fleetId, fleetA))).toHaveLength(0);
    expect(await t.db.select().from(schema.insurancePolicies).where(eq(schema.insurancePolicies.fleetId, fleetA))).toHaveLength(0);
    expect(await t.db.select().from(schema.attachments).where(eq(schema.attachments.fleetId, fleetA))).toHaveLength(0);
    expect(await store.get(attA.attachment.storageKey)).toBeNull();

    // Fleet row, membership, and AI usage counter remain!
    const [fleetRow] = await t.db.select().from(schema.fleets).where(eq(schema.fleets.id, fleetA));
    expect(fleetRow).toBeDefined();
    expect(fleetRow.sampleLoadedAt).toBeNull();
    const usage = await t.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, fleetA));
    expect(usage).toHaveLength(1);
    expect(usage[0].requests).toBe(1);

    // Fleet B is completely untouched.
    expect(await t.db.select().from(schema.equipment).where(eq(schema.equipment.fleetId, fleetB))).toHaveLength(1);
    expect(await store.get(attB.attachment.storageKey)).not.toBeNull();
  });
});
