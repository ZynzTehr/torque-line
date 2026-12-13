"use client";

import { useRef, useState, type FormEvent } from "react";
import { attachReceiptAction, logServiceAction, removeAttachmentAction, updateServiceRecordAction } from "@/app/(app)/actions";
import { readServiceReceiptAction } from "@/app/(app)/ai-actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "./PhotoButton";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate, formatMileage } from "@/domain/format";
import type { BoardEquipment, BoardSchedule } from "@/domain/workboard";
import type { DuplicateServiceSummary } from "@/server/serviceStore";

const today = () => new Date().toLocaleDateString("en-CA");
type Confidence = "high" | "medium" | "low";
const CONFIDENCE_BADGE: Record<Confidence, string> = {
  high: "badge-green",
  medium: "badge-yellow",
  low: "badge-red",
};

/** The editable fields of a saved service record, plus its receipt photo if it has one. */
export interface EditableServiceRecord {
  id: string; scheduleId: string | null; date: string; serviceType: string;
  mileage: number | null; hours: number | null; cost: number | null; shop: string | null; notes: string | null;
  receiptId: string | null;
}

/**
 * Log a completed service, or edit one (`record`). Linking a schedule item resets its baseline; same-day
 * duplicates ask first and offer "Update existing record". A receipt photo, read by the assistant or
 * attached as is, is saved with the record.
 */
