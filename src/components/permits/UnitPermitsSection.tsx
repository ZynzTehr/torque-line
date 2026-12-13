"use client";

import { useMemo, useState } from "react";
import { deletePermitAction } from "@/app/(app)/actions";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate } from "@/domain/format";
import {
  getEquipmentMissingPermits,
  getPermitStatus,
  isPermitType,
  PERMIT_DEFINITIONS,
  supersededPermitIds,
  type PermitStatusKind,
  type PermitTypeKey,
} from "@/domain/permits";
import { PermitSheet, type EditablePermit, type PermitUnitOption } from "./PermitSheet";

const BADGE_CLASS: Record<PermitStatusKind, string> = {
  active: "badge-green",
  due_soon: "badge-yellow",
  expired: "badge-red",
  renewed: "badge-neutral",
};

export function UnitPermitsSection({
  unit,
  permits,
}: {
  unit: PermitUnitOption;
  permits: EditablePermit[];
}) {
  const [sheet, setSheet] = useState<
    | { mode: "add"; permitType?: PermitTypeKey }
    | { mode: "edit"; permit: EditablePermit }
    | { mode: "renew"; permit: EditablePermit }
    | null
  >(null);
  const [deleting, setDeleting] = useState<EditablePermit | null>(null);
  const { pending, error, setError, run } = useAction();
  const { toast } = useToast();

  const superseded = useMemo(() => supersededPermitIds(permits), [permits]);
  const activePermits = useMemo(() => permits.filter((p) => !superseded.has(p.id)), [permits, superseded]);
  const missing = useMemo(() => getEquipmentMissingPermits(unit, permits), [unit, permits]);

  return (
    <section className="workboard-section" aria-labelledby="unit-permits-title">
      <div className="section-heading">
        <div>
          <span className="section-eyebrow">Compliance</span>
          <h3 id="unit-permits-title">Permits &amp; Operating Credentials ({activePermits.length})</h3>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheet({ mode: "add" })}>
          + Add Credential
        </button>
      </div>

      {missing.length > 0 && (
        <div role="alert" className="alert-item alert-item-yellow mb-4 flex-col items-start gap-2">
          <strong>Missing Mandatory Credentials: {missing.map((d) => d.label).join(", ")}</strong>
          <div className="flex flex-wrap gap-2">
            {missing.map((def) => (
              <button
                key={def.key}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSheet({ mode: "add", permitType: def.key })}
              >
                Add {def.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-danger mb-2 text-sm">{error}</p>}

      {activePermits.length === 0 ? (
        <p className="text-secondary text-sm">No operating credentials recorded for Unit {unit.unitNumber} yet.</p>
      ) : (
        <div className="fleet-register-wrap" tabIndex={0} role="region" aria-label="Unit permits table" data-no-swipe>
          <table className="fleet-register">
            <thead>
              <tr>
                <th>Credential Type</th>
                <th>Permit / Decal #</th>
                <th>Jurisdiction</th>
                <th>Expiration</th>
                <th>Fee</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {activePermits.map((p) => {
                const def = isPermitType(p.permitType) ? PERMIT_DEFINITIONS[p.permitType] : PERMIT_DEFINITIONS.custom;
                const st = getPermitStatus(p, new Date(), false);
                return (
                  <tr key={p.id}>
                    <td>
                      <strong>{def.label}</strong>
                      {p.documentId && (
                        <a href={`/api/attachments/${p.documentId}`} target="_blank" rel="noopener" className="text-accent ml-2 inline-flex items-center gap-1 text-xs underline">
                          <Icon name="image" /> Doc
                        </a>
                      )}
                    </td>
                    <td className="font-mono">{p.permitNumber}</td>
                    <td>{p.jurisdiction || "—"}</td>
                    <td>{p.permanent ? "Permanent" : p.expirationDate ? formatDate(p.expirationDate) : "—"}</td>
                    <td className="font-mono">{p.fee != null ? formatCurrency(p.fee) : "—"}</td>
                    <td><span className={`badge ${BADGE_CLASS[st.status]}`}>{st.label}</span></td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {!p.permanent && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSheet({ mode: "renew", permit: p })}>Renew</button>
                        )}
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet({ mode: "edit", permit: p })}>Edit</button>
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

      {sheet && (
        <PermitSheet
          key={sheet.mode === "add" ? `unit-add-${sheet.permitType ?? "any"}` : `unit-${sheet.mode}-${sheet.permit.id}`}
          open
          onClose={() => setSheet(null)}
          units={[unit]}
          defaultUnitId={unit.id}
          defaultPermitType={sheet.mode === "add" ? sheet.permitType : undefined}
          existing={sheet.mode === "edit" ? sheet.permit : undefined}
          renewing={sheet.mode === "renew" ? sheet.permit : undefined}
        />
      )}

      <Sheet
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this credential?"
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
                const r = await run(() => deletePermitAction(target.id));
                setDeleting(null);
                if (!r) return;
                if (!r.ok) { setError(r.message); return; }
                toast(`Credential ${target.permitNumber} deleted`);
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
    </section>
  );
}
