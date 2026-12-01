"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  attachReceiptAction,
  createEquipmentAction,
  decodeVinAction,
  removeAttachmentAction,
  updateEquipmentAction,
} from "@/app/(app)/actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "./PhotoButton";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";

type UnitType = "tractor" | "trailer" | "reefer";

/** A saved unit's editable details. */
export interface EditableUnit {
  id: string;
  unitNumber: string;
  type: UnitType;
  year: string | null;
  make: string | null;
  model: string | null;
  engineSize: string | null;
  vin: string | null;
  notes: string | null;
  photoId?: string | null;
}

/**
 * Add a unit, applying the default PM schedule for its type, or edit one (`existing`). The type is fixed
 * once a unit exists, because its schedule and history depend on it.
 */
export function AddEquipmentSheet({ open, onClose, existing }: { open: boolean; onClose: () => void; existing?: EditableUnit }) {
  const router = useRouter();
  const [type, setType] = useState<UnitType>(existing?.type ?? "tractor");
  const [unitNumber, setUnitNumber] = useState(existing?.unitNumber ?? "");
  const [year, setYear] = useState(existing?.year ?? "");
  const [make, setMake] = useState(existing?.make ?? "");
  const [model, setModel] = useState(existing?.model ?? "");
  const [engineSize, setEngineSize] = useState(existing?.engineSize ?? "");
  const [vin, setVin] = useState(existing?.vin ?? "");
  const [startingReading, setStartingReading] = useState("");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [vinBusy, setVinBusy] = useState(false);
  const [vinMessage, setVinMessage] = useState<string | null>(null);
  const { file: photo, preview, hold: holdPhoto } = useHeldPhoto();
  const [dropExistingPhoto, setDropExistingPhoto] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  const existingPhoto = existing?.photoId && !dropExistingPhoto && !photo ? existing.photoId : null;

  function close() {
    if (!existing) {
      setType("tractor");
      setUnitNumber("");
      setYear("");
      setMake("");
      setModel("");
      setEngineSize("");
      setVin("");
      setStartingReading("");
      setNotes("");
    }
    setVinMessage(null);
    holdPhoto(null);
    setDropExistingPhoto(false);
    clearError();
    onClose();
  }

  async function handleDecodeVin() {
    clearError();
    setVinMessage(null);
    setVinBusy(true);
    try {
      const r = await decodeVinAction(vin);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      if (r.data.year) setYear(r.data.year);
      if (r.data.make) setMake(r.data.make);
      if (r.data.model) setModel(r.data.model);
      if (r.data.engineSize) setEngineSize(r.data.engineSize);
      setVinMessage("VIN decoded. Review the filled fields before saving.");
    } catch {
      setError("Decode failed. Check your connection or enter details manually.");
    } finally {
      setVinBusy(false);
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Blank fields become null on edit so a cleared value is actually cleared.
    const text = (v: string) => v.trim() || (existing ? null : undefined);
    const details = {
      unitNumber: unitNumber.trim(),
      year: text(year),
      make: text(make),
      model: text(model),
      engineSize: type === "trailer" ? (existing ? null : undefined) : text(engineSize),
      vin: text(vin.toUpperCase()),
      notes: text(notes),
    };

    const outcome = await run(async () => {
      if (existing) {
        const result = await updateEquipmentAction(existing.id, details);
        if (!result.ok) return { result, photoError: null as string | null, id: existing.id };
        let photoError: string | null = null;
        if (photo) {
          const form = new FormData();
          form.set("kind", "unit_photo");
          form.set("parentId", existing.id);
          form.set("photo", photo);
          const saved = await attachReceiptAction(form);
          if (!saved.ok) photoError = saved.message;
        } else if (dropExistingPhoto && existing.photoId) {
          const removed = await removeAttachmentAction(existing.photoId);
          if (!removed.ok) photoError = removed.message;
        }
        return { result, photoError, id: existing.id };
      }

      const startVal = startingReading.trim() ? Number(startingReading.trim()) : undefined;
      const result = await createEquipmentAction({
        ...details,
        type,
        startingReading: startVal != null && Number.isFinite(startVal) ? startVal : undefined,
      });
      if (!result.ok) return { result, photoError: null as string | null, id: "" };
      let photoError: string | null = null;
      if (photo) {
        const form = new FormData();
        form.set("kind", "unit_photo");
        form.set("parentId", result.id);
        form.set("photo", photo);
        const saved = await attachReceiptAction(form);
        if (!saved.ok) photoError = saved.message;
      }
      return { result, photoError, id: result.id };
    });

    if (!outcome) return;
    if (!outcome.result.ok) {
      setError(outcome.result.message);
      return;
    }
    if (outcome.photoError) {
      toast(`Unit ${details.unitNumber} saved (photo failed: ${outcome.photoError})`);
    } else {
      toast(`Unit ${details.unitNumber} ${existing ? "updated" : "added"}`);
    }
    close();
    if (!existing && outcome.id) {
      router.push(`/equipment/${outcome.id}`);
    }
  }

  const placeholders = {
    tractor: { make: "Freightliner", model: "Cascadia", engine: "Detroit DD15" },
    trailer: { make: "Great Dane", model: "53' dry van", engine: "" },
    reefer: { make: "Thermo King", model: "Precedent S-700", engine: "TK486V / Kubota" },
  }[type];

  return (
    <Sheet open={open} onClose={close} title={existing ? `Edit unit ${existing.unitNumber}` : "Add equipment"}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
        <button type="submit" form="equipment-form" className="btn btn-primary" disabled={pending || vinBusy}>
          {existing ? "Save changes" : "Add unit"}
        </button>
      </>}>
      <form id="equipment-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <PhotoButton
            label={existingPhoto || preview ? "Change unit photo" : "Add unit photo"}
            busyLabel="Preparing photo…"
            onError={setError}
            onPhoto={async (file) => {
              clearError();
              holdPhoto(file);
            }}
          />
          <ReceiptPreview
            preview={preview}
            savedId={existingPhoto}
            alt="Unit photo"
            caption={photo ? "Saved with the unit" : "Unit photo on file"}
            onRemove={() => {
              if (photo) holdPhoto(null);
              else setDropExistingPhoto(true);
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="eq-unit">Unit number</label>
            <input
              id="eq-unit"
              name="unitNumber"
              className="form-input"
              required
              maxLength={32}
              placeholder="101"
              value={unitNumber}
              onChange={(e) => setUnitNumber(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="eq-type">Type</label>
            <select
              id="eq-type"
              className="form-select"
              value={type}
              disabled={!!existing}
              aria-describedby={existing ? "eq-type-fixed" : undefined}
              onChange={(e) => setType(e.target.value as typeof type)}
            >
              <option value="tractor">Tractor</option>
              <option value="trailer">Trailer</option>
              <option value="reefer">Reefer (refrigerated trailer)</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="eq-year">Year</label>
            <input
              id="eq-year"
              name="year"
              className="form-input"
              inputMode="numeric"
              maxLength={4}
              placeholder="2021"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="eq-make">Make</label>
            <input
              id="eq-make"
              name="make"
              className="form-input"
              placeholder={placeholders.make}
              value={make}
              onChange={(e) => setMake(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="eq-model">Model</label>
            <input
              id="eq-model"
              name="model"
              className="form-input"
              placeholder={placeholders.model}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>
          {type !== "trailer" && (
            <div className="form-group">
              <label className="form-label" htmlFor="eq-engine">
                {type === "reefer" ? "Reefer unit / engine" : "Engine"}
              </label>
              <input
                id="eq-engine"
                name="engineSize"
                className="form-input"
                placeholder={placeholders.engine}
                value={engineSize}
                onChange={(e) => setEngineSize(e.target.value)}
              />
            </div>
          )}
        </div>

        {!existing && type !== "trailer" && (
          <div className="form-group">
            <label className="form-label" htmlFor="eq-start-reading">
              {type === "reefer" ? "Starting engine hours (optional)" : "Starting odometer (mi, optional)"}
            </label>
            <input
              id="eq-start-reading"
              name="startingReading"
              className="form-input font-mono"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder={type === "reefer" ? "e.g. 4200" : "e.g. 482150"}
              value={startingReading}
              onChange={(e) => setStartingReading(e.target.value.replace(/\D/g, ""))}
            />
          </div>
        )}

        <div className="form-group">
          <label className="form-label" htmlFor="eq-vin">VIN (optional)</label>
          <div className="flex gap-2">
            <input
              id="eq-vin"
              name="vin"
              className="form-input flex-1 font-mono uppercase"
              maxLength={17}
              placeholder="17-character VIN"
              value={vin}
              onChange={(e) => { setVin(e.target.value.toUpperCase()); setVinMessage(null); }}
            />
            <button
              type="button"
              className="btn btn-secondary shrink-0"
              disabled={vinBusy || !vin.trim()}
              onClick={handleDecodeVin}
            >
              {vinBusy ? "Decoding…" : "Decode"}
            </button>
          </div>
          {vinMessage && <span className="text-secondary text-xs" role="status">{vinMessage}</span>}
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="eq-notes">Notes (optional)</label>
          <textarea
            id="eq-notes"
            name="notes"
            className="form-textarea"
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        {existing
          ? <p id="eq-type-fixed" className="text-secondary text-xs">The type can&apos;t change once a unit exists; its schedule and history depend on it.</p>
          : <p className="text-secondary text-xs">The standard PM-A, PM-B, PM-C, and annual schedule for this type is added automatically. You can edit it after.</p>}
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}
