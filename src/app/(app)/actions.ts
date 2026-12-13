"use server";

import { refresh } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import * as schema from "@/db/schema";
import { checkReading } from "@/domain/readings";
import { requireFleet } from "@/server/fleet";
import { guarded } from "@/server/guarded";
import { archiveEquipment, createEquipment, deleteEquipmentPermanently, updateEquipment, type EquipmentInput } from "@/server/equipmentStore";
import { recordReading, type ReadingInput } from "@/server/readingsStore";
import { addSchedule, applyDefaultSchedule, deleteSchedule, updateSchedule, type ScheduleInput } from "@/server/scheduleStore";
import { deleteServiceRecord, logService, updateServiceRecord, type ServiceEditInput, type ServiceInput } from "@/server/serviceStore";
import { deleteAttachments, listAttachments, MAX_ATTACHMENT_BYTES, saveAttachment } from "@/server/attachmentsStore";
import { neonObjectStore } from "@/server/objectStore";
import { addFuelStop, deleteFuelStop, updateFuelStop, type FuelStopInput } from "@/server/fuelStore";
import { createPermit, deletePermit, renewPermit, updatePermit, type PermitInput } from "@/server/permitsStore";
import { createPolicy, deletePolicy, renewPolicy, updatePolicy, type PolicyInput } from "@/server/insuranceStore";
import { clearFleetData } from "@/server/fleetClear";
import { importLegacyBackup } from "@/server/importStore";
import { extractErrorMeta, logError } from "@/server/logger";
import { checkRateLimit } from "@/server/rateLimit";
import { invalid } from "@/server/result";
import { decodeVin } from "@/server/vinDecode";
import { createSampleFleetBackup } from "@/domain/sampleFleet";

/**
 * Server actions are public HTTP endpoints. Each one derives the fleet from the session through
 * requireFleet() and passes plain data to a tested store; nothing here trusts a client-sent fleet id.
 */
async function withFleet<T>(label: string, run: (ctx: { fleetId: string; userId: string }) => Promise<T>) {
  return guarded(label, async () => {
    const { fleetId, user } = await requireFleet();
    const result = await run({ fleetId, userId: user.id });
    if ((result as { ok?: boolean })?.ok) refresh();
    return result;
  });
}

const RECEIPT_KINDS = ["service_receipt", "fuel_receipt", "permit_document", "insurance_document", "unit_photo"] as const;
type ReceiptKind = (typeof RECEIPT_KINDS)[number];

async function cleanupParentAttachments(op: string, fleetId: string, kind: ReceiptKind, parentId: string) {
  try {
    await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { kind, parentId });
  } catch (error) {
    logError("storage.delete.failed", {
      op,
      fleetId,
      kind,
      parentId,
      ...extractErrorMeta(error),
    });
  }
}

export async function createEquipmentAction(input: EquipmentInput & { startingReading?: number | null }) {
  return withFleet("createEquipmentAction", async (actor) => {
    if (!input || typeof input !== "object") return invalid("Enter unit details.");
    const { startingReading, ...equipmentFields } = input;
    let roundedStart: number | null = null;
    if (startingReading != null && (equipmentFields.type === "tractor" || equipmentFields.type === "reefer")) {
      if (typeof startingReading !== "number" || !Number.isFinite(startingReading)) {
        return invalid("Enter a valid starting reading.");
      }
      roundedStart = Math.round(startingReading);
      const readingCheck = checkReading(null, roundedStart, equipmentFields.type === "reefer" ? "hours" : "odometer");
      if (readingCheck.kind === "invalid") return invalid(readingCheck.message);
    }

    const db = getDb();
    const created = await createEquipment(db, actor.fleetId, equipmentFields);
    if (!created.ok) return created;
    await applyDefaultSchedule(db, actor.fleetId, created.equipment.id);
    if (roundedStart != null && created.equipment.type !== "trailer") {
      const recorded = await recordReading(db, actor, {
        equipmentId: created.equipment.id,
        value: roundedStart,
        source: "manual",
      });
      if (!recorded.ok) {
        logError("equipment.startingReading.failed", {
          fleetId: actor.fleetId,
          equipmentId: created.equipment.id,
          code: recorded.code,
        });
      }
    }
    return { ok: true as const, id: created.equipment.id };
  });
}

