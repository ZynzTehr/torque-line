import { Suspense } from "react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { MaintenanceBoard } from "@/components/maintenance/MaintenanceBoard";
import { buildWorkboard, compareUnitNumber } from "@/domain/workboard";
import { listEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";
import { toBoardEquipment, toBoardSchedule } from "@/server/fleetView";
import { listFleetSchedules } from "@/server/scheduleStore";

export const metadata: Metadata = { title: "Maintenance" };
export const maxDuration = 300;

export default function MaintenancePage() {
  return (
    <>
      <header className="page-header">
        <h2>Maintenance schedule</h2>
      </header>
      <div className="page-body">
        <Suspense fallback={<p className="text-secondary">Loading maintenance schedule…</p>}>
          <MaintenanceContent />
        </Suspense>
      </div>
    </>
  );
}

async function MaintenanceContent() {
  const { fleetId } = await requireFleet();
  const db = getDb();
  const [equipmentRows, scheduleRows] = await Promise.all([
    listEquipment(db, fleetId),
    listFleetSchedules(db, fleetId),
  ]);
  const units = equipmentRows
    .map(toBoardEquipment)
    .sort((a, b) => compareUnitNumber(a.unitNumber, b.unitNumber));
  const schedules = scheduleRows.map(toBoardSchedule);
  const board = buildWorkboard(units, schedules);

  return (
    <MaintenanceBoard
      units={units}
      schedules={schedules}
      allItems={board.allItems}
      noSchedule={board.noSchedule}
      counts={board.counts}
    />
  );
}
