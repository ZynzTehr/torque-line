"use client";

import { useMemo, useState, type FormEvent } from "react";
import { addFuelStopAction, attachReceiptAction, removeAttachmentAction, updateFuelStopAction } from "@/app/(app)/actions";
import { readFuelReceiptAction } from "@/app/(app)/ai-actions";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency } from "@/domain/format";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "./PhotoButton";

type Product = "diesel" | "def" | "reefer";
type Line = { gallons: string; price: string; subtotal: string; reading: string };
type Confidence = "high" | "medium" | "low";
const EMPTY: Line = { gallons: "", price: "", subtotal: "", reading: "" };
const LABEL: Record<Product, string> = { diesel: "Diesel", def: "DEF", reefer: "Reefer fuel" };
const CONFIDENCE_BADGE: Record<Confidence, string> = {
  high: "badge-green",
  medium: "badge-yellow",
  low: "badge-red",
};
const today = () => new Date().toLocaleDateString("en-CA");
const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
const text = (v: number | null | undefined) => (v == null ? "" : String(v));

export type FuelUnitOption = { id: string; unitNumber: string; label?: string };

/** A saved stop as the edit form needs it. */
export interface EditableFuelStop {
  id: string; date: string; station: string | null; notes: string | null; receiptId: string | null;
  lines: { equipmentId: string; product: Product; gallons: number | null; pricePerGallon: number | null; subtotal: number; odometer: number | null; hours: number | null }[];
}

function linesFrom(stop?: EditableFuelStop): Record<Product, Line> {
  const all = { diesel: EMPTY, def: EMPTY, reefer: EMPTY };
  for (const l of stop?.lines ?? []) {
    all[l.product] = {
      gallons: text(l.gallons),
      price: l.pricePerGallon != null ? l.pricePerGallon.toFixed(3) : "",
      subtotal: l.subtotal.toFixed(2),
      reading: text(l.product === "reefer" ? l.hours : l.odometer),
    };
  }
  return all;
}

/**
 * One stop, one receipt, up to three products; unused products stay blank. With `existing` it edits that
 * stop. A receipt photo, read by the assistant or attached as is, is saved with the stop.
 */
export function AddFuelStopSheet({ open, onClose, tractors, reefers, existing }: {
  open: boolean; onClose: () => void; tractors: FuelUnitOption[]; reefers: FuelUnitOption[]; existing?: EditableFuelStop;
}) {
  if (!open) return null;
  return <AddFuelStopSheetContent onClose={onClose} tractors={tractors} reefers={reefers} existing={existing} />;
}

