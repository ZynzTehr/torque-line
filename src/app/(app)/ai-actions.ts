"use server";

import { refresh } from "next/cache";
import { getDb } from "@/db";
import { buildDiagnosisTurn, buildRefineTurn, runDiagnosis, type StoredTurn } from "@/ai/diagnose";
import type { CauseStatus } from "@/ai/diagnosis";
import { anthropicTransport, type AiFailure, type AiTransport } from "@/ai/structured";
import { imageBlock, lookupIntervals, matchUnitByVinOrNumber, readFuelReceipt, readInsuranceDocument, readMeter, readPermitDocument, readServiceReceipt, type ImageType } from "@/ai/tasks";
import { consumeAiRequest, dayInTimezone, refundAiRequest } from "@/server/aiQuota";
import { fileToImageBlock, MAX_IMAGES } from "@/server/aiImages";
import { createSession, getSession, markCause, resolveSession, saveDiagnosisExchange, selectReplayTurns } from "@/server/diagnosticsStore";
import { getEquipment, listEquipment } from "@/server/equipmentStore";
import { requireFleet, type FleetContext } from "@/server/fleet";
import { acceptSchedules } from "@/server/scheduleStore";
import { listAttachments, readAttachment, saveAttachment } from "@/server/attachmentsStore";
import { guarded } from "@/server/guarded";
import { extractErrorMeta, logError } from "@/server/logger";
import { neonObjectStore } from "@/server/objectStore";
import { checkRateLimit } from "@/server/rateLimit";

type UiFailure = { ok: false; message: string; manual?: boolean };

const AI_MESSAGES: Record<AiFailure["code"], string> = {
  refused: "The assistant couldn't help with this one. You can enter it manually.",
  unreadable: "That didn't come through clearly. Try another photo, or enter it manually.",
  unavailable: "The assistant is unavailable right now. Try again in a minute, or enter it manually.",
  quota: "Your fleet has used today's AI requests. They reset tomorrow.",
  "not-configured": "AI features aren't configured on this server yet.",
};
const aiFailure = (code: AiFailure["code"]): UiFailure => ({ ok: false, message: AI_MESSAGES[code], manual: true });

const CAUSE_STATUSES = new Set(["tried", "ruled_out", "open"]);
const INTERVAL_MODES = new Set(["add", "replace"]);

/**
 * Enforce email verification (when enabled), server configuration, per-fleet burst rate limits,
 * and daily fleet + global quotas in order. Called after input validation, right before the model call.
 */
async function prepareAiCall(ctx: FleetContext): Promise<
  | { ok: true; transport: AiTransport; refund: () => Promise<void> }
  | UiFailure
> {
  if (process.env.REQUIRE_VERIFIED_EMAIL_FOR_AI === "true" && ctx.user.emailVerified === false) {
    return { ok: false, message: "Verify your email address before using AI features.", manual: true };
  }
  const transport = anthropicTransport();
  if (!transport) return aiFailure("not-configured");
  const db = getDb();
  const burst = await checkRateLimit(db, { bucket: "ai-burst", subject: ctx.fleetId, limit: 15, windowSeconds: 60 });
  if (!burst.ok) {
    return { ok: false, message: "Too many AI requests right now. Wait a minute and try again, or enter it manually.", manual: true };
  }
  const day = dayInTimezone(ctx.timezone);
  const quota = await consumeAiRequest(db, ctx.fleetId, day);
  if (!quota.ok) {
    if (quota.scope === "global") {
      return { ok: false, message: "AI features are temporarily at capacity today. Try again tomorrow, or enter it manually.", manual: true };
    }
    return aiFailure("quota");
  }
  const refund = async () => {
    try {
      await refundAiRequest(db, ctx.fleetId, day);
    } catch (error) {
      logError("ai.quota.refund.failed", { ...extractErrorMeta(error) });
    }
  };
  return { ok: true, transport, refund };
}

export async function readMeterAction(form: FormData) {
  return guarded("readMeterAction", async () => {
    const ctx = await requireFleet();
    const unit = await getEquipment(getDb(), ctx.fleetId, String(form.get("equipmentId") ?? ""));
    if (!unit || unit.type === "trailer") return { ok: false as const, message: "That unit doesn't have a meter." };
    const image = await fileToImageBlock(form.get("photo"));
    if (!image.ok) return { ok: false as const, message: image.message };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await readMeter(ai.transport, image.block, unit.type === "reefer" ? "hours" : "odometer");
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    return { ok: true as const, ...r.data };
  });
}

export async function readServiceReceiptAction(form: FormData) {
  return guarded("readServiceReceiptAction", async () => {
    const ctx = await requireFleet();
    const image = await fileToImageBlock(form.get("photo"));
    if (!image.ok) return { ok: false as const, message: image.message };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await readServiceReceipt(ai.transport, image.block);
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    if (!r.data.isServiceRecord) return { ok: false as const, message: "That doesn't look like a service receipt.", manual: true };
    return { ok: true as const, ...r.data };
  });
}

