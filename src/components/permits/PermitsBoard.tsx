"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { deletePermitAction } from "@/app/(app)/actions";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate } from "@/domain/format";
import {
  filterPermits,
  getPermitStatus,
  isPermitType,
  PERMIT_DEFINITIONS,
  summarizeFleetPermits,
  supersededPermitIds,
  type PermitStatusKind,
  type PermitTypeKey,
} from "@/domain/permits";
import { PermitSheet, type EditablePermit, type PermitUnitOption } from "./PermitSheet";

type TabKey = "all" | "active" | "due_soon" | "expired" | "missing";

const BADGE_CLASS: Record<PermitStatusKind, string> = {
  active: "badge-green",
  due_soon: "badge-yellow",
  expired: "badge-red",
  renewed: "badge-neutral",
};

export function PermitsBoard({
  units,
  permits,
}: {
  units: PermitUnitOption[];
  permits: EditablePermit[];
}) {
  const [tab, setTab] = useState<TabKey>("all");
  const [search, setSearch] = useState("");
  const [unitFilter, setUnitFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [sheetState, setSheetState] = useState<
    | { mode: "add"; unitId?: string; permitType?: PermitTypeKey }
    | { mode: "edit"; permit: EditablePermit }
    | { mode: "renew"; permit: EditablePermit }
    | null
  >(null);
  const [deleting, setDeleting] = useState<EditablePermit | null>(null);
  const { pending: deletingPending, error: deleteError, setError: setDeleteError, run } = useAction();
  const { toast } = useToast();

  const unitById = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const superseded = useMemo(() => supersededPermitIds(permits), [permits]);
  const summary = useMemo(() => summarizeFleetPermits(units, permits), [units, permits]);

  const filtered = useMemo(() => {
    if (tab === "missing") return [];
    return filterPermits(
      permits,
      {
        status: tab === "all" ? "all" : tab,
        equipmentId: unitFilter || undefined,
        permitType: typeFilter || undefined,
        search: search || undefined,
      },
      units,
    );
  }, [permits, tab, unitFilter, typeFilter, search, units]);

  const filteredMissing = useMemo(() => {
    const q = search.trim().toLowerCase();
    return summary.missingUnits.filter(({ equipment, missingTypes }) => {
      if (unitFilter && equipment.id !== unitFilter) return false;
      if (typeFilter && !missingTypes.some((t) => t.key === typeFilter)) return false;
      if (q) {
        const matchesUnit = equipment.unitNumber.toLowerCase().includes(q) || equipment.label.toLowerCase().includes(q);
        const matchesType = missingTypes.some((t) => t.label.toLowerCase().includes(q));
        if (!matchesUnit && !matchesType) return false;
      }
      return true;
    });
  }, [summary.missingUnits, unitFilter, typeFilter, search]);

  const hasFilters = Boolean(search || unitFilter || typeFilter);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-secondary max-w-2xl text-sm">
          Manage IRP cab cards, IFTA decals, Form 2290 HVUT, trailer plates, and emissions compliance certificates per unit.
        </p>
        {units.length > 0 && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setSheetState({ mode: "add" })}>
            <Icon name="plus" /> Add Permit
          </button>
        )}
      </div>

      <dl className="fleet-summary" aria-label="Permit compliance summary">
        <div><dt>Active credentials</dt><dd>{summary.total}</dd></div>
        <div><dt>Current / permanent</dt><dd className="text-green">{summary.active}</dd></div>
        <div><dt>Due soon (≤30d)</dt><dd className={summary.dueSoon ? "text-yellow" : ""}>{summary.dueSoon}</dd></div>
        <div><dt>Expired</dt><dd className={summary.expired ? "text-red" : ""}>{summary.expired}</dd></div>
        <div><dt>Units missing required</dt><dd className={summary.missingCount ? "text-yellow" : ""}>{summary.missingCount}</dd></div>
      </dl>

      <div className="permit-controls">
        <div className="permit-status-tabs" role="tablist" aria-label="Permit status filter">
          {([
            ["all", `All (${summary.total})`],
            ["active", `Active (${summary.active})`],
            ["due_soon", `Due Soon (${summary.dueSoon})`],
            ["expired", `Expired (${summary.expired})`],
            ["missing", `Missing Required (${summary.missingCount})`],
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
            aria-label="Search permits"
            className="form-input flex-1"
            placeholder="Search permit #, jurisdiction, unit, or notes…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select aria-label="Filter by unit" className="form-select w-auto min-w-40" value={unitFilter} onChange={(e) => setUnitFilter(e.target.value)}>
            <option value="">All units</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>Unit {u.unitNumber}</option>
            ))}
          </select>
          <select aria-label="Filter by credential type" className="form-select w-auto min-w-48" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="">All credential types</option>
            {Object.values(PERMIT_DEFINITIONS).map((def) => (
              <option key={def.key} value={def.key}>{def.label}</option>
            ))}
          </select>
          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSearch(""); setUnitFilter(""); setTypeFilter(""); }}>
              Reset
            </button>
          )}
        </div>
      </div>

      {deleteError && <p role="alert" className="text-danger text-sm">{deleteError}</p>}

      {units.length === 0 ? (
        <div className="card text-center">
          <p className="text-secondary text-sm">Add a unit first, then track its IRP, IFTA, Form 2290, and trailer plates here.</p>
        </div>
      ) : tab === "missing" ? (
        filteredMissing.length === 0 ? (
          <div className="card text-center">
            <p className="text-secondary text-sm">Every matching unit has its required operating credentials on file.</p>
          </div>
        ) : (
          <div className="permits-grid">
            {filteredMissing.map(({ equipment, missingTypes }) => (
              <article key={equipment.id} className="permit-card">
                <div>
                  <div className="permit-card-header">
                    <div className="permit-unit-info">
                      <Link href={`/equipment/${equipment.id}`} className="permit-unit-link font-mono font-bold">
                        Unit {equipment.unitNumber}
                      </Link>
                      <span className="text-secondary text-xs">{equipment.label || equipment.type}</span>
                    </div>
                    <span className="badge badge-yellow">{missingTypes.length} missing</span>
                  </div>
                  <ul className="missing-types-list flex flex-col gap-2">
                    {missingTypes.map((def) => (
                      <li key={def.key} className="flex flex-wrap items-center justify-between gap-2 rounded border border-line p-2">
                        <span className="text-sm font-medium">{def.label}</span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setSheetState({ mode: "add", unitId: equipment.id, permitType: def.key })}
                        >
                          Add {def.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}
          </div>
        )
      ) : filtered.length === 0 ? (
        <div className="card text-center">
          <p className="text-secondary text-sm">
            {hasFilters || tab !== "all" ? "No permits match these filters." : "No permits recorded yet. Click Add Permit to log your first credential."}
          </p>
        </div>
      ) : (
        <div className="permits-grid">
          {filtered.map((permit) => {
            const unit = unitById.get(permit.equipmentId);
            const def = isPermitType(permit.permitType) ? PERMIT_DEFINITIONS[permit.permitType] : PERMIT_DEFINITIONS.custom;
            const st = getPermitStatus(permit, new Date(), superseded.has(permit.id));
            return (
              <article key={permit.id} className="permit-card">
                <div>
                  <div className="permit-card-header">
                    <div className="permit-unit-info">
                      {unit ? (
                        <Link href={`/equipment/${unit.id}`} className="permit-unit-link font-mono font-bold">
                          Unit {unit.unitNumber}
                        </Link>
                      ) : (
                        <span className="text-secondary font-mono text-sm">Removed unit</span>
                      )}
                      <span className="text-secondary text-xs">{def.category}</span>
                    </div>
                    <span className={`badge ${BADGE_CLASS[st.status]}`}>{st.label}</span>
                  </div>
                  <h3 className="permit-title">{def.label}</h3>
                  <dl className="permit-meta-grid">
                    <div><dt className="text-secondary text-xs">Number</dt><dd className="font-mono">{permit.permitNumber}</dd></div>
                    <div><dt className="text-secondary text-xs">Jurisdiction</dt><dd>{permit.jurisdiction || "—"}</dd></div>
                    <div><dt className="text-secondary text-xs">Expiration</dt><dd>{permit.permanent ? "Permanent" : permit.expirationDate ? formatDate(permit.expirationDate) : "—"}</dd></div>
                    <div><dt className="text-secondary text-xs">Fee</dt><dd className="font-mono">{permit.fee != null ? formatCurrency(permit.fee) : "—"}</dd></div>
                  </dl>
                  {permit.notes && <p className="text-secondary mb-3 text-xs whitespace-pre-line">{permit.notes}</p>}
                  {permit.documentId && (
                    <a href={`/api/attachments/${permit.documentId}`} target="_blank" rel="noopener" className="mb-3 inline-flex items-center gap-2 text-xs text-accent underline">
                      <Icon name="image" /> View document photo
                    </a>
                  )}
                </div>
                <div className="permit-card-footer">
                  {!permit.permanent && unit && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheetState({ mode: "renew", permit })}>
                      Renew
                    </button>
                  )}
                  {unit && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheetState({ mode: "edit", permit })}>
                      Edit
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm text-danger ml-auto" onClick={() => setDeleting(permit)}>
                    Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {sheetState && (
        <PermitSheet
          key={
            sheetState.mode === "add"
              ? `add-${sheetState.unitId ?? "any"}-${sheetState.permitType ?? "any"}`
              : `${sheetState.mode}-${sheetState.permit.id}`
          }
          open
          onClose={() => setSheetState(null)}
          units={units}
          existing={sheetState.mode === "edit" ? sheetState.permit : undefined}
          renewing={sheetState.mode === "renew" ? sheetState.permit : undefined}
          defaultUnitId={sheetState.mode === "add" ? sheetState.unitId : undefined}
          defaultPermitType={sheetState.mode === "add" ? sheetState.permitType : undefined}
        />
      )}

      <Sheet
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this permit?"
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
                const r = await run(() => deletePermitAction(target.id));
                setDeleting(null);
                if (!r) return;
                if (!r.ok) { setDeleteError(r.message); return; }
                toast(`Permit ${target.permitNumber} deleted`);
              }}
            >
              Delete
            </button>
          </>
        }
      >
        {deleting && (
          <p className="text-secondary text-sm">
            Permit <strong className="text-fg font-mono">{deleting.permitNumber}</strong> and its document photo will be deleted. This can&apos;t be undone.
          </p>
        )}
      </Sheet>
    </div>
  );
}
