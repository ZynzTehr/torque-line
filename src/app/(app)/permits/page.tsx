import { Suspense } from "react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { PermitsBoard } from "@/components/permits/PermitsBoard";
import { latestAttachmentIds } from "@/server/attachmentsStore";
import { listEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";
import { listPermits } from "@/server/permitsStore";

export const metadata: Metadata = { title: "Permits" };
export const maxDuration = 300;

export default function PermitsPage() {
  return (
    <>
      <header className="page-header">
        <h2>Permits &amp; Credentials</h2>
      </header>
      <div className="page-body">
        <Suspense fallback={<p className="text-secondary">Loading permits…</p>}>
          <PermitsContent />
        </Suspense>
      </div>
    </>
  );
}

async function PermitsContent() {
  const { fleetId } = await requireFleet();
  const db = getDb();
  const [equipmentRows, permitRows] = await Promise.all([
    listEquipment(db, fleetId),
    listPermits(db, fleetId),
  ]);
  const docs = await latestAttachmentIds(db, fleetId, "permit_document", permitRows.map((p) => p.id));

  const units = equipmentRows.map((u) => ({
    id: u.id,
    unitNumber: u.unitNumber,
    type: u.type,
    label: [u.year, u.make, u.model].filter(Boolean).join(" "),
  }));

  const permits = permitRows.map((p) => ({
    id: p.id,
    equipmentId: p.equipmentId,
    permitType: p.permitType,
    permitNumber: p.permitNumber,
    jurisdiction: p.jurisdiction,
    issueDate: p.issueDate,
    expirationDate: p.expirationDate,
    permanent: p.permanent,
    fee: p.fee,
    notes: p.notes,
    renewedFromId: p.renewedFromId,
    documentId: docs.get(p.id) ?? null,
  }));

  return <PermitsBoard units={units} permits={permits} />;
}