export async function readFuelReceiptAction(form: FormData) {
  return guarded("readFuelReceiptAction", async () => {
    const ctx = await requireFleet();
    const image = await fileToImageBlock(form.get("photo"));
    if (!image.ok) return { ok: false as const, message: image.message };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await readFuelReceipt(ai.transport, image.block);
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    if (!r.data.is_fuel_receipt) return { ok: false as const, message: "That doesn't look like a fuel receipt.", manual: true };
    return { ok: true as const, ...r.data };
  });
}

export async function readPermitDocumentAction(form: FormData) {
  return guarded("readPermitDocumentAction", async () => {
    const ctx = await requireFleet();
    const image = await fileToImageBlock(form.get("photo"));
    if (!image.ok) return { ok: false as const, message: image.message };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await readPermitDocument(ai.transport, image.block);
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    if (!r.data.is_permit_document) return { ok: false as const, message: "That doesn't look like a permit or registration document.", manual: true };
    const units = await listEquipment(getDb(), ctx.fleetId);
    const matchedEquipmentId = matchUnitByVinOrNumber(units, r.data.vin, r.data.unit_number);
    return { ok: true as const, ...r.data, matchedEquipmentId };
  });
}

export async function readInsuranceDocumentAction(form: FormData) {
  return guarded("readInsuranceDocumentAction", async () => {
    const ctx = await requireFleet();
    const image = await fileToImageBlock(form.get("photo"));
    if (!image.ok) return { ok: false as const, message: image.message };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await readInsuranceDocument(ai.transport, image.block);
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    if (!r.data.is_insurance_document) return { ok: false as const, message: "That doesn't look like an insurance certificate or policy.", manual: true };
    const units = await listEquipment(getDb(), ctx.fleetId);
    const matchedEquipmentId = matchUnitByVinOrNumber(units, r.data.vin, r.data.unit_number);
    return { ok: true as const, ...r.data, matchedEquipmentId };
  });
}

export async function lookupIntervalsAction(equipmentId: string) {
  return guarded("lookupIntervalsAction", async () => {
    if (typeof equipmentId !== "string") return { ok: false as const, message: "That unit wasn't found." };
    const ctx = await requireFleet();
    const unit = await getEquipment(getDb(), ctx.fleetId, equipmentId);
    if (!unit) return { ok: false as const, message: "That unit wasn't found." };
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;
    const r = await lookupIntervals(ai.transport, unit);
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    return { ok: true as const, ...r.data };
  });
}

/** Nothing the AI suggests is saved until the owner picks the items to keep. */
export async function acceptIntervalsAction(
  equipmentId: string,
  items: { name: string; category: "PM-A" | "PM-B" | "PM-C" | "Annual"; mileageInterval: number | null; timeInterval: number | null; description: string; sourceDetail: string }[],
  mode: "add" | "replace" = "add",
) {
  return guarded("acceptIntervalsAction", async () => {
    if (
      typeof equipmentId !== "string" ||
      !Array.isArray(items) ||
      !INTERVAL_MODES.has(mode) ||
      items.some((item) => !item || typeof item !== "object")
    ) {
      return { ok: false as const, code: "invalid" as const, message: "Invalid maintenance schedule selection." };
    }
    const { fleetId } = await requireFleet();
    const r = await acceptSchedules(getDb(), fleetId, equipmentId, items, mode);
    if (!r.ok) return r;
    if (r.added + r.updated + r.removed > 0) refresh();
    return r;
  });
}

// --- Diagnostics ---------------------------------------------------------------------------

export async function startDiagnosisAction(form: FormData) {
  return guarded("startDiagnosisAction", async () => {
    const ctx = await requireFleet();
    const db = getDb();
    const actor = { fleetId: ctx.fleetId, userId: ctx.user.id };

    const equipmentId = String(form.get("equipmentId") ?? "");
    const symptom = String(form.get("symptom") ?? "").trim();
    if (!symptom) return { ok: false as const, message: "Describe what the unit is doing." };
    if (symptom.length > 4000) return { ok: false as const, message: "Keep the description under 4,000 characters." };
    const unit = await getEquipment(db, ctx.fleetId, equipmentId);
    if (!unit) return { ok: false as const, message: "That unit wasn't found." };

    const photos = form.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    if (photos.length > MAX_IMAGES) return { ok: false as const, message: `Attach up to ${MAX_IMAGES} photos.` };
    const images: { block: ReturnType<typeof imageBlock>; bytes: Uint8Array; contentType: string }[] = [];
    for (const p of photos) {
      const r = await fileToImageBlock(p);
      if (!r.ok) return { ok: false as const, message: r.message };
      const source = r.block.source as { media_type: string };
      images.push({ block: r.block, bytes: new Uint8Array(await p.arrayBuffer()), contentType: source.media_type });
    }

    // Check transport, burst limit, and quota BEFORE creating DB rows or uploading photos to storage.
    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;

    const created = await createSession(db, actor, { equipmentId: unit.id, symptom });
    if (!created.ok) {
      await ai.refund();
      return { ok: false as const, message: created.message };
    }

    // Keep the photos with the diagnosis so they can be viewed later. Best effort: a storage outage must not
    // block the diagnosis itself, and the model still receives the photos in this request.
    if (images.length) {
      try {
        const store = await neonObjectStore();
        for (const img of images) {
          await saveAttachment(db, store, actor, {
            kind: "diagnostic_photo", parentId: created.session.id,
            bytes: img.bytes, contentType: img.contentType,
          });
        }
      } catch (error) {
        logError("diagnosis.photo.upload.failed", { ...extractErrorMeta(error) });
      }
    }

    const turn = buildDiagnosisTurn({ unit, symptom: created.session.symptom, images: images.map((i) => i.block) });
    const r = await runDiagnosis(ai.transport, { prior: [], turn, statuses: [] });
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return { ...aiFailure(r.code), sessionId: created.session.id };
    }
    try {
      const saved = await saveDiagnosisExchange(db, ctx.fleetId, created.session.id, {
        userContent: turn.store,
        assistantContent: [{ type: "text", text: JSON.stringify(r.raw) }],
        causes: r.data.causes,
      });
      if (!saved.ok) {
        return { ok: false as const, message: saved.message, sessionId: created.session.id };
      }
    } catch (error) {
      logError("diagnosis.save.failed", { ...extractErrorMeta(error) });
      return { ok: false as const, message: "The causes couldn't be saved. Open the diagnosis and use Update causes to try again.", sessionId: created.session.id };
    }
    return { ok: true as const, sessionId: created.session.id, followUpQuestions: r.data.followUpQuestions };
  });
}

