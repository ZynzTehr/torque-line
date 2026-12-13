import { Suspense } from "react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { ReadingsPageClient } from "@/components/readings/ReadingsPageClient";
import { compareUnitNumber } from "@/domain/workboard";
import { listEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";
import { toBoardEquipment } from "@/server/fleetView";

export const metadata: Metadata = { title: "Meter readings" };
export const maxDuration = 300;

export default function ReadingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <>
      <header className="page-header">
        <h2>Meter readings</h2>
      </header>
      <div className="page-body">
        <Suspense fallback={<p className="text-secondary">Loading units…</p>}>
          <ReadingsContent searchParams={searchParams} />
        </Suspense>
      </div>
    </>
  );
}

async function ReadingsContent({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const rawUnit = Array.isArray(params.unit) ? params.unit[0] : params.unit;
  const { fleetId } = await requireFleet();
  const db = getDb();
  const allUnits = (await listEquipment(db, fleetId))
    .map(toBoardEquipment)
    .sort((a, b) => compareUnitNumber(a.unitNumber, b.unitNumber));
  const meteredUnits = allUnits.filter((u) => u.type !== "trailer");

  return (
    <ReadingsPageClient
      units={meteredUnits}
      initialUnitId={rawUnit}
      hasTrailersOnly={allUnits.length > 0 && meteredUnits.length === 0}
    />
  );
}
