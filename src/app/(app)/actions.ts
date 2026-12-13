"use server";

import { refresh } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import * as schema from "@/db/schema";
import { requireFleet } from "@/server/fleet";
import { guarded } from "@/server/guarded";
import { archiveEquipment, createEquipment, deleteEquipmentPermanently, updateEquipment, type EquipmentInput } from "@/server/equipmentStore";
import { recordReading, type ReadingInput } from "@/server/readingsStore";
import { addSchedule, applyDefaultSchedule, deleteSchedule, updateSchedule, type ScheduleInput } from "@/server/scheduleStore";
import { deleteServiceRecord, logService, updateServiceRecord, type ServiceEditInput, type ServiceInput } from "@/server/serviceStore";
import { deleteAttachments, listAttachments, saveAttachment } from "@/server/attachmentsStore";
import { neonObjectStore } from "@/server/objectStore";
import { addFuelStop, deleteFuelStop, updateFuelStop, type FuelStopInput } from "@/server/fuelStore";
import { createPermit, deletePermit, renewPermit, updatePermit, type PermitInput } from "@/server/permitsStore";
import { createPolicy, deletePolicy, renewPolicy, updatePolicy, type PolicyInput } from "@/server/insuranceStore";
import { clearFleetData } from "@/server/fleetClear";
import { importLegacyBackup } from "@/server/importStore";
import { decodeVin } from "@/server/vinDecode";
import { createSampleFleetBackup } from "@/domain/sampleFleet";

/**
 * Server actions are public HTTP endpoints. Each one derives the fleet from the session through
 * requireFleet() and passes plain data to a tested store; nothing here trusts a client-sent fleet id.
 */
async function withFleet<T>(run: (ctx: { fleetId: string; userId: string }) => Promise<T>) {
  return guarded(run.name || "action", async () => {
    const { fleetId, user } = await requireFleet();
    const result = await run({ fleetId, userId: user.id });
    if ((result as { ok?: boolean })?.ok) refresh();
    return result;
  });
}

export async function createEquipmentAction(input: EquipmentInput & { startingReading?: number | null }) {
  const { startingReading, ...equipmentFields } = input;
  return withFleet(async (actor) => {
    const db = getDb();
    const created = await createEquipment(db, actor.fleetId, equipmentFields);
    if (!created.ok) return created;
    await applyDefaultSchedule(db, actor.fleetId, created.equipment.id);
    if (
      startingReading != null
      && Number.isFinite(startingReading)
      && startingReading >= 0
      && created.equipment.type !== "trailer"
    ) {
      await recordReading(db, actor, {
        equipmentId: created.equipment.id,
        value: Math.round(startingReading),
        source: "manual",
      });
    }
    return { ok: true as const, id: created.equipment.id };
  });
}

export async function decodeVinAction(vin: string) {
  return guarded("decodeVin", async () => {
    await requireFleet();
    return decodeVin(vin);
  });
}

