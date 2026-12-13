"use client";

import { useMemo, useState, type FormEvent } from "react";
import { attachReceiptAction, createPermitAction, removeAttachmentAction, renewPermitAction, updatePermitAction } from "@/app/(app)/actions";
import { readPermitDocumentAction } from "@/app/(app)/ai-actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "@/components/fleet/PhotoButton";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { getEligiblePermitTypes, isPermitType, PERMIT_DEFINITIONS, type PermitTypeKey } from "@/domain/permits";
import type { EquipmentType } from "@/domain/types";

export interface PermitUnitOption {
  id: string;
  unitNumber: string;
  type: EquipmentType;
  label: string;
}

export interface EditablePermit {
  id: string;
  equipmentId: string;
  permitType: string;
  permitNumber: string;
  jurisdiction: string | null;
  issueDate: string | null;
  expirationDate: string | null;
  permanent: boolean;
  fee: number | null;
  notes: string | null;
  renewedFromId: string | null;
  documentId: string | null;
}

const today = () => new Date().toLocaleDateString("en-CA");

function nextYear(dateStr: string | null | undefined): string {
  const base = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? new Date(`${dateStr}T00:00:00Z`) : new Date();
  base.setUTCFullYear(base.getUTCFullYear() + 1);
  return base.toISOString().slice(0, 10);
}

