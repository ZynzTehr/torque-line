"use client";

import { useMemo, useState } from "react";
import { deletePolicyAction } from "@/app/(app)/actions";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate } from "@/domain/format";
import {
  getInsuranceStatus,
  INSURANCE_DEFINITIONS,
  isCoverageType,
  supersededPolicyIds,
  type InsuranceStatusKind,
} from "@/domain/insurance";
import { PolicySheet, type EditablePolicy, type PolicyUnitOption } from "./PolicySheet";

const BADGE_CLASS: Record<InsuranceStatusKind, string> = {
  active: "badge-green",
  due_soon: "badge-yellow",
  expired: "badge-red",
  renewed: "badge-neutral",
};

export function UnitInsuranceSection({
  unit,
  policies,
}: {
  unit: PolicyUnitOption;
  policies: EditablePolicy[];
}) {
  const [sheet, setSheet] = useState<
    | { mode: "add" }
    | { mode: "edit"; policy: EditablePolicy }
    | { mode: "renew"; policy: EditablePolicy }
    | null
  >(null);
  const [deleting, setDeleting] = useState<EditablePolicy | null>(null);
  const { pending, error, setError, run } = useAction();
  const { toast } = useToast();

  const superseded = useMemo(() => supersededPolicyIds(policies), [policies]);
  const current = useMemo(() => policies.filter((p) => !superseded.has(p.id)), [policies, superseded]);
  const unitPolicies = useMemo(() => current.filter((p) => p.equipmentId === unit.id), [current, unit.id]);
  const masterPolicies = useMemo(() => current.filter((p) => p.equipmentId == null), [current]);

  return (
    <section className="workboard-section" aria-labelledby="unit-insurance-title">
      <div className="section-heading">
        <div>
          <span className="section-eyebrow">Coverage</span>
          <h3 id="unit-insurance-title">Unit Insurance &amp; Master Coverage ({unitPolicies.length + masterPolicies.length})</h3>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheet({ mode: "add" })}>
          + Add Policy
        </button>
      </div>

      {error && <p role="alert" className="text-danger mb-2 text-sm">{error}</p>}

      <div className="flex flex-col gap-5">
        <div>
          <h4 className="text-secondary mb-2 text-xs font-semibold uppercase tracking-wide">
            Unit-Specific Policies (Physical Damage, Riders)
          </h4>
          {unitPolicies.length === 0 ? (
            <p className="text-secondary text-sm">No unit-specific policies recorded for Unit {unit.unitNumber}.</p>
          ) : (
            <div className="fleet-register-wrap" tabIndex={0} role="region" aria-label="Unit-specific insurance policies" data-no-swipe>
              <table className="fleet-register">
                <thead>
                  <tr>
                    <th>Coverage Type</th>
                    <th>Carrier</th>
                    <th>Policy #</th>
                    <th>Limit</th>
                    <th>Deductible</th>
                    <th>Expiration</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {unitPolicies.map((p) => {
                    const def = isCoverageType(p.coverageType) ? INSURANCE_DEFINITIONS[p.coverageType] : INSURANCE_DEFINITIONS.custom;
                    const st = getInsuranceStatus(p);
                    return (
                      <tr key={p.id}>
                        <td>
                          <strong>{def.label}</strong>
                          {p.documentId && (
                            <a href={`/api/attachments/${p.documentId}`} target="_blank" rel="noopener" className="text-accent ml-2 inline-flex items-center gap-1 text-xs underline">
                              <Icon name="image" /> COI
                            </a>
                          )}
                        </td>
                        <td>{p.carrier}</td>
                        <td className="font-mono">{p.policyNumber}</td>
                        <td className="font-mono">{p.coverageLimit != null ? formatCurrency(p.coverageLimit) : "—"}</td>
                        <td className="font-mono">{p.deductible != null ? formatCurrency(p.deductible) : "—"}</td>
                        <td>{formatDate(p.expirationDate)}</td>
                        <td><span className={`badge ${BADGE_CLASS[st.status]}`}>{st.label}</span></td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheet({ mode: "renew", policy: p })}>Renew</button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet({ mode: "edit", policy: p })}>Edit</button>
                            <button type="button" className="btn btn-ghost btn-sm text-danger" onClick={() => setDeleting(p)}>Delete</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div>
          <h4 className="text-secondary mb-2 text-xs font-semibold uppercase tracking-wide">
            Fleet Master Policies Covering This Unit
          </h4>
          {masterPolicies.length === 0 ? (
            <p className="text-secondary text-sm">No fleet-wide master policies on file yet. Manage fleet coverage on the Insurance page.</p>
          ) : (
            <div className="fleet-register-wrap" tabIndex={0} role="region" aria-label="Fleet master insurance policies" data-no-swipe>
              <table className="fleet-register">
                <thead>
                  <tr>
                    <th>Coverage Type</th>
                    <th>Carrier</th>
                    <th>Policy #</th>
                    <th>Fleet Limit</th>
                    <th>Expiration</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {masterPolicies.map((p) => {
                    const def = isCoverageType(p.coverageType) ? INSURANCE_DEFINITIONS[p.coverageType] : INSURANCE_DEFINITIONS.custom;
                    const st = getInsuranceStatus(p);
                    return (
                      <tr key={p.id}>
                        <td><strong>{def.label}</strong></td>
                        <td>{p.carrier}</td>
                        <td className="font-mono">{p.policyNumber}</td>
                        <td className="font-mono">{p.coverageLimit != null ? formatCurrency(p.coverageLimit) : "—"}</td>
                        <td>{formatDate(p.expirationDate)}</td>
                        <td><span className={`badge ${BADGE_CLASS[st.status]}`}>{st.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {sheet && (
        <PolicySheet
          key={sheet.mode === "add" ? `unit-pol-add-${unit.id}` : `unit-pol-${sheet.mode}-${sheet.policy.id}`}
          open
          onClose={() => setSheet(null)}
          units={[unit]}
          defaultUnitId={unit.id}
          lockUnit
          existing={sheet.mode === "edit" ? sheet.policy : undefined}
          renewing={sheet.mode === "renew" ? sheet.policy : undefined}
        />
      )}

      <Sheet
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this policy?"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>Keep it</button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={pending}
              onClick={async () => {
                if (!deleting) return;
                const target = deleting;
                const r = await run(() => deletePolicyAction(target.id));
                setDeleting(null);
                if (!r) return;
                if (!r.ok) { setError(r.message); return; }
                toast(`Policy ${target.policyNumber} deleted`);
              }}
            >
              Delete
            </button>
          </>
        }
      >
        {deleting && (
          <p className="text-secondary text-sm">
            Policy <strong className="text-fg font-mono">{deleting.policyNumber}</strong> and its certificate photo will be deleted. This can&apos;t be undone.
          </p>
        )}
      </Sheet>
    </section>
  );
}