export async function updateEquipmentAction(id: string, input: Partial<EquipmentInput>) {
  return withFleet(async ({ fleetId }) => {
    const r = await updateEquipment(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function archiveEquipmentAction(id: string) {
  return withFleet(({ fleetId }) => archiveEquipment(getDb(), fleetId, id));
}

export async function deleteEquipmentPermanentlyAction(id: string) {
  return withFleet(async ({ fleetId }) => deleteEquipmentPermanently(getDb(), await neonObjectStore(), fleetId, id));
}

export async function recordReadingAction(input: Omit<ReadingInput, "source" | "observedAt"> & { fromPhoto?: boolean }) {
  const { fromPhoto, ...rest } = input;
  return withFleet((actor) => recordReading(getDb(), actor, { ...rest, source: fromPhoto ? "photo" : "manual" }));
}

export async function logServiceAction(input: ServiceInput) {
  return withFleet(async (actor) => {
    const r = await logService(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.record.id } : r;
  });
}

export async function updateServiceRecordAction(id: string, input: ServiceEditInput) {
  return withFleet(async (actor) => {
    const r = await updateServiceRecord(getDb(), actor, id, input);
    return r.ok ? { ok: true as const, id: r.record.id } : r;
  });
}

export async function deleteServiceRecordAction(id: string) {
  return withFleet(async ({ fleetId }) => {
    const r = await deleteServiceRecord(getDb(), fleetId, id);
    if (r.ok) await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { kind: "service_receipt", parentId: id });
    return r;
  });
}

const RECEIPT_KINDS = ["service_receipt", "fuel_receipt", "permit_document", "insurance_document", "unit_photo"] as const;

/** Save a photo on a service record, fuel stop, permit, insurance policy, or unit, replacing any previous one. */
export async function attachReceiptAction(form: FormData) {
  return withFleet(async (actor) => {
    const kind = RECEIPT_KINDS.find((k) => k === form.get("kind"));
    const parentId = String(form.get("parentId") ?? "");
    const photo = form.get("photo");
    if (!kind || !(photo instanceof File)) return { ok: false as const, code: "invalid" as const, message: "Choose a receipt photo." };
    const db = getDb();
    const store = await neonObjectStore();
    const saved = await saveAttachment(db, store, actor, { kind, parentId, bytes: new Uint8Array(await photo.arrayBuffer()), contentType: photo.type });
    if (!saved.ok) return saved;
    for (const old of await listAttachments(db, actor.fleetId, kind, parentId)) {
      if (old.id !== saved.attachment.id) await deleteAttachments(db, store, actor.fleetId, { id: old.id });
    }
    return { ok: true as const };
  });
}

export async function removeAttachmentAction(id: string) {
  return withFleet(async ({ fleetId }) => {
    const removed = await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { id });
    return removed ? { ok: true as const } : { ok: false as const, code: "not-found" as const, message: "That receipt wasn't found." };
  });
}

export async function applyDefaultScheduleAction(equipmentId: string) {
  return withFleet(({ fleetId }) => applyDefaultSchedule(getDb(), fleetId, equipmentId));
}

export async function addScheduleAction(equipmentId: string, input: ScheduleInput) {
  return withFleet(async ({ fleetId }) => {
    const r = await addSchedule(getDb(), fleetId, equipmentId, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function updateScheduleAction(id: string, input: Partial<ScheduleInput>) {
  return withFleet(async ({ fleetId }) => {
    const r = await updateSchedule(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function deleteScheduleAction(id: string) {
  return withFleet(({ fleetId }) => deleteSchedule(getDb(), fleetId, id));
}

export async function addFuelStopAction(input: FuelStopInput) {
  return withFleet((actor) => addFuelStop(getDb(), actor, input));
}

export async function updateFuelStopAction(id: string, input: FuelStopInput) {
  return withFleet((actor) => updateFuelStop(getDb(), actor, id, input));
}

export async function deleteFuelStopAction(id: string) {
  return withFleet(async ({ fleetId }) => {
    const r = await deleteFuelStop(getDb(), fleetId, id);
    if (r.ok) await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { kind: "fuel_receipt", parentId: id });
    return r;
  });
}

export async function createPermitAction(input: PermitInput) {
  return withFleet(async (actor) => {
    const r = await createPermit(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function updatePermitAction(id: string, input: PermitInput) {
  return withFleet(async ({ fleetId }) => {
    const r = await updatePermit(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function renewPermitAction(oldId: string, input: Omit<PermitInput, "renewedFromId">) {
  return withFleet(async (actor) => {
    const r = await renewPermit(getDb(), actor, oldId, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function deletePermitAction(id: string) {
  return withFleet(async ({ fleetId }) => {
    const r = await deletePermit(getDb(), fleetId, id);
    if (r.ok) await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { kind: "permit_document", parentId: id });
    return r;
  });
}

export async function createPolicyAction(input: PolicyInput) {
  return withFleet(async (actor) => {
    const r = await createPolicy(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function updatePolicyAction(id: string, input: PolicyInput) {
  return withFleet(async ({ fleetId }) => {
    const r = await updatePolicy(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function renewPolicyAction(oldId: string, input: Omit<PolicyInput, "renewedFromId">) {
  return withFleet(async (actor) => {
    const r = await renewPolicy(getDb(), actor, oldId, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function deletePolicyAction(id: string) {
  return withFleet(async ({ fleetId }) => {
    const r = await deletePolicy(getDb(), fleetId, id);
    if (r.ok) await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { kind: "insurance_document", parentId: id });
    return r;
  });
}

export async function importLegacyBackupAction(rawPayload: unknown) {
  return withFleet((actor) => importLegacyBackup(getDb(), actor, rawPayload));
}

export async function loadSampleFleetAction() {
  return withFleet((actor) => importLegacyBackup(getDb(), actor, createSampleFleetBackup(), { markSample: true }));
}

export async function clearSampleDataAction() {
  return guarded("clearSampleDataAction", async () => {
    const { fleetId, sampleLoadedAt } = await requireFleet();
    if (!sampleLoadedAt) {
      return { ok: false as const, code: "not-sample" as const, message: "Only sample data can be cleared without a password. Use Clear all data in Settings." };
    }
    await clearFleetData(getDb(), await neonObjectStore(), fleetId);
    refresh();
    return { ok: true as const };
  });
}

export async function markTourSeenAction() {
  return guarded("markTourSeenAction", async () => {
    const { fleetId, user } = await requireFleet();
    await getDb()
      .update(schema.memberships)
      .set({ tourSeenAt: new Date() })
      .where(and(eq(schema.memberships.fleetId, fleetId), eq(schema.memberships.userId, user.id)));
    return { ok: true as const };
  });
}