export async function refineDiagnosisAction(sessionId: string, note: string) {
  return guarded("refineDiagnosisAction", async () => {
    if (typeof sessionId !== "string" || typeof note !== "string") {
      return { ok: false as const, message: "Invalid diagnosis update." };
    }
    const ctx = await requireFleet();
    const db = getDb();
    const view = await getSession(db, ctx.fleetId, sessionId);
    if (!view) return { ok: false as const, message: "That diagnosis wasn't found." };
    if (view.session.status === "resolved") return { ok: false as const, message: "This diagnosis is already marked fixed." };
    const unit = await getEquipment(db, ctx.fleetId, view.session.equipmentId);
    if (!unit) return { ok: false as const, message: "That unit wasn't found." };

    const ai = await prepareAiCall(ctx);
    if (!ai.ok) return ai;

    const statuses: CauseStatus[] = view.causes.filter((c) => c.tried || c.ruledOut)
      .map((c) => ({ name: c.name, status: c.ruledOut ? "ruled_out" : "tried" }));
    const prior = selectReplayTurns(
      view.turns.map((t) => ({ role: t.role, content: t.content }) as StoredTurn),
    );
    let images: ReturnType<typeof imageBlock>[] = [];
    if (!prior.length) {
      // The first model call failed, so the model has never seen this problem: resend the photos too.
      try {
        const store = await neonObjectStore();
        for (const a of await listAttachments(db, ctx.fleetId, "diagnostic_photo", sessionId)) {
          const file = await readAttachment(db, store, ctx.fleetId, a.id);
          if (file) images.push(imageBlock(file.contentType as ImageType, Buffer.from(file.bytes).toString("base64")));
        }
      } catch (error) {
        logError("diagnosis.photo.read.failed", { ...extractErrorMeta(error) });
        images = [];
      }
    }
    const turn = buildRefineTurn({ priorTurns: prior.length, unit, symptom: view.session.symptom, images, statuses, note });
    const r = await runDiagnosis(ai.transport, { prior, turn, statuses });
    if (!r.ok) {
      if (r.code === "unavailable") await ai.refund();
      return aiFailure(r.code);
    }
    const saved = await saveDiagnosisExchange(db, ctx.fleetId, sessionId, {
      userContent: turn.store,
      assistantContent: [{ type: "text", text: JSON.stringify(r.raw) }],
      causes: r.data.causes,
    });
    if (!saved.ok) return { ok: false as const, message: saved.message };
    refresh();
    return { ok: true as const, followUpQuestions: r.data.followUpQuestions };
  });
}

export async function markCauseAction(causeId: string, status: "tried" | "ruled_out" | "open") {
  return guarded("markCauseAction", async () => {
    if (typeof causeId !== "string" || typeof status !== "string" || !CAUSE_STATUSES.has(status)) {
      return { ok: false as const, code: "invalid" as const, message: "Invalid cause update." };
    }
    const { fleetId } = await requireFleet();
    const r = await markCause(getDb(), fleetId, causeId, status);
    if (r.ok) refresh();
    return r;
  });
}

export async function resolveDiagnosisAction(sessionId: string, note: string) {
  return guarded("resolveDiagnosisAction", async () => {
    if (typeof sessionId !== "string" || typeof note !== "string") {
      return { ok: false as const, code: "invalid" as const, message: "Invalid resolution note." };
    }
    const { fleetId } = await requireFleet();
    const r = await resolveSession(getDb(), fleetId, sessionId, note);
    if (r.ok) refresh();
    return r;
  });
}
