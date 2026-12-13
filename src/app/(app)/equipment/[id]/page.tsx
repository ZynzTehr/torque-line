import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { formatDate, formatMileage, getStalenessClass, getStalenessLabel } from "@/domain/format";
import { equipmentReading, serviceStatus } from "@/domain/maintenance";
import { ApplyScheduleButton, UnitActions, UnitManage } from "@/components/fleet/UnitActions";
import { ServiceRecordItem } from "@/components/fleet/ServiceRecordItem";
import { ServiceRecordLine } from "@/components/fleet/ServiceRecordLine";
import { UnitThumb } from "@/components/fleet/UnitThumb";
import { latestAttachmentIds } from "@/server/attachmentsStore";
import { ScheduleItemRow } from "@/components/fleet/ScheduleItemActions";
import { SuggestIntervals } from "@/components/fleet/SuggestIntervals";
import { UnitCosts } from "@/components/fleet/UnitCosts";
import { UnitInsuranceSection } from "@/components/insurance/UnitInsuranceSection";
import { UnitPermitsSection } from "@/components/permits/UnitPermitsSection";
import { unitCostSummary } from "@/server/fuelStore";
import { getEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";
import { toBoardEquipment, toBoardSchedule } from "@/server/fleetView";
import { listPoliciesForUnit } from "@/server/insuranceStore";
import { listUnitPermits } from "@/server/permitsStore";
import { listSchedules } from "@/server/scheduleStore";
import { listServiceRecords } from "@/server/serviceStore";

export const metadata: Metadata = { title: "Unit" };
export const maxDuration = 300;

export default function UnitPage({ params }: PageProps<"/equipment/[id]">) {
  return (
    <>
      <header className="page-header">
        <Link href="/equipment" className="text-secondary text-sm hover:text-fg">← All equipment</Link>
      </header>
      <div className="page-body">
        <Suspense fallback={<p className="text-secondary">Loading unit…</p>}>
          <UnitDetail params={params} />
        </Suspense>
      </div>
    </>
  );
}

const STATUS_BADGE: Record<string, string> = {
  overdue: "badge-red", "due-soon": "badge-yellow", ok: "badge-green", unknown: "badge-neutral", disabled: "badge-neutral",
};

async function UnitDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { fleetId } = await requireFleet();
  const db = getDb();
  const row = await getEquipment(db, fleetId, id);
  if (!row) notFound();
  const [scheduleRows, records, permitRows, policyRows] = await Promise.all([
    listSchedules(db, fleetId, id),
    listServiceRecords(db, fleetId, id),
    listUnitPermits(db, fleetId, id),
    listPoliciesForUnit(db, fleetId, id),
  ]);
  const [costs, receipts, permitDocs, policyDocs, unitPhotos] = await Promise.all([
    unitCostSummary(db, fleetId, id, { unit: row, records }),
    latestAttachmentIds(db, fleetId, "service_receipt", records.map((r) => r.id)),
    latestAttachmentIds(db, fleetId, "permit_document", permitRows.map((p) => p.id)),
    latestAttachmentIds(db, fleetId, "insurance_document", policyRows.map((p) => p.id)),
    latestAttachmentIds(db, fleetId, "unit_photo", [id]),
  ]);
  const unitPhotoId = unitPhotos.get(id) ?? null;
  const unit = toBoardEquipment(row);
  const schedules = scheduleRows.map(toBoardSchedule);
  const unitPermits = permitRows.map((p) => ({
    id: p.id, equipmentId: p.equipmentId, permitType: p.permitType, permitNumber: p.permitNumber,
    jurisdiction: p.jurisdiction, issueDate: p.issueDate, expirationDate: p.expirationDate,
    permanent: p.permanent, fee: p.fee, notes: p.notes, renewedFromId: p.renewedFromId,
    documentId: permitDocs.get(p.id) ?? null,
  }));
  const unitPolicies = policyRows.map((p) => ({
    id: p.id, equipmentId: p.equipmentId, coverageType: p.coverageType, carrier: p.carrier,
    policyNumber: p.policyNumber, broker: p.broker, coverageLimit: p.coverageLimit,
    deductible: p.deductible, annualPremium: p.annualPremium, effectiveDate: p.effectiveDate,
    expirationDate: p.expirationDate, notes: p.notes, renewedFromId: p.renewedFromId,
    documentId: policyDocs.get(p.id) ?? null,
  }));

  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-4">
          <UnitThumb photoId={unitPhotoId} unitNumber={unit.unitNumber} type={unit.type} size="lg" />
          <div>
            <span className="section-eyebrow">{unit.type === "reefer" ? "Refrigeration unit" : unit.type === "trailer" ? "Trailer" : "Tractor"}</span>
            <h1 className="font-mono">Unit {unit.unitNumber}</h1>
            <p className="text-secondary text-sm">{[row.year, row.make, row.model, row.engineSize].filter(Boolean).join(" · ") || "No details yet"}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <strong>{equipmentReading(unit)}</strong>
              {unit.type !== "trailer" && (
                <span className={`staleness ${getStalenessClass(unit.readingUpdatedAt)}`}>
                  <span className="staleness-dot" />
                  {getStalenessLabel(unit.readingUpdatedAt)}
                </span>
              )}
            </p>
            {row.vin && <p className="text-secondary font-mono text-xs">VIN {row.vin}</p>}
            {row.notes && <p className="text-secondary mt-1 max-w-prose whitespace-pre-line text-sm">{row.notes}</p>}
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <UnitActions unit={unit} schedules={schedules} size="md" />
          <UnitManage unit={{ id: row.id, unitNumber: row.unitNumber, type: row.type, year: row.year, make: row.make, model: row.model, engineSize: row.engineSize, vin: row.vin, notes: row.notes, photoId: unitPhotoId }} />
        </div>
      </header>

      {costs && <UnitCosts type={unit.type} costs={costs} />}

      <section className="workboard-section" aria-labelledby="pm-title">
        <div className="section-heading">
          <div><span className="section-eyebrow">Preventive maintenance</span><h3 id="pm-title">Schedule ({schedules.length})</h3></div>
          <SuggestIntervals equipmentId={unit.id} existingCount={schedules.length} />
        </div>
        {schedules.length === 0 ? (
          <div className="card flex flex-wrap items-center justify-between gap-3">
            <p className="text-secondary text-sm">No schedule yet. Start from the standard schedule for this unit type.</p>
            <ApplyScheduleButton equipmentId={unit.id} />
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {schedules.map((s) => {
              const st = serviceStatus({ ...s, timeInterval: s.timeIntervalDays }, unit);
              const lastParts = [
                s.lastServiceDate ? formatDate(s.lastServiceDate) : null,
                s.lastServiceMileage != null && unit.type === "tractor" ? `${formatMileage(s.lastServiceMileage)} mi` : null,
              ].filter(Boolean);
              return (
                <li key={s.id} className={`card !p-2 md:!p-3${s.enabled ? "" : " opacity-60"}`}>
                  <ScheduleItemRow unit={unit} schedules={schedules} item={s}>
                    <div className="flex min-w-0 items-center gap-3 px-1">
                      <span className="text-secondary w-12 shrink-0 text-xs font-semibold">{s.category}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{s.name}</span>
                        <span className="text-secondary block truncate text-xs">
                          Every {[s.mileageInterval && `${formatMileage(s.mileageInterval)} mi`, s.timeIntervalDays && `${s.timeIntervalDays} days`].filter(Boolean).join(" or ")}
                          {lastParts.length ? ` · last ${lastParts.join(" at ")}` : " · no service logged"}
                        </span>
                      </span>
                      <span className={`badge ${STATUS_BADGE[st.status]} shrink-0`}>{st.status === "disabled" ? "Paused" : st.reason}</span>
                    </div>
                  </ScheduleItemRow>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <UnitPermitsSection
        unit={{ id: row.id, unitNumber: row.unitNumber, type: row.type, label: [row.year, row.make, row.model].filter(Boolean).join(" ") }}
        permits={unitPermits}
      />

      <UnitInsuranceSection
        unit={{ id: row.id, unitNumber: row.unitNumber, type: row.type, label: [row.year, row.make, row.model].filter(Boolean).join(" ") }}
        policies={unitPolicies}
      />

      <section className="workboard-section" aria-labelledby="history-title">
        <div className="section-heading"><div><span className="section-eyebrow">History</span><h3 id="history-title">Service records ({records.length})</h3></div></div>
        {records.length === 0 ? <p className="text-secondary text-sm">No services logged yet.</p> : (
          <ul className="attention-list">
            {records.map((r) => (
              <li key={r.id} className="border-b border-line px-2 py-2 last:border-b-0">
                <ServiceRecordItem unit={unit} schedules={schedules} record={{ ...r, receiptId: receipts.get(r.id) ?? null }}>
                  <ServiceRecordLine record={r} />
                </ServiceRecordItem>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
