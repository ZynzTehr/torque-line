"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { recordReadingAction } from "@/app/(app)/actions";
import { readMeterAction } from "@/app/(app)/ai-actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "@/components/fleet/PhotoButton";
import { AddEquipmentButton } from "@/components/fleet/UnitActions";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatMileage, getStalenessClass, getStalenessLabel } from "@/domain/format";
import type { BoardEquipment } from "@/domain/workboard";

interface AiReadingResult {
  value: number | null;
  confidence: "high" | "medium" | "low";
  notes: string;
}

const CONFIDENCE_BADGE = {
  high: "badge-green",
  medium: "badge-yellow",
  low: "badge-red",
} as const;

export function ReadingsPageClient({
  units,
  initialUnitId,
  hasTrailersOnly,
}: {
  units: BoardEquipment[];
  initialUnitId?: string;
  hasTrailersOnly: boolean;
}) {
  const defaultUnitId = (initialUnitId && units.some((u) => u.id === initialUnitId) ? initialUnitId : units[0]?.id) ?? "";
  const [selectedId, setSelectedId] = useState(defaultUnitId);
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

  if (units.length === 0) {
    return (
      <section className="workboard-welcome">
        <span className="section-eyebrow">Meter readings</span>
        <h3>{hasTrailersOnly ? "Only trailers on file." : "No metered units yet."}</h3>
        <p>
          {hasTrailersOnly
            ? "Trailers are tracked by service date and don't have odometers or hour meters. Add a tractor or reefer to log meter readings."
            : "Add a tractor or reefer to log odometer mileage or reefer engine hours."}
        </p>
        <AddEquipmentButton label="Add equipment" primary />
      </section>
    );
  }

  const unit = units.find((u) => u.id === selectedId) ?? units[0];
  const hours = unit.type === "reefer";
  const suffix = hours ? "hrs" : "mi";
  const current = hours ? unit.currentHours : unit.currentMileage;

  function selectUnit(id: string) {
    scanSeqRef.current += 1;
    setScanning(false);
    setSelectedId(id);
    setValue("");
    setFromPhoto(false);
    setLower(null);
    setNote("");
    setAiResult(null);
    clearError();
    holdPhoto(null);
  }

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
      setValue("");
      setFromPhoto(false);
      setLower(null);
      setNote("");
      setAiResult(null);
      holdPhoto(null);
      return;
    }
    if (result.code === "needs-confirmation") {
      setLower({ current: result.current, next: result.next });
      return;
    }
    setError(result.message);
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <section className="card flex flex-col gap-4" aria-labelledby="update-reading-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <span className="section-eyebrow">Odometer &amp; reefer hours</span>
            <h3 id="update-reading-title">Log a meter reading</h3>
          </div>
          <Link href={`/equipment/${unit.id}`} className="btn btn-ghost btn-sm">Open Unit {unit.unitNumber} →</Link>
        </div>

        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="form-group">
            <label className="form-label" htmlFor="readings-unit">Unit</label>
            <select
              id="readings-unit"
              className="form-select"
              value={unit.id}
              onChange={(e) => selectUnit(e.target.value)}
            >
              {units.map((u) => {
                const isReefer = u.type === "reefer";
                const cur = isReefer ? u.currentHours : u.currentMileage;
                const readingText = cur == null ? "No reading" : `${formatMileage(cur)} ${isReefer ? "hrs" : "mi"}`;
                const desc = [u.year, u.make, u.model].filter(Boolean).join(" ");
                return (
                  <option key={u.id} value={u.id}>
                    Unit {u.unitNumber}{desc ? ` · ${desc}` : ""} ({isReefer ? "Reefer" : "Tractor"}) — {readingText}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-surface-muted px-3 py-2 text-sm">
            <span>
              Current {hours ? "engine hours" : "odometer"}:{" "}
              <strong className="font-mono text-fg">
                {current == null ? "No reading yet" : `${formatMileage(current)} ${suffix}`}
              </strong>
            </span>
            <span className={`staleness ${getStalenessClass(unit.readingUpdatedAt)}`}>
              <span className="staleness-dot" />
              {getStalenessLabel(unit.readingUpdatedAt)}
            </span>
          </div>

          {hours && (
            <p className="text-secondary rounded border border-line bg-surface-muted px-3 py-2 text-xs">
              Reefer display tip: Thermo King: Menu &gt; Hourmeters/Gauges; Carrier: Unit/Engine Hours.
            </p>
          )}

          <PhotoButton
            key={unit.id}
            label={hours ? "Read hours from photo" : "Read odometer from photo"}
            onError={setError}
            onPhoto={async (photo) => {
              const seq = ++scanSeqRef.current;
              const targetUnitId = unit.id;
              clearError();
              setAiResult(null);
              setFromPhoto(false);
              holdPhoto(photo);
              setScanning(true);
              try {
                const form = new FormData();
                form.set("equipmentId", targetUnitId);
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
                ? "alert-item alert-item-yellow flex-col items-start gap-1"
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
              {aiResult.value != null && (
                <p className="text-secondary text-xs">Check this against the display before saving.</p>
              )}
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="readings-value">
              {hours ? "Engine hours" : "Odometer mileage"}
            </label>
            <input
              id="readings-value"
              className="form-input font-mono"
              inputMode="numeric"
              pattern="[0-9]*"
              required
              disabled={scanning || pending}
              placeholder={current != null ? `On file: ${formatMileage(current)}` : hours ? "e.g. 8420" : "e.g. 482150"}
              value={value}
              onChange={(e) => { setValue(e.target.value.replace(/\D/g, "")); setFromPhoto(false); setLower(null); }}
            />
          </div>

          {lower && (
            <div role="alert" className="alert-item alert-item-yellow flex-col items-start gap-2">
              <strong>This reading is lower than the one on file.</strong>
              <span className="text-sm">
                New {formatMileage(lower.next)} {suffix}, on file {formatMileage(lower.current)} {suffix}.
                That usually means a typo. If the meter was replaced or rolled over, explain why below.
              </span>
              <label className="form-label mt-1" htmlFor="readings-lower-note">Reason</label>
              <input
                id="readings-lower-note"
                className="form-input"
                disabled={scanning || pending}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Odometer replaced at 482,150"
              />
            </div>
          )}

          {error && <p role="alert" className="text-danger text-sm">{error}</p>}

          <div className="flex justify-end">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={scanning || pending || !value || (lower !== null && !note.trim())}
            >
              {lower ? "Save anyway" : "Save reading"}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="fleet-readings-title">
        <div className="section-heading">
          <div>
            <span className="section-eyebrow">{units.length} metered {units.length === 1 ? "unit" : "units"}</span>
            <h3 id="fleet-readings-title">Current readings</h3>
          </div>
        </div>
        <div className="fleet-register-wrap" tabIndex={0} role="region" aria-label="Fleet meter readings" data-no-swipe>
          <table className="fleet-register">
            <thead>
              <tr>
                <th>Unit</th>
                <th>Equipment</th>
                <th>Current reading</th>
                <th>Freshness</th>
                <th><span className="sr-only">Select</span></th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => {
                const isReefer = u.type === "reefer";
                const cur = isReefer ? u.currentHours : u.currentMileage;
                const active = u.id === unit.id;
                return (
                  <tr key={u.id}>
                    <td>
                      <Link className="unit-link unit-identity" href={`/equipment/${u.id}`}>
                        <strong>Unit {u.unitNumber}</strong>
                      </Link>
                    </td>
                    <td>
                      <strong>{[u.year, u.make, u.model].filter(Boolean).join(" ") || u.type}</strong>
                      <span className="register-sub">{isReefer ? "Reefer" : "Tractor"}</span>
                    </td>
                    <td className="font-mono text-sm">
                      {cur == null ? "Not recorded" : `${formatMileage(cur)} ${isReefer ? "hrs" : "mi"}`}
                    </td>
                    <td>
                      <span className={`staleness ${getStalenessClass(u.readingUpdatedAt)}`}>
                        <span className="staleness-dot" />
                        {getStalenessLabel(u.readingUpdatedAt)}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
                        onClick={() => selectUnit(u.id)}
                      >
                        {active ? "Selected" : "Update"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
