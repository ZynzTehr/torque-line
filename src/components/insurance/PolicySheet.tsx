"use client";

import { useMemo, useState, type FormEvent } from "react";
import { attachReceiptAction, createPolicyAction, removeAttachmentAction, renewPolicyAction, updatePolicyAction } from "@/app/(app)/actions";
import { readInsuranceDocumentAction } from "@/app/(app)/ai-actions";
import { PhotoButton, ReceiptPreview, useHeldPhoto } from "@/components/fleet/PhotoButton";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { getEligibleInsuranceTypes, INSURANCE_DEFINITIONS, isCoverageType, type CoverageTypeKey } from "@/domain/insurance";
import type { EquipmentType } from "@/domain/types";

export interface PolicyUnitOption {
  id: string;
  unitNumber: string;
  type: EquipmentType;
  label: string;
}

export interface EditablePolicy {
  id: string;
  equipmentId: string | null;
  coverageType: string;
  carrier: string;
  policyNumber: string;
  broker: string | null;
  coverageLimit: number | null;
  deductible: number | null;
  annualPremium: number | null;
  effectiveDate: string | null;
  expirationDate: string;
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

/** Add, edit, or renew (`renewing`) an insurance policy with scope-aware coverage types and certificate photo. */
export function PolicySheet({
  open,
  onClose,
  units,
  existing,
  renewing,
  defaultUnitId,
  defaultCoverageType,
  lockUnit = false,
  scanSlot,
}: {
  open: boolean;
  onClose: () => void;
  units: PolicyUnitOption[];
  existing?: EditablePolicy;
  renewing?: EditablePolicy;
  defaultUnitId?: string | null;
  defaultCoverageType?: CoverageTypeKey;
  lockUnit?: boolean;
  scanSlot?: (apply: (fields: {
    coverageType?: CoverageTypeKey;
    carrier?: string | null;
    policyNumber?: string | null;
    broker?: string | null;
    coverageLimit?: number | null;
    deductible?: number | null;
    annualPremium?: number | null;
    effectiveDate?: string | null;
    expirationDate?: string | null;
    notes?: string | null;
    equipmentId?: string | null;
    photo?: File;
    statusNote?: string;
  }) => void) => React.ReactNode;
}) {
  const source = existing ?? renewing;
  const [scope, setScope] = useState<string>(source?.equipmentId ?? defaultUnitId ?? "");

  const selectedUnit = useMemo(() => (scope ? units.find((u) => u.id === scope) ?? null : null), [units, scope]);
  const eligibleTypes = useMemo(() => getEligibleInsuranceTypes(selectedUnit?.type ?? null), [selectedUnit]);

  const initialCoverage = (): CoverageTypeKey => {
    const candidate = source?.coverageType ?? defaultCoverageType;
    if (candidate && isCoverageType(candidate) && eligibleTypes.some((t) => t.key === candidate)) return candidate;
    return eligibleTypes[0]?.key ?? "custom";
  };

  const [coverageType, setCoverageType] = useState<CoverageTypeKey>(initialCoverage);
  const [carrier, setCarrier] = useState(source?.carrier ?? "");
  const [policyNumber, setPolicyNumber] = useState(source?.policyNumber ?? "");
  const [broker, setBroker] = useState(source?.broker ?? "");
  const [coverageLimit, setCoverageLimit] = useState(
    source?.coverageLimit != null
      ? String(source.coverageLimit)
      : (INSURANCE_DEFINITIONS[initialCoverage()].defaultLimit != null ? String(INSURANCE_DEFINITIONS[initialCoverage()].defaultLimit) : ""),
  );
  const [deductible, setDeductible] = useState(source?.deductible != null ? String(source.deductible) : "");
  const [annualPremium, setAnnualPremium] = useState(source?.annualPremium != null ? String(source.annualPremium) : "");
  const [effectiveDate, setEffectiveDate] = useState(renewing ? today() : (existing?.effectiveDate ?? ""));
  const [expirationDate, setExpirationDate] = useState(
    renewing ? nextYear(renewing.expirationDate) : (existing?.expirationDate ?? ""),
  );
  const [notes, setNotes] = useState(renewing ? "" : (existing?.notes ?? ""));
  const [aiNote, setAiNote] = useState<{ text: string; confidence: "high" | "medium" | "low" } | null>(null);
  const { file: docFile, preview, hold: holdDoc } = useHeldPhoto();
  const [dropExisting, setDropExisting] = useState(false);
  const [savedWithoutDoc, setSavedWithoutDoc] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  const existingDoc = existing?.documentId && !dropExisting && !docFile ? existing.documentId : null;
  const activeDef = INSURANCE_DEFINITIONS[coverageType];

  const handleScopeChange = (nextScope: string) => {
    setScope(nextScope);
    const nextUnit = nextScope ? units.find((u) => u.id === nextScope) ?? null : null;
    const nextEligible = getEligibleInsuranceTypes(nextUnit?.type ?? null);
    if (!nextEligible.some((t) => t.key === coverageType)) {
      const nextKey = nextEligible[0]?.key ?? "custom";
      setCoverageType(nextKey);
      if (!source && INSURANCE_DEFINITIONS[nextKey].defaultLimit != null) {
        setCoverageLimit(String(INSURANCE_DEFINITIONS[nextKey].defaultLimit));
      }
    }
  };

  const handleCoverageChange = (nextKey: CoverageTypeKey) => {
    setCoverageType(nextKey);
    if (!source && coverageLimit === "" && INSURANCE_DEFINITIONS[nextKey].defaultLimit != null) {
      setCoverageLimit(String(INSURANCE_DEFINITIONS[nextKey].defaultLimit));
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
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const payload = {
      equipmentId: scope || null,
      coverageType,
      carrier: carrier.trim(),
      policyNumber: policyNumber.trim(),
      broker: broker.trim() || null,
      coverageLimit: num(coverageLimit),
      deductible: num(deductible),
      annualPremium: num(annualPremium),
      effectiveDate: effectiveDate || null,
      expirationDate,
      notes: notes.trim() || null,
    };

    const outcome = await run(async () => {
      const r = existing
        ? await updatePolicyAction(existing.id, payload)
        : renewing
          ? await renewPolicyAction(renewing.id, payload)
          : await createPolicyAction(payload);
      if (!r.ok) return { r, docError: null as string | null };

      let docError: string | null = null;
      if (docFile) {
        const form = new FormData();
        form.set("kind", "insurance_document");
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
      setError(`The policy was saved, but the certificate photo wasn't: ${outcome.docError}`);
      return;
    }
    toast(
      existing
        ? `${activeDef.label} policy updated`
        : renewing
          ? `${activeDef.label} policy renewed`
          : `${activeDef.label} policy added`,
    );
    close();
  }

  const title = existing
    ? `Edit ${activeDef.label}`
    : renewing
      ? `Renew ${activeDef.label}`
      : "Add insurance policy";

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
          <button type="submit" form="policy-form" className="btn btn-primary" disabled={pending}>
            {existing ? "Save changes" : renewing ? "Save renewal" : "Save policy"}
          </button>
        </>
      )}
    >
      <form id="policy-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <PhotoButton
            label={existing ? "Re-read certificate photo" : "Fill from certificate photo"}
            onError={setError}
            onPhoto={async (photo) => {
              clearError();
              holdDoc(photo);
              const form = new FormData();
              form.set("photo", photo);
              const r = await readInsuranceDocumentAction(form);
              if (!r.ok) { setError(`${r.message} The photo will still be saved with the policy.`); return; }
              let targetUnit = selectedUnit;
              if (!lockUnit && !renewing && r.matchedEquipmentId) {
                const matched = units.find((u) => u.id === r.matchedEquipmentId);
                if (matched) {
                  setScope(matched.id);
                  targetUnit = matched;
                }
              }
              const targetEligible = getEligibleInsuranceTypes(targetUnit?.type ?? null);
              if (targetEligible.some((t) => t.key === r.policy_type)) setCoverageType(r.policy_type);
              if (r.carrier) setCarrier(r.carrier);
              if (r.policy_number) setPolicyNumber(r.policy_number);
              if (r.broker) setBroker(r.broker);
              if (r.coverage_limit != null) setCoverageLimit(String(r.coverage_limit));
              if (r.deductible != null) setDeductible(String(r.deductible));
              if (r.premium != null) setAnnualPremium(String(r.premium));
              if (r.effective_date) setEffectiveDate(r.effective_date);
              if (r.expiration_date) setExpirationDate(r.expiration_date);
              if (r.notes) setNotes(r.notes);
              const matchNote = r.matchedEquipmentId && !lockUnit && !renewing ? " Matched unit from certificate." : "";
              setAiNote({
                confidence: r.confidence,
                text: `Filled from the certificate.${matchNote} Review every field before saving.`,
              });
            }}
          />
          {scanSlot?.((fields) => {
            if (fields.photo) holdDoc(fields.photo);
            if (fields.equipmentId !== undefined) {
              if (fields.equipmentId && units.some((u) => u.id === fields.equipmentId)) handleScopeChange(fields.equipmentId);
            }
            if (fields.coverageType) setCoverageType(fields.coverageType);
            if (fields.carrier) setCarrier(fields.carrier);
            if (fields.policyNumber) setPolicyNumber(fields.policyNumber);
            if (fields.broker) setBroker(fields.broker);
            if (fields.coverageLimit != null) setCoverageLimit(String(fields.coverageLimit));
            if (fields.deductible != null) setDeductible(String(fields.deductible));
            if (fields.annualPremium != null) setAnnualPremium(String(fields.annualPremium));
            if (fields.effectiveDate) setEffectiveDate(fields.effectiveDate);
            if (fields.expirationDate) setExpirationDate(fields.expirationDate);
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
          alt="Insurance certificate photo"
          caption={preview ? "Saved with the policy" : "Certificate on file"}
          onRemove={() => {
            if (docFile) { holdDoc(null); setAiNote(null); }
            else setDropExisting(true);
          }}
        />

        <div className="form-group">
          <label className="form-label" htmlFor="pol-scope">Applies to</label>
          <select
            id="pol-scope"
            className="form-select"
            value={scope}
            disabled={lockUnit || Boolean(renewing)}
            onChange={(e) => handleScopeChange(e.target.value)}
          >
            <option value="">Fleet-wide master policy</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>Unit {u.unitNumber}{u.label ? ` · ${u.label}` : ""}</option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="pol-type">Coverage type</label>
          <select
            id="pol-type"
            className="form-select"
            value={coverageType}
            onChange={(e) => handleCoverageChange(e.target.value as CoverageTypeKey)}
          >
            {eligibleTypes.map((def) => (
              <option key={def.key} value={def.key}>{def.label}{def.mandatory ? " (Required)" : ""}</option>
            ))}
          </select>
          <span className="form-hint">{activeDef.description}</span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="pol-carrier">Carrier / Underwriter</label>
            <input id="pol-carrier" className="form-input" required maxLength={100} placeholder="Great West Casualty" value={carrier} onChange={(e) => setCarrier(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="pol-number">Policy number</label>
            <input id="pol-number" className="form-input font-mono" required maxLength={100} placeholder="GWC-889102-AL" value={policyNumber} onChange={(e) => setPolicyNumber(e.target.value)} />
          </div>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="pol-broker">Broker / Agent (optional)</label>
          <input id="pol-broker" className="form-input" maxLength={100} placeholder="Reliance Partners" value={broker} onChange={(e) => setBroker(e.target.value)} />
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="pol-limit">Coverage limit ($)</label>
            <input id="pol-limit" className="form-input font-mono" inputMode="decimal" placeholder="1000000" value={coverageLimit} onChange={(e) => setCoverageLimit(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="pol-deductible">Deductible ($)</label>
            <input id="pol-deductible" className="form-input font-mono" inputMode="decimal" placeholder="1000" value={deductible} onChange={(e) => setDeductible(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="pol-premium">Annual premium ($)</label>
            <input id="pol-premium" className="form-input font-mono" inputMode="decimal" placeholder="12000" value={annualPremium} onChange={(e) => setAnnualPremium(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="pol-effective">Effective date</label>
            <input id="pol-effective" type="date" className="form-input" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="pol-expiration">Expiration date</label>
            <input id="pol-expiration" type="date" className="form-input" required value={expirationDate} onChange={(e) => setExpirationDate(e.target.value)} />
          </div>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="pol-notes">Notes</label>
          <textarea id="pol-notes" className="form-textarea" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </Sheet>
  );
}