export function LogServiceSheet({ unit, schedules, scheduleId, record, open, onClose }: {
  unit: BoardEquipment; schedules: BoardSchedule[]; scheduleId?: string; record?: EditableServiceRecord; open: boolean; onClose: () => void;
}) {
  const [duplicate, setDuplicate] = useState<DuplicateServiceSummary | null>(null);
  const [editingOverride, setEditingOverride] = useState<EditableServiceRecord | null>(null);
  const [scanning, setScanning] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ confidence: Confidence; message: string } | null>(null);
  const { file: receipt, preview, hold: holdReceipt } = useHeldPhoto();
  const [dropExisting, setDropExisting] = useState(false);
  const [savedWithoutReceipt, setSavedWithoutReceipt] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);

  const activeRecord = editingOverride ?? record;
  const editing = activeRecord != null;
  const existingReceipt = activeRecord?.receiptId && !dropExisting && !receipt ? activeRecord.receiptId : null;
  const meter = unit.type === "trailer" ? null : unit.type === "reefer" ? "Engine hours" : "Odometer";
  const currentUnitReading = unit.type === "reefer" ? unit.currentHours : unit.currentMileage;
  const initialReading = editing
    ? (unit.type === "reefer" ? activeRecord?.hours : activeRecord?.mileage)
    : currentUnitReading;

  const close = () => {
    setDuplicate(null);
    setEditingOverride(null);
    clearError();
    setAiStatus(null);
    holdReceipt(null);
    setDropExisting(false);
    setSavedWithoutReceipt(false);
    onClose();
  };

  function switchToDuplicateEdit() {
    if (!duplicate) return;
    setEditingOverride({
      id: duplicate.id,
      scheduleId: duplicate.scheduleId,
      date: duplicate.date,
      serviceType: duplicate.serviceType,
      mileage: duplicate.mileage,
      hours: duplicate.hours,
      cost: duplicate.cost,
      shop: duplicate.shop,
      notes: duplicate.notes,
      receiptId: null,
    });
    setDuplicate(null);
    clearError();
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const num = (k: string) => (f.get(k) ? Number(f.get(k)) : undefined);
    const fields = {
      serviceType: (f.get("serviceType") as string) || undefined,
      date: String(f.get("date")),
      reading: num("reading"),
      cost: num("cost"),
      shop: (f.get("shop") as string) || undefined,
      notes: (f.get("notes") as string) || undefined,
      confirmDuplicate: duplicate !== null,
    };
    const schedule = (f.get("scheduleId") as string) || undefined;
    const serviceLabel = fields.serviceType
      || schedules.find((s) => s.id === schedule)?.name
      || "Service";

    const outcome = await run(async () => {
      const result = editing
        ? await updateServiceRecordAction(activeRecord.id, { ...fields, scheduleId: schedule ?? null })
        : await logServiceAction({ ...fields, equipmentId: unit.id, scheduleId: schedule });
      if (!result.ok) return { result, receiptError: null as string | null };

      let receiptError: string | null = null;
      if (receipt) {
        const form = new FormData();
        form.set("kind", "service_receipt"); form.set("parentId", result.id); form.set("photo", receipt);
        const saved = await attachReceiptAction(form);
        if (!saved.ok) receiptError = saved.message;
      } else if (dropExisting && activeRecord?.receiptId) {
        const removed = await removeAttachmentAction(activeRecord.receiptId);
        if (!removed.ok) receiptError = removed.message;
      }
      return { result, receiptError };
    });

    if (!outcome) return;
    if (!outcome.result.ok) {
      if (outcome.result.code === "possible-duplicate") { setDuplicate(outcome.result.existing); return; }
      setError(outcome.result.message);
      return;
    }
    if (!outcome.receiptError) {
      toast(`${serviceLabel} ${editing ? "updated" : "logged"} for Unit ${unit.unitNumber}`);
      close();
      return;
    }
    setSavedWithoutReceipt(true);
    setError(`The service was saved, but the receipt photo wasn't: ${outcome.receiptError}`);
  }

  return (
    <Sheet open={open} onClose={close} title={`${editing ? "Edit service" : "Log service"} · Unit ${unit.unitNumber}`}
      footer={savedWithoutReceipt
        ? <button type="button" className="btn btn-primary" onClick={close}>Close</button>
        : <>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={scanning || pending}>Cancel</button>
          <button type="submit" form="service-form" className="btn btn-primary" disabled={scanning || pending}>
            {duplicate ? "Save separate entry" : editing ? "Save changes" : "Save service"}
          </button>
        </>}>
      <form
        key={activeRecord?.id ?? "new"}
        id="service-form"
        ref={formRef}
        onSubmit={submit}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <PhotoButton
            label={editing ? "Re-read a receipt photo" : "Fill from receipt photo"}
            onError={setError}
            onPhoto={async (photo) => {
              clearError();
              setAiStatus(null);
              holdReceipt(photo);
              setScanning(true);
              try {
                const form = new FormData();
                form.set("photo", photo);
                const r = await readServiceReceiptAction(form);
                if (!r.ok) { setError(`${r.message} The photo will still be saved with the record.`); return; }
                const set = (name: string, v: string | number | null) => {
                  const el = formRef.current?.elements.namedItem(name) as HTMLInputElement | null;
                  if (el && v != null && v !== "") el.value = String(v);
                };
                set("serviceType", r.serviceType); set("date", r.date); set("cost", r.cost); set("shop", r.shop); set("notes", r.notes);
                if (unit.type === "tractor") set("reading", r.mileage);
                setAiStatus({
                  confidence: r.confidence,
                  message: "Filled from the receipt. Review every field before saving.",
                });
              } finally {
                setScanning(false);
              }
            }}
          />
          <PhotoButton label="Attach photo only" busyLabel="Preparing photo…" onError={setError} onPhoto={async (photo) => holdReceipt(photo)} />
        </div>
        {aiStatus && (
          <div
            role="status"
            className={aiStatus.confidence === "low"
              ? "alert-item alert-item-yellow flex-col items-start gap-1 text-sm"
              : "rounded border border-line bg-surface-muted px-3 py-2 text-sm"}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className={`badge ${CONFIDENCE_BADGE[aiStatus.confidence]}`}>
                {aiStatus.confidence} confidence
              </span>
              <span className="text-secondary text-xs">{aiStatus.message}</span>
            </div>
          </div>
        )}
        <ReceiptPreview
          preview={preview}
          savedId={existingReceipt}
          onRemove={() => {
            if (receipt) {
              holdReceipt(null);
              setAiStatus(null);
              clearError();
            } else {
              setDropExisting(true);
            }
          }}
        />
        <fieldset disabled={scanning || pending} className="m-0 flex flex-col gap-4 border-0 p-0">
          <div className="form-group">
            <label className="form-label" htmlFor="svc-schedule">Schedule item</label>
            <select id="svc-schedule" name="scheduleId" className="form-select" defaultValue={activeRecord ? activeRecord.scheduleId ?? "" : scheduleId ?? ""}>
              <option value="">Not on the schedule</option>
              {schedules.filter((s) => s.equipmentId === unit.id).map((s) => <option key={s.id} value={s.id}>{s.category} · {s.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="svc-type">Service</label>
            <input id="svc-type" name="serviceType" className="form-input" defaultValue={activeRecord?.serviceType} placeholder="Defaults to the schedule item's name" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="form-group">
              <label className="form-label" htmlFor="svc-date">Date</label>
              <input id="svc-date" name="date" type="date" className="form-input" required defaultValue={activeRecord?.date ?? today()} />
            </div>
            {meter && (
              <div className="form-group">
                <label className="form-label" htmlFor="svc-reading">{meter}</label>
                <input
                  id="svc-reading"
                  name="reading"
                  className="form-input font-mono"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  defaultValue={initialReading ?? undefined}
                  placeholder={currentUnitReading != null ? `On file: ${formatMileage(currentUnitReading)}` : "From the invoice"}
                />
              </div>
            )}
            <div className="form-group">
              <label className="form-label" htmlFor="svc-cost">Cost (USD)</label>
              <input id="svc-cost" name="cost" className="form-input font-mono" inputMode="decimal" pattern="[0-9]*[.]?[0-9]{0,2}" defaultValue={activeRecord?.cost ?? undefined} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="svc-shop">Shop</label>
              <input id="svc-shop" name="shop" className="form-input" defaultValue={activeRecord?.shop ?? undefined} />
            </div>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="svc-notes">Notes</label>
            <textarea id="svc-notes" name="notes" className="form-textarea" rows={2} defaultValue={activeRecord?.notes ?? undefined} />
          </div>
        </fieldset>
        {duplicate && (
          <div role="alert" className="alert-item alert-item-yellow flex-col items-start gap-2">
            <strong>A matching service is already logged for this day.</strong>
            <span className="text-sm">
              {[
                duplicate.serviceType,
                formatDate(duplicate.date),
                duplicate.cost != null ? formatCurrency(duplicate.cost) : null,
                duplicate.mileage != null ? `${formatMileage(duplicate.mileage)} mi` : null,
                duplicate.hours != null ? `${formatMileage(duplicate.hours)} hrs` : null,
                duplicate.shop,
              ].filter(Boolean).join(" · ")}
            </span>
            {duplicate.notes && <span className="text-secondary text-xs">Notes: {duplicate.notes}</span>}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" className="btn btn-secondary btn-sm" onClick={switchToDuplicateEdit}>
                Update existing record
              </button>
              <span className="text-secondary text-xs">Or click &ldquo;Save separate entry&rdquo; below if both happened.</span>
            </div>
          </div>
        )}
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}
