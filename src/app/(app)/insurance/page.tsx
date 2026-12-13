import { Suspense } from "react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { InsuranceBoard } from "@/components/insurance/InsuranceBoard";
import { latestAttachmentIds } from "@/server/attachmentsStore";
import { listEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";
import { listPolicies } from "@/server/insuranceStore";

export const metadata: Metadata = { title: "Insurance" };
export const maxDuration = 300;

export default function InsurancePage() {
  return (
    <>
      <header className="page-header">
        <h2>Insurance</h2>
      </header>
      <div className="page-body">
        <Suspense fallback={<p className="text-secondary">Loading insurance policies…</p>}>
          <InsuranceContent />
        </Suspense>
      </div>
    </>
  );
}

async function InsuranceContent() {
  const { fleetId } = await requireFleet();
  const db = getDb();
  const [equipmentRows, policyRows] = await Promise.all([
    listEquipment(db, fleetId),
    listPolicies(db, fleetId),
  ]);
  const docs = await latestAttachmentIds(db, fleetId, "insurance_document", policyRows.map((p) => p.id));

  const units = equipmentRows.map((u) => ({
    id: u.id,
    unitNumber: u.unitNumber,
    type: u.type,
    label: [u.year, u.make, u.model].filter(Boolean).join(" "),
  }));

  const policies = policyRows.map((p) => ({
    id: p.id,
    equipmentId: p.equipmentId,
    coverageType: p.coverageType,
    carrier: p.carrier,
    policyNumber: p.policyNumber,
    broker: p.broker,
    coverageLimit: p.coverageLimit,
    deductible: p.deductible,
    annualPremium: p.annualPremium,
    effectiveDate: p.effectiveDate,
    expirationDate: p.expirationDate,
    notes: p.notes,
    renewedFromId: p.renewedFromId,
    documentId: docs.get(p.id) ?? null,
  }));

  return <InsuranceBoard units={units} policies={policies} />;
}
