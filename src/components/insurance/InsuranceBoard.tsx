"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { deletePolicyAction } from "@/app/(app)/actions";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate } from "@/domain/format";
import {
  filterInsurance,
  getInsuranceStatus,
  INSURANCE_DEFINITIONS,
  isCoverageType,
  summarizeFleetInsurance,
  supersededPolicyIds,
  type CoverageTypeKey,
  type InsuranceStatusKind,
} from "@/domain/insurance";
import { PolicySheet, type EditablePolicy, type PolicyUnitOption } from "./PolicySheet";

type TabKey = "all" | "active" | "due_soon" | "expired" | "compliance";

const BADGE_CLASS: Record<InsuranceStatusKind, string> = {
  active: "badge-green",
  due_soon: "badge-yellow",
  expired: "badge-red",
  renewed: "badge-neutral",
};

export function InsuranceBoard({
  units,
  policies,
}: {
  units: PolicyUnitOption[];
  policies: EditablePolicy[];
}) {
  const [tab, setTab] = useState<TabKey>("all");
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState("");
  const [coverageFilter, setCoverageFilter] = useState("");
  const [sheetState, setSheetState] = useState<
    | { mode: "add"; unitId?: string | null; coverageType?: CoverageTypeKey }
    | { mode: "edit"; policy: EditablePolicy }
    | { mode: "renew"; policy: EditablePolicy }
    | null
  >(null);
  const [viewingDoc, setViewingDoc] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState<EditablePolicy | null>(null);
  const { pending: deletingPending, error: deleteError, setError: setDeleteError, run } = useAction();
  const { toast } = useToast();

  const unitById = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const superseded = useMemo(() => supersededPolicyIds(policies), [policies]);
  const summary = useMemo(() => summarizeFleetInsurance(policies, units), [policies, units]);

  const filtered = useMemo(() => {
    if (tab === "compliance") return [];
    return filterInsurance(
      policies,
      {
        status: tab === "all" ? "all" : tab,
        equipmentId: scopeFilter || undefined,
        coverageType: coverageFilter || undefined,
        search: search || undefined,
      },
      units,
    );
  }, [policies, tab, scopeFilter, coverageFilter, search, units]);

  const hasFilters = Boolean(search || scopeFilter || coverageFilter);
  const compliant = summary.missingCount === 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-secondary max-w-2xl text-sm">
          Track commercial auto liability (MCS-90 / BMC-91X), motor truck cargo, physical damage, general liability, and certificates of insurance.
        </p>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setSheetState({ mode: "add" })}>
          <Icon name="plus" /> Add Policy
        </button>
      </div>

      <dl className="fleet-summary" aria-label="Insurance compliance summary">
        <div><dt>Current policies</dt><dd>{summary.total}</dd></div>
        <div><dt>Active</dt><dd className="text-green">{summary.active}</dd></div>
        <div><dt>Expiring soon (≤30d)</dt><dd className={summary.dueSoon ? "text-yellow" : ""}>{summary.dueSoon}</dd></div>
        <div><dt>Expired</dt><dd className={summary.expired ? "text-red" : ""}>{summary.expired}</dd></div>
        <div><dt>Total annual premium</dt><dd>{summary.totalPremium > 0 ? formatCurrency(summary.totalPremium) : "$0"}</dd></div>
        <div>
          <dt>Compliance status</dt>
          <dd className={compliant ? "text-green" : "text-red"}>
            {units.length === 0 ? "No units yet" : compliant ? "Compliant" : `${summary.missingCount} missing`}
          </dd>
        </div>
      </dl>

      <div className="permit-controls">
        <div className="permit-status-tabs" role="tablist" aria-label="Policy status filter">
          {([
            ["all", `All (${summary.total})`],
            ["active", `Active (${summary.active})`],
            ["due_soon", `Expiring Soon (${summary.dueSoon})`],
            ["expired", `Expired (${summary.expired})`],
            ["compliance", `Compliance Check (${summary.missingCount} missing)`],
          ] as [TabKey, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`btn btn-secondary btn-sm${tab === key ? " active" : ""}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="permit-filters-row">
          <input
            type="search"
            aria-label="Search policies"
            className="form-input flex-1"
            placeholder="Search policy #, carrier, broker, unit, or notes…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select aria-label="Filter by scope" className="form-select w-auto min-w-44" value={scopeFilter} onChange={(e) => setScopeFilter(e.target.value)}>
            <option value="">All scopes</option>
            <option value="fleet">Fleet-wide master</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>Unit {u.unitNumber}</option>
            ))}
          </select>
          <select aria-label="Filter by coverage type" className="form-select w-auto min-w-48" value={coverageFilter} onChange={(e) => setCoverageFilter(e.target.value)}>
            <option value="">All coverage types</option>
            {Object.values(INSURANCE_DEFINITIONS).map((def) => (
              <option key={def.key} value={def.key}>{def.label}</option>
            ))}
          </select>
          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSearch(""); setScopeFilter(""); setCoverageFilter(""); }}>
              Reset
            </button>
          )}
        </div>
      </div>

      {deleteError && <p role="alert" className="text-danger text-sm">{deleteError}</p>}

      {tab === "compliance" ? (
        <div className="flex flex-col gap-3">
          {units.length === 0 ? (
            <div className="card text-center">
              <p className="text-secondary text-sm">Add a unit to evaluate FMCSA Primary Auto Liability and Motor Truck Cargo requirements.</p>
            </div>
          ) : compliant ? (
            <div className="alert-item alert-item-green">
              <strong>Fleet meets mandatory FMCSA coverage requirements.</strong>
              <span className="text-sm">Active Primary Auto Liability (BIPD) and Motor Truck Cargo policies are both in force.</span>
            </div>
          ) : (
            <div className="permits-grid">
              {summary.missingCompliance.map((def) => (
                <article key={def.key} className="permit-card">
                  <div>
                    <div className="permit-card-header">
                      <span className="text-secondary text-xs font-semibold uppercase">{def.category}</span>
                      <span className="badge badge-red">Missing Required</span>
                    </div>
                    <h3 className="permit-title">{def.label}</h3>
                    <p className="text-secondary mb-4 text-sm">{def.description}</p>
                  </div>
                  <div className="permit-card-footer">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setSheetState({ mode: "add", unitId: null, coverageType: def.key })}
                    >
                      Add {def.label}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="card text-center">
          <p className="text-secondary text-sm">
            {hasFilters || tab !== "all" ? "No insurance policies match these filters." : "No insurance policies recorded yet. Click Add Policy to record your master coverage."}
          </p>
        </div>
      ) : (
        <div className="permits-grid">
          {filtered.map((policy) => {
            const unit = policy.equipmentId ? unitById.get(policy.equipmentId) : null;
            const def = isCoverageType(policy.coverageType) ? INSURANCE_DEFINITIONS[policy.coverageType] : INSURANCE_DEFINITIONS.custom;
            const st = getInsuranceStatus(policy, new Date(), superseded.has(policy.id));
            return (
              <article key={policy.id} className="permit-card">
                <div>
                  <div className="permit-card-header">
                    <div className="permit-unit-info">
                      {policy.equipmentId == null ? (
                        <span className="badge badge-blue">Fleet Master</span>
                      ) : unit ? (
                        <Link href={`/equipment/${unit.id}`} className="permit-unit-link font-mono font-bold">
                          Unit {unit.unitNumber}
                        </Link>
                      ) : (
                        <span className="text-secondary font-mono text-sm">Removed unit</span>
                      )}
                      <span className="text-secondary text-xs">{policy.carrier}</span>
                    </div>
                    <span className={`badge ${BADGE_CLASS[st.status]}`}>{st.label}</span>
                  </div>
                  <h3 className="permit-title">{def.label}</h3>
                  <dl className="permit-meta-grid">
                    <div><dt className="text-secondary text-xs">Policy #</dt><dd className="font-mono">{policy.policyNumber}</dd></div>
                    <div><dt className="text-secondary text-xs">Expires</dt><dd>{formatDate(policy.expirationDate)}</dd></div>
                    <div><dt className="text-secondary text-xs">Limit</dt><dd className="font-mono">{policy.coverageLimit != null ? formatCurrency(policy.coverageLimit) : "—"}</dd></div>
                    <div><dt className="text-secondary text-xs">Deductible</dt><dd className="font-mono">{policy.deductible != null ? formatCurrency(policy.deductible) : "—"}</dd></div>
                    <div><dt className="text-secondary text-xs">Annual premium</dt><dd className="font-mono">{policy.annualPremium != null ? formatCurrency(policy.annualPremium) : "—"}</dd></div>
                    <div><dt className="text-secondary text-xs">Broker</dt><dd>{policy.broker || "—"}</dd></div>
                  </dl>
                  {policy.notes && <p className="text-secondary mb-3 text-xs whitespace-pre-line">{policy.notes}</p>}
                  {policy.documentId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm mb-3 px-0 text-accent underline"
                      onClick={() => setViewingDoc({ id: policy.documentId!, title: `${def.label} · ${policy.policyNumber}` })}
                    >
                      <Icon name="image" /> View certificate
                    </button>
                  )}
                </div>
                <div className="permit-card-footer">
                  {(policy.equipmentId == null || unit) && (
                    <>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheetState({ mode: "renew", policy })}>
                        Renew
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheetState({ mode: "edit", policy })}>
                        Edit
                      </button>
                    </>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm text-danger ml-auto" onClick={() => setDeleting(policy)}>
                    Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {sheetState && (
        <PolicySheet
          key={
            sheetState.mode === "add"
              ? `add-${sheetState.unitId ?? "fleet"}-${sheetState.coverageType ?? "any"}`
              : `${sheetState.mode}-${sheetState.policy.id}`
          }
          open
          onClose={() => setSheetState(null)}
          units={units}
          existing={sheetState.mode === "edit" ? sheetState.policy : undefined}
          renewing={sheetState.mode === "renew" ? sheetState.policy : undefined}
          defaultUnitId={sheetState.mode === "add" ? sheetState.unitId : undefined}
          defaultCoverageType={sheetState.mode === "add" ? sheetState.coverageType : undefined}
        />
      )}

      <Sheet
        open={Boolean(viewingDoc)}
        onClose={() => setViewingDoc(null)}
        title={viewingDoc?.title ?? "Certificate of Insurance"}
        footer={viewingDoc && (
          <>
            <a href={`/api/attachments/${viewingDoc.id}`} target="_blank" rel="noopener" className="btn btn-secondary">Open in new tab</a>
            <button type="button" className="btn btn-primary" onClick={() => setViewingDoc(null)}>Close</button>
          </>
        )}
      >
        {viewingDoc && (
          // eslint-disable-next-line @next/next/no-img-element -- authenticated attachment viewer
          <img src={`/api/attachments/${viewingDoc.id}`} alt={viewingDoc.title} className="fuel-receipt-full rounded border border-line" />
        )}
      </Sheet>

      <Sheet
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this insurance policy?"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>Keep it</button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deletingPending}
              onClick={async () => {
                if (!deleting) return;
                const target = deleting;
                const r = await run(() => deletePolicyAction(target.id));
                setDeleting(null);
                if (!r) return;
                if (!r.ok) { setDeleteError(r.message); return; }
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
            Policy <strong className="text-fg font-mono">{deleting.policyNumber}</strong> ({deleting.carrier}) and its certificate photo will be deleted. This can&apos;t be undone.
          </p>
        )}
      </Sheet>
    </div>
  );
}