/** Add, edit, or renew (`renewing`) a permit/credential with unit-scoped permit types and document photo. */
export function PermitSheet({
  open,
  onClose,
  units,
  existing,
  renewing,
  defaultUnitId,
  defaultPermitType,
  scanSlot,
}: {
  open: boolean;
  onClose: () => void;
  units: PermitUnitOption[];
  existing?: EditablePermit;
  renewing?: EditablePermit;
  defaultUnitId?: string;
  defaultPermitType?: PermitTypeKey;
  scanSlot?: (apply: (fields: {
    permitType?: PermitTypeKey;
    permitNumber?: string | null;
    jurisdiction?: string | null;
    issueDate?: string | null;
    expirationDate?: string | null;
    permanent?: boolean;
    fee?: number | null;
    notes?: string | null;
    equipmentId?: string | null;
    photo?: File;
    statusNote?: string;
  }) => void) => React.ReactNode;
}) {
  const source = existing ?? renewing;
  const initialUnitId = source?.equipmentId ?? defaultUnitId ?? units[0]?.id ?? "";
  const [equipmentId, setEquipmentId] = useState(initialUnitId);

  const selectedUnit = useMemo(() => units.find((u) => u.id === equipmentId) ?? units[0], [units, equipmentId]);
  const eligibleTypes = useMemo(
    () => (selectedUnit ? getEligiblePermitTypes(selectedUnit.type) : Object.values(PERMIT_DEFINITIONS)),
    [selectedUnit],
  );

  const initialType = (): PermitTypeKey => {
    const candidate = source?.permitType ?? defaultPermitType;
    if (candidate && isPermitType(candidate) && eligibleTypes.some((t) => t.key === candidate)) return candidate;
    return eligibleTypes[0]?.key ?? "custom";
  };

  const [permitType, setPermitType] = useState<PermitTypeKey>(initialType);
  const [permitNumber, setPermitNumber] = useState(source?.permitNumber ?? "");
  const [jurisdiction, setJurisdiction] = useState(source?.jurisdiction ?? "");
  const [issueDate, setIssueDate] = useState(renewing ? today() : (existing?.issueDate ?? ""));
  const [permanent, setPermanent] = useState(existing?.permanent ?? false);
  const [expirationDate, setExpirationDate] = useState(
    renewing ? nextYear(renewing.expirationDate) : (existing?.expirationDate ?? ""),
  );
  const [fee, setFee] = useState(source?.fee != null ? String(source.fee) : "");
  const [notes, setNotes] = useState(renewing ? "" : (existing?.notes ?? ""));
  const [aiNote, setAiNote] = useState<{ text: string; confidence: "high" | "medium" | "low" } | null>(null);
  const { file: docFile, preview, hold: holdDoc } = useHeldPhoto();
  const [dropExisting, setDropExisting] = useState(false);
  const [savedWithoutDoc, setSavedWithoutDoc] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  const existingDoc = existing?.documentId && !dropExisting && !docFile ? existing.documentId : null;
  const activeDef = PERMIT_DEFINITIONS[permitType];

  const handleUnitChange = (nextUnitId: string) => {
    setEquipmentId(nextUnitId);
    const nextUnit = units.find((u) => u.id === nextUnitId);
    if (!nextUnit) return;
    const nextEligible = getEligiblePermitTypes(nextUnit.type);
    if (!nextEligible.some((t) => t.key === permitType)) {
      setPermitType(nextEligible[0]?.key ?? "custom");
    }
  };

  const close = () => {
    clearError();
    setAiNote(null);
    holdDoc(null);
    setDropExisting(false);
    setSavedWithoutDoc(false);
    onClose();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const payload = {
      equipmentId,
      permitType,
      permitNumber: permitNumber.trim(),
      jurisdiction: jurisdiction.trim() || null,
      issueDate: issueDate || null,
      expirationDate: permanent ? null : (expirationDate || null),
      permanent,
      fee: fee.trim() === "" ? null : Number(fee),
      notes: notes.trim() || null,
    };

    const outcome = await run(async () => {
      const r = existing
        ? await updatePermitAction(existing.id, payload)
        : renewing
          ? await renewPermitAction(renewing.id, payload)
          : await createPermitAction(payload);
      if (!r.ok) return { r, docError: null as string | null };

      let docError: string | null = null;
      if (docFile) {
        const form = new FormData();
        form.set("kind", "permit_document");
        form.set("parentId", r.id);
        form.set("photo", docFile);
        const saved = await attachReceiptAction(form);
        if (!saved.ok) docError = saved.message;
      } else if (dropExisting && existing?.documentId) {
        const removed = await removeAttachmentAction(existing.documentId);
        if (!removed.ok) docError = removed.message;
      }
      return { r, docError };
    });

    if (!outcome) return;
    if (!outcome.r.ok) { setError(outcome.r.message); return; }
    if (outcome.docError) {
      setSavedWithoutDoc(true);
      setError(`The permit was saved, but the document photo wasn't: ${outcome.docError}`);
      return;
    }
    const unitLabel = selectedUnit ? `Unit ${selectedUnit.unitNumber}` : "unit";
    toast(
      existing
        ? `${activeDef.label} updated for ${unitLabel}`
        : renewing
          ? `${activeDef.label} renewed for ${unitLabel}`
          : `${activeDef.label} added for ${unitLabel}`,
    );
    close();
  }

  const title = existing
    ? `Edit ${activeDef.label}`
    : renewing
      ? `Renew ${activeDef.label}`
      : "Add permit / credential";

  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      footer={savedWithoutDoc ? (
        <button type="button" className="btn btn-primary" onClick={close}>Close</button>
      ) : (
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
          <button type="submit" form="permit-form" className="btn btn-primary" disabled={pending || !equipmentId}>
            {existing ? "Save changes" : renewing ? "Save renewal" : "Save permit"}
          </button>
        </>
      )}
    >
      <form id="permit-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <PhotoButton
            label={existing ? "Re-read document photo" : "Fill from document photo"}
            onError={setError}
            onPhoto={async (photo) => {
              clearError();
              holdDoc(photo);
              const form = new FormData();
              form.set("photo", photo);
              const r = await readPermitDocumentAction(form);
              if (!r.ok) { setError(`${r.message} The photo will still be saved with the permit.`); return; }
              let targetUnit = selectedUnit;
              if (!renewing && r.matchedEquipmentId) {
                const matched = units.find((u) => u.id === r.matchedEquipmentId);
                if (matched) {
                  setEquipmentId(matched.id);
                  targetUnit = matched;
                }
              }
              const targetEligible = targetUnit ? getEligiblePermitTypes(targetUnit.type) : Object.values(PERMIT_DEFINITIONS);
              if (targetEligible.some((t) => t.key === r.permit_type)) setPermitType(r.permit_type);
              if (r.permit_number) setPermitNumber(r.permit_number);
              if (r.jurisdiction) setJurisdiction(r.jurisdiction);
              if (r.issue_date) setIssueDate(r.issue_date);
              setPermanent(r.permanent);
              if (r.permanent) setExpirationDate("");
              else if (r.expiration_date) setExpirationDate(r.expiration_date);
              if (r.cost != null) setFee(String(r.cost));
              if (r.notes) setNotes(r.notes);
              const matchNote = r.matchedEquipmentId && !renewing ? " Matched unit from document." : "";
              setAiNote({
                confidence: r.confidence,
                text: `Filled from the document.${matchNote} Review every field before saving.`,
              });
            }}
          />
          {scanSlot?.((fields) => {
            if (fields.photo) holdDoc(fields.photo);
            if (fields.equipmentId && units.some((u) => u.id === fields.equipmentId)) handleUnitChange(fields.equipmentId);
            if (fields.permitType) setPermitType(fields.permitType);
            if (fields.permitNumber) setPermitNumber(fields.permitNumber);
            if (fields.jurisdiction) setJurisdiction(fields.jurisdiction);
            if (fields.issueDate) setIssueDate(fields.issueDate);
            if (fields.permanent != null) setPermanent(fields.permanent);
            if (fields.expirationDate) setExpirationDate(fields.expirationDate);
            if (fields.fee != null) setFee(String(fields.fee));
            if (fields.notes) setNotes(fields.notes);
            if (fields.statusNote) setAiNote({ confidence: "medium", text: fields.statusNote });
          })}
          <PhotoButton
            label="Attach photo only"
            busyLabel="Preparing photo…"
            onError={setError}
            onPhoto={async (photo) => holdDoc(photo)}
          />
        </div>
        {aiNote && (
          <div role="status" className={`flex flex-wrap items-center gap-2 text-sm${aiNote.confidence === "low" ? " alert-item alert-item-yellow" : " text-secondary"}`}>
            <span className={`badge ${aiNote.confidence === "high" ? "badge-green" : aiNote.confidence === "medium" ? "badge-yellow" : "badge-red"}`}>
              {aiNote.confidence} confidence
            </span>
            <span>{aiNote.text}</span>
          </div>
        )}
        <ReceiptPreview
          preview={preview}
          savedId={existingDoc}
          alt="Permit document photo"
          caption={preview ? "Saved with the permit" : "Document on file"}
          onRemove={() => {
            if (docFile) { holdDoc(null); setAiNote(null); }
            else setDropExisting(true);
          }}
        />

        <div className="form-group">
          <label className="form-label" htmlFor="permit-unit">Unit</label>
          <select
            id="permit-unit"
            className="form-select"
            value={equipmentId}
            disabled={Boolean(renewing)}
            onChange={(e) => handleUnitChange(e.target.value)}
            required
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>Unit {u.unitNumber}{u.label ? ` · ${u.label}` : ""}</option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="permit-type">Credential type</label>
          <select
            id="permit-type"
            className="form-select"
            value={permitType}
            onChange={(e) => setPermitType(e.target.value as PermitTypeKey)}
          >
            {eligibleTypes.map((def) => (
              <option key={def.key} value={def.key}>{def.label}{def.mandatory ? " (Required)" : ""}</option>
            ))}
          </select>
          <span className="form-hint">{activeDef.description}</span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="permit-number">Permit / Decal #</label>
            <input
              id="permit-number"
              className="form-input font-mono"
              required
              maxLength={100}
              placeholder="IFTA-2026-98124"
              value={permitNumber}
              onChange={(e) => setPermitNumber(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="permit-jurisdiction">Jurisdiction</label>
            <input
              id="permit-jurisdiction"
              className="form-input"
              maxLength={50}
              placeholder="TX, CA, Federal"
              value={jurisdiction}
              onChange={(e) => setJurisdiction(e.target.value)}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="permit-issue">Issue date</label>
            <input
              id="permit-issue"
              type="date"
              className="form-input"
              value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="permit-fee">Fee (USD)</label>
            <input
              id="permit-fee"
              className="form-input font-mono"
              inputMode="decimal"
              placeholder="0.00"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          </div>
        </div>

        <label className="permit-permanent-row flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={permanent}
            onChange={(e) => {
              setPermanent(e.target.checked);
              if (e.target.checked) setExpirationDate("");
            }}
          />
          <span>Permanent credential (no expiration date)</span>
        </label>

        {!permanent && (
          <div className="form-group">
            <label className="form-label" htmlFor="permit-expiration">Expiration date</label>
            <input
              id="permit-expiration"
              type="date"
              className="form-input"
              required
              value={expirationDate}
              onChange={(e) => setExpirationDate(e.target.value)}
            />
          </div>
        )}

        <div className="form-group">
          <label className="form-label" htmlFor="permit-notes">Notes</label>
          <textarea
            id="permit-notes"
            className="form-textarea"
            rows={2}
            maxLength={1000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}
