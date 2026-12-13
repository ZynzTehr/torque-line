"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { recordReadingAction } from "@/app/(app)/actions";
import { readMeterAction } from "@/app/(app)/ai-actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "./PhotoButton";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatMileage } from "@/domain/format";
import type { BoardEquipment } from "@/domain/workboard";

type Confidence = "high" | "medium" | "low";
const CONFIDENCE_BADGE: Record<Confidence, string> = {
  high: "badge-green",
  medium: "badge-yellow",
  low: "badge-red",
};

interface AiReadingResult {
  value: number | null;
  confidence: Confidence;
  notes: string;
}

/** Enter a meter reading. A lower value is never saved without an explicit, explained confirmation. */
export function ReadingSheet({ unit, open, onClose }: { unit: BoardEquipment; open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <ReadingSheetContent key={unit.id} unit={unit} onClose={onClose} />;
}

function ReadingSheetContent({ unit, onClose }: { unit: BoardEquipment; onClose: () => void }) {
  const hours = unit.type === "reefer";
  const suffix = hours ? "hrs" : "mi";
  const current = hours ? unit.currentHours : unit.currentMileage;
  const [value, setValue] = useState("");
  const [fromPhoto, setFromPhoto] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [lower, setLower] = useState<{ current: number; next: number } | null>(null);
  const [note, setNote] = useState("");
  const [aiResult, setAiResult] = useState<AiReadingResult | null>(null);
  const scanSeqRef = useRef(0);
  const { preview, hold: holdPhoto } = useHeldPhoto();
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  useEffect(() => () => {
    scanSeqRef.current += 1;
  }, []);

  const reset = () => {
    scanSeqRef.current += 1;
    setScanning(false);
    setValue("");
    setFromPhoto(false);
    setLower(null);
    setNote("");
    clearError();
    setAiResult(null);
    holdPhoto(null);
  };
  const close = () => { reset(); onClose(); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (scanning) return;
    const numericValue = Number(value);
    const result = await run(() => recordReadingAction({
      equipmentId: unit.id,
      value: numericValue,
      fromPhoto,
      ...(lower ? { confirmLower: true, note } : {}),
    }));
    if (!result) return;
    if (result.ok) {
      toast(`Unit ${unit.unitNumber} updated to ${formatMileage(numericValue)} ${suffix}`);
      close();
      return;
    }
    if (result.code === "needs-confirmation") { setLower({ current: result.current, next: result.next }); return; }
    setError(result.message);
  }

  return (
    <Sheet open={true} onClose={close} title={`Update reading · Unit ${unit.unitNumber}`}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={close} disabled={pending}>Cancel</button>
        <button type="submit" form="reading-form" className="btn btn-primary" disabled={scanning || pending || !value || (lower !== null && !note.trim())}>
          {lower ? "Save anyway" : "Save reading"}
        </button>
      </>}>
      <form id="reading-form" onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-secondary text-sm">On file: <strong className="text-fg">{current == null ? "No reading yet" : `${formatMileage(current)} ${suffix}`}</strong></p>
        {hours && (
          <p className="text-secondary rounded border border-line bg-surface-muted px-3 py-2 text-xs">
            Reefer display tip: Thermo King: Menu &gt; Hourmeters/Gauges; Carrier: Unit/Engine Hours.
          </p>
        )}
        <PhotoButton
          label={hours ? "Read hours from photo" : "Read odometer from photo"}
          onError={setError}
          onPhoto={async (photo) => {
            const seq = ++scanSeqRef.current;
            clearError();
            setAiResult(null);
            setFromPhoto(false);
            holdPhoto(photo);
            setScanning(true);
            try {
              const form = new FormData();
              form.set("equipmentId", unit.id);
              form.set("photo", photo);
              const r = await readMeterAction(form);
              if (scanSeqRef.current !== seq) return;
              if (!r.ok) { setError(r.message); return; }
              setAiResult({ value: r.value, confidence: r.confidence, notes: r.notes });
              if (r.value != null) {
                setValue(String(r.value));
                setFromPhoto(true);
                setLower(null);
              }
            } catch (err) {
              if (scanSeqRef.current !== seq) return;
              throw err;
            } finally {
              if (scanSeqRef.current === seq) setScanning(false);
            }
          }}
        />
        <ReceiptPreview
          preview={preview}
          savedId={null}
          alt="Meter photo"
          caption="Meter photo"
          onRemove={() => {
            scanSeqRef.current += 1;
            setScanning(false);
            setFromPhoto(false);
            holdPhoto(null);
            setAiResult(null);
            clearError();
          }}
        />
        {aiResult && (
          <div
            role="status"
            className={aiResult.confidence === "low" || aiResult.value == null
              ? "alert-item alert-item-yellow flex-col items-start gap-1 text-sm"
              : "rounded border border-line bg-surface-muted px-3 py-2 text-sm"}
          >
            <div className="flex flex-wrap items-center gap-2">
              {aiResult.value != null ? (
                <strong>Read {formatMileage(aiResult.value)} {suffix}</strong>
              ) : (
                <strong>No meter reading detected</strong>
              )}
              <span className={`badge ${CONFIDENCE_BADGE[aiResult.confidence]}`}>
                {aiResult.confidence} confidence
              </span>
            </div>
            {aiResult.notes && <p className="text-secondary text-xs">{aiResult.notes}</p>}
            <p className="text-secondary text-xs">
              {aiResult.value != null
                ? "Check this against the display before saving."
                : "Enter the reading manually below or try a clearer photo."}
            </p>
          </div>
        )}
        <div className="form-group">
          <label className="form-label" htmlFor="reading-value">{hours ? "Engine hours" : "Odometer"}</label>
          <input id="reading-value" className="form-input font-mono" inputMode="numeric" pattern="[0-9]*" required
            disabled={scanning || pending}
            value={value} onChange={(e) => { setValue(e.target.value.replace(/\D/g, "")); setFromPhoto(false); setLower(null); }} />
        </div>
        {lower && (
          <div role="alert" className="alert-item alert-item-yellow flex-col items-start gap-2">
            <strong>This reading is lower than the one on file.</strong>
            <span className="text-sm">New {formatMileage(lower.next)} {suffix}, on file {formatMileage(lower.current)} {suffix}. That usually means a typo. If the odometer was replaced or rolled over, say so below.</span>
            <label className="form-label mt-1" htmlFor="reading-note">Reason</label>
            <input id="reading-note" className="form-input" disabled={scanning || pending} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Odometer replaced at 482,150" />
          </div>
        )}
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}