export async function decodeVinAction(vin: string) {
  return guarded("decodeVinAction", async () => {
    const { fleetId } = await requireFleet();
    const rl = await checkRateLimit(getDb(), { bucket: "vin", subject: fleetId, limit: 30, windowSeconds: 60 });
    if (!rl.ok) {
      return {
        ok: false as const,
        code: "rate-limited" as const,
        message: `Too many VIN lookups. Try again in ${rl.retryAfterSeconds} seconds.`,
      };
    }
    return decodeVin(vin);
  });
}

export async function updateEquipmentAction(id: string, input: Partial<EquipmentInput>) {
  return withFleet("updateEquipmentAction", async ({ fleetId }) => {
    const r = await updateEquipment(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function archiveEquipmentAction(id: string) {
  return withFleet("archiveEquipmentAction", ({ fleetId }) => archiveEquipment(getDb(), fleetId, id));
}

export async function deleteEquipmentPermanentlyAction(id: string) {
  return withFleet("deleteEquipmentPermanentlyAction", async ({ fleetId }) => deleteEquipmentPermanently(getDb(), await neonObjectStore(), fleetId, id));
}

export async function recordReadingAction(input: Omit<ReadingInput, "source" | "observedAt"> & { fromPhoto?: boolean }) {
  return withFleet("recordReadingAction", (actor) => {
    if (!input || typeof input !== "object") return Promise.resolve(invalid("Enter a reading."));
    const { fromPhoto, ...rest } = input;
    return recordReading(getDb(), actor, { ...rest, source: fromPhoto ? "photo" : "manual" });
  });
}

export async function logServiceAction(input: ServiceInput) {
  return withFleet("logServiceAction", async (actor) => {
    const r = await logService(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.record.id } : r;
  });
}

export async function updateServiceRecordAction(id: string, input: ServiceEditInput) {
  return withFleet("updateServiceRecordAction", async (actor) => {
    const r = await updateServiceRecord(getDb(), actor, id, input);
    return r.ok ? { ok: true as const, id: r.record.id } : r;
  });
}

export async function deleteServiceRecordAction(id: string) {
  return withFleet("deleteServiceRecordAction", async ({ fleetId }) => {
    const r = await deleteServiceRecord(getDb(), fleetId, id);
    if (r.ok) await cleanupParentAttachments("deleteServiceRecordAction", fleetId, "service_receipt", id);
    return r;
  });
}

/** Save a photo on a service record, fuel stop, permit, insurance policy, or unit, replacing any previous one. */
export async function attachReceiptAction(form: FormData) {
  return withFleet("attachReceiptAction", async (actor) => {
    if (!(form instanceof FormData)) return invalid("Choose a receipt photo.");
    const kind = RECEIPT_KINDS.find((k) => k === form.get("kind"));
    const parentId = String(form.get("parentId") ?? "");
    const photo = form.get("photo");
    if (!kind || !(photo instanceof File)) return invalid("Choose a receipt photo.");
    if (photo.size === 0 || photo.size > MAX_ATTACHMENT_BYTES) {
      return invalid("That file is empty or too large.");
    }
    const db = getDb();
    const store = await neonObjectStore();
    const saved = await saveAttachment(db, store, actor, { kind, parentId, bytes: new Uint8Array(await photo.arrayBuffer()), contentType: photo.type });
    if (!saved.ok) return saved;
    const savedTime = saved.attachment.createdAt.getTime();
    for (const old of await listAttachments(db, actor.fleetId, kind, parentId)) {
      if (old.id === saved.attachment.id) continue;
      const oldTime = old.createdAt.getTime();
      const isOlder = oldTime < savedTime || (oldTime === savedTime && old.id < saved.attachment.id);
      if (isOlder) {
        await deleteAttachments(db, store, actor.fleetId, { id: old.id }).catch((error: unknown) => {
          logError("storage.delete.failed", {
            op: "attachReceiptAction",
            fleetId: actor.fleetId,
            attachmentId: old.id,
            ...extractErrorMeta(error),
          });
        });
      }
    }
    return { ok: true as const };
  });
}

export async function removeAttachmentAction(id: string) {
  return withFleet("removeAttachmentAction", async ({ fleetId }) => {
    const removed = await deleteAttachments(getDb(), await neonObjectStore(), fleetId, { id });
    return removed ? { ok: true as const } : { ok: false as const, code: "not-found" as const, message: "That receipt wasn't found." };
  });
}

export async function applyDefaultScheduleAction(equipmentId: string) {
  return withFleet("applyDefaultScheduleAction", ({ fleetId }) => applyDefaultSchedule(getDb(), fleetId, equipmentId));
}

export async function addScheduleAction(equipmentId: string, input: ScheduleInput) {
  return withFleet("addScheduleAction", async ({ fleetId }) => {
    const r = await addSchedule(getDb(), fleetId, equipmentId, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function updateScheduleAction(id: string, input: Partial<ScheduleInput>) {
  return withFleet("updateScheduleAction", async ({ fleetId }) => {
    const r = await updateSchedule(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const } : r;
  });
}

export async function deleteScheduleAction(id: string) {
  return withFleet("deleteScheduleAction", ({ fleetId }) => deleteSchedule(getDb(), fleetId, id));
}

export async function addFuelStopAction(input: FuelStopInput) {
  return withFleet("addFuelStopAction", (actor) => addFuelStop(getDb(), actor, input));
}

export async function updateFuelStopAction(id: string, input: FuelStopInput) {
  return withFleet("updateFuelStopAction", (actor) => updateFuelStop(getDb(), actor, id, input));
}

export async function deleteFuelStopAction(id: string) {
  return withFleet("deleteFuelStopAction", async ({ fleetId }) => {
    const r = await deleteFuelStop(getDb(), fleetId, id);
    if (r.ok) await cleanupParentAttachments("deleteFuelStopAction", fleetId, "fuel_receipt", id);
    return r;
  });
}

export async function createPermitAction(input: PermitInput) {
  return withFleet("createPermitAction", async (actor) => {
    const r = await createPermit(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function updatePermitAction(id: string, input: PermitInput) {
  return withFleet("updatePermitAction", async ({ fleetId }) => {
    const r = await updatePermit(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function renewPermitAction(oldId: string, input: Omit<PermitInput, "renewedFromId">) {
  return withFleet("renewPermitAction", async (actor) => {
    const r = await renewPermit(getDb(), actor, oldId, input);
    return r.ok ? { ok: true as const, id: r.permit.id } : r;
  });
}

export async function deletePermitAction(id: string) {
  return withFleet("deletePermitAction", async ({ fleetId }) => {
    const r = await deletePermit(getDb(), fleetId, id);
    if (r.ok) await cleanupParentAttachments("deletePermitAction", fleetId, "permit_document", id);
    return r;
  });
}

export async function createPolicyAction(input: PolicyInput) {
  return withFleet("createPolicyAction", async (actor) => {
    const r = await createPolicy(getDb(), actor, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function updatePolicyAction(id: string, input: PolicyInput) {
  return withFleet("updatePolicyAction", async ({ fleetId }) => {
    const r = await updatePolicy(getDb(), fleetId, id, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function renewPolicyAction(oldId: string, input: Omit<PolicyInput, "renewedFromId">) {
  return withFleet("renewPolicyAction", async (actor) => {
    const r = await renewPolicy(getDb(), actor, oldId, input);
    return r.ok ? { ok: true as const, id: r.policy.id } : r;
  });
}

export async function deletePolicyAction(id: string) {
  return withFleet("deletePolicyAction", async ({ fleetId }) => {
    const r = await deletePolicy(getDb(), fleetId, id);
    if (r.ok) await cleanupParentAttachments("deletePolicyAction", fleetId, "insurance_document", id);
    return r;
  });
}

export async function importLegacyBackupAction(rawPayload: unknown) {
  return withFleet("importLegacyBackupAction", (actor) => importLegacyBackup(getDb(), actor, rawPayload));
}

export async function loadSampleFleetAction() {
  return withFleet("loadSampleFleetAction", (actor) => importLegacyBackup(getDb(), actor, createSampleFleetBackup(), { markSample: true }));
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