function AddFuelStopSheetContent({ onClose, tractors, reefers, existing }: {
  onClose: () => void; tractors: FuelUnitOption[]; reefers: FuelUnitOption[]; existing?: EditableFuelStop;
}) {
  const defaultTruck = existing?.lines.find((l) => l.product !== "reefer")?.equipmentId
    ?? (tractors.length === 1 ? tractors[0].id : "");
  const defaultReefer = existing?.lines.find((l) => l.product === "reefer")?.equipmentId
    ?? (reefers.length === 1 ? reefers[0].id : "");

  const [lines, setLines] = useState<Record<Product, Line>>(() => linesFrom(existing));
  const [truck, setTruck] = useState(defaultTruck);
  const [reefer, setReefer] = useState(defaultReefer);
  const [date, setDate] = useState(existing?.date ?? today());
  const [station, setStation] = useState(existing?.station ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [scanning, setScanning] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ confidence: Confidence; message: string; empty?: boolean } | null>(null);
  const { file: receipt, preview, hold } = useHeldPhoto();
  const [dropExisting, setDropExisting] = useState(false);
  const [savedWithoutReceipt, setSavedWithoutReceipt] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();
  const existingReceipt = existing?.receiptId && !dropExisting && !receipt ? existing.receiptId : null;
  const close = () => {
    hold(null);
    setDropExisting(false);
    setSavedWithoutReceipt(false);
    clearError();
    setAiStatus(null);
    onClose();
  };

  const update = (p: Product, field: keyof Line, value: string) => setLines((all) => {
    const next = { ...all[p], [field]: value };
    if ((field === "gallons" || field === "price") && next.gallons && next.price) {
      const calc = Number(next.gallons) * Number(next.price);
      if (Number.isFinite(calc) && calc >= 0) {
        next.subtotal = (Math.round(calc * 100) / 100).toFixed(2);
      }
    }
    return { ...all, [p]: next };
  });
  const hasTractors = tractors.length > 0;
  const hasReefers = reefers.length > 0;
  const products = useMemo(
    () => (Object.keys(LABEL) as Product[]).filter((p) => (p === "reefer" ? hasReefers : hasTractors)),
    [hasTractors, hasReefers],
  );
  const total = useMemo(() => products.reduce((sum, p) => sum + Math.round((Number(lines[p].subtotal) || 0) * 100), 0) / 100, [lines, products]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const started = products.find((p) => lines[p].subtotal.trim() === "" && (lines[p].gallons || lines[p].price || lines[p].reading));
    if (started) { setError(`Enter the ${LABEL[started]} subtotal, or clear that row.`); return; }
    const used = products.filter((p) => lines[p].subtotal.trim() !== "");
    if (!used.length) { setError("Enter the subtotal for at least one product."); return; }
    if (used.some((p) => p !== "reefer") && !truck) { setError("Choose a truck for diesel or DEF."); return; }
    if (used.includes("reefer") && !reefer) { setError("Choose a reefer unit for reefer fuel."); return; }

    const input = {
      date, station: station || undefined, notes: notes || undefined,
      lines: used.map((p) => ({
        equipmentId: p === "reefer" ? reefer : truck, product: p,
        gallons: num(lines[p].gallons), pricePerGallon: num(lines[p].price), subtotal: Number(lines[p].subtotal),
        ...(p === "reefer" ? { hours: num(lines[p].reading) } : p === "diesel" ? { odometer: num(lines[p].reading) } : {}),
      })),
    };
    const outcome = await run(async () => {
      const r = existing ? await updateFuelStopAction(existing.id, input) : await addFuelStopAction(input);
      if (!r.ok) return { r, receiptError: null as string | null };
      let receiptError: string | null = null;
      if (receipt) {
        const form = new FormData();
        form.set("kind", "fuel_receipt"); form.set("parentId", r.id); form.set("photo", receipt);
        const saved = await attachReceiptAction(form);
        if (!saved.ok) receiptError = saved.message;
      } else if (dropExisting && existing?.receiptId) {
        const removed = await removeAttachmentAction(existing.receiptId);
        if (!removed.ok) receiptError = removed.message;
      }
      return { r, receiptError };
    });
    if (!outcome) return;
    if (!outcome.r.ok) { setError(outcome.r.message); return; }
    if (outcome.receiptError) { setSavedWithoutReceipt(true); setError(`The fuel stop was saved, but the receipt photo wasn't: ${outcome.receiptError}`); return; }
    toast(`Fuel stop ${existing ? "updated" : "logged"} (${formatCurrency(total)})`);
    if (!existing) { setLines({ diesel: EMPTY, def: EMPTY, reefer: EMPTY }); setStation(""); setNotes(""); }
    close();
  }

  return (
    <Sheet open={true} onClose={close} title={existing ? "Edit fuel stop" : "Add fuel stop"}
      footer={savedWithoutReceipt ? <button type="button" className="btn btn-primary" onClick={close}>Close</button> : <>
        <span className="text-secondary mr-auto self-center text-sm">Total <strong className="text-fg font-mono">{formatCurrency(total)}</strong></span>
        <button type="button" className="btn btn-ghost" onClick={close} disabled={scanning || pending}>Cancel</button>
        <button type="submit" form="fuel-form" className="btn btn-primary" disabled={scanning || pending}>{existing ? "Save changes" : "Save stop"}</button>
      </>}>
      <form id="fuel-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <PhotoButton
            label={existing ? "Re-read a receipt photo" : "Fill from receipt photo"}
            onError={setError}
            onPhoto={async (photo) => {
              clearError();
              setAiStatus(null);
              hold(photo);
              setScanning(true);
              try {
                const form = new FormData();
                form.set("photo", photo);
                const r = await readFuelReceiptAction(form);
                if (!r.ok) { setError(`${r.message} The photo will still be saved with the stop.`); return; }
                if (r.date) setDate(r.date);
                if (r.location) setStation(r.location);
                if (r.notes) setNotes(r.notes);
                let filledCount = 0;
                setLines((all) => {
                  const next = { ...all };
                  for (const item of r.items) {
                    if (!item.fuel_type) continue;
                    filledCount += 1;
                    const computedTotal = item.total_cost != null
                      ? item.total_cost
                      : (item.gallons != null && item.price_per_gallon != null
                        ? Math.round(item.gallons * item.price_per_gallon * 100) / 100
                        : null);
                    next[item.fuel_type] = {
                      gallons: item.gallons?.toString() ?? "",
                      price: item.price_per_gallon != null ? item.price_per_gallon.toFixed(3) : "",
                      subtotal: computedTotal != null ? computedTotal.toFixed(2) : "",
                      reading: item.fuel_type === "diesel"
                        ? r.odometer?.toString() ?? ""
                        : item.fuel_type === "reefer" ? r.hours?.toString() ?? "" : "",
                    };
                  }
                  return next;
                });
                if (filledCount === 0) {
                  setAiStatus({
                    confidence: r.confidence,
                    empty: true,
                    message: "No fuel line items were detected on this receipt. Enter the amounts manually below.",
                  });
                } else {
                  setAiStatus({
                    confidence: r.confidence,
                    message: `Filled ${filledCount} fuel product${filledCount === 1 ? "" : "s"} from the receipt. Check the units and amounts before saving.`,
                  });
                }
              } finally {
                setScanning(false);
              }
            }}
          />
          <PhotoButton label="Attach photo only" busyLabel="Preparing photo…" onError={setError} onPhoto={async (photo) => hold(photo)} />
        </div>
        <ReceiptPreview
          preview={preview}
          savedId={existingReceipt}
          onRemove={() => {
            if (receipt) { hold(null); setAiStatus(null); clearError(); }
            else setDropExisting(true);
          }}
        />
        {aiStatus && (
          <div
            role="status"
            className={aiStatus.confidence === "low" || aiStatus.empty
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
        <fieldset disabled={scanning || pending} className="m-0 flex flex-col gap-4 border-0 p-0">
          <div className="grid grid-cols-2 gap-3">
            <div className="form-group">
              <label className="form-label" htmlFor="fuel-date">Date</label>
              <input id="fuel-date" type="date" className="form-input" required value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="fuel-station">Station</label>
              <input id="fuel-station" className="form-input" value={station} onChange={(e) => setStation(e.target.value)} placeholder="Love's #512" />
            </div>
            {tractors.length > 0 && (
              <div className="form-group">
                <label className="form-label" htmlFor="fuel-truck">Truck (diesel, DEF)</label>
                <select id="fuel-truck" className="form-select" value={truck} onChange={(e) => setTruck(e.target.value)}>
                  {tractors.length > 1 && <option value="">Choose a truck</option>}
                  {tractors.map((t) => (
                    <option key={t.id} value={t.id}>
                      Unit {t.unitNumber}{t.label ? ` · ${t.label}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {reefers.length > 0 && (
              <div className="form-group">
                <label className="form-label" htmlFor="fuel-reefer">Reefer</label>
                <select id="fuel-reefer" className="form-select" value={reefer} onChange={(e) => setReefer(e.target.value)}>
                  {reefers.length > 1 && <option value="">Choose a reefer</option>}
                  {reefers.map((t) => (
                    <option key={t.id} value={t.id}>
                      Unit {t.unitNumber}{t.label ? ` · ${t.label}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {products.map((p) => (
            <fieldset key={p} className="card !p-3">
              <legend className="px-1 text-sm font-semibold">{LABEL[p]}</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="form-group">
                  <span className="form-label text-[11px]" aria-hidden="true">Gallons</span>
                  <input aria-label={`${LABEL[p]} gallons`} className="form-input font-mono" inputMode="decimal" placeholder="0.000" value={lines[p].gallons} onChange={(e) => update(p, "gallons", e.target.value)} />
                </div>
                <div className="form-group">
                  <span className="form-label text-[11px]" aria-hidden="true">$/gal</span>
                  <input aria-label={`${LABEL[p]} price per gallon`} className="form-input font-mono" inputMode="decimal" placeholder="3.899" value={lines[p].price} onChange={(e) => update(p, "price", e.target.value)} />
                </div>
                <div className="form-group">
                  <span className="form-label text-[11px]" aria-hidden="true">Subtotal ($)</span>
                  <input aria-label={`${LABEL[p]} subtotal`} className="form-input font-mono" inputMode="decimal" placeholder="0.00" value={lines[p].subtotal} onChange={(e) => update(p, "subtotal", e.target.value)} />
                </div>
                {p !== "def" && (
                  <div className="form-group">
                    <span className="form-label text-[11px]" aria-hidden="true">{p === "reefer" ? "Hours" : "Odometer"}</span>
                    <input aria-label={p === "reefer" ? "Reefer hours" : "Odometer"} className="form-input font-mono" inputMode="numeric" placeholder={p === "reefer" ? "Hours" : "Miles"} value={lines[p].reading} onChange={(e) => update(p, "reading", e.target.value.replace(/\D/g, ""))} />
                  </div>
                )}
              </div>
            </fieldset>
          ))}
          <div className="form-group">
            <label className="form-label" htmlFor="fuel-notes">Notes</label>
            <textarea id="fuel-notes" className="form-textarea" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </fieldset>
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}

export function AddFuelStopButton(props: { tractors: FuelUnitOption[]; reefers: FuelUnitOption[] }) {
  const [open, setOpen] = useState(false);
  if (!props.tractors.length && !props.reefers.length) return null;
  return (
    <>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(true)}>+ Fuel stop</button>
      {open && <AddFuelStopSheet open onClose={() => setOpen(false)} {...props} />}
    </>
  );
}
