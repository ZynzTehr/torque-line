"use client";

import { useState } from "react";
import Link from "next/link";
import { LogServiceSheet } from "@/components/fleet/LogServiceSheet";
import { Sheet } from "@/components/ui/Sheet";
import type { BoardEquipment, BoardSchedule } from "@/domain/workboard";

/** Dashboard header quick-actions: jump to Meter readings or pick a unit to log service immediately. */
export function DashboardQuickActions({
  units,
  schedules,
}: {
  units: BoardEquipment[];
  schedules: BoardSchedule[];
}) {
  const [pickingUnit, setPickingUnit] = useState(false);
  const [selectedUnitId, setSelectedUnitId] = useState(units[0]?.id ?? "");
  const [loggingUnit, setLoggingUnit] = useState<BoardEquipment | null>(null);

  if (units.length === 0) return null;

  function startLogService() {
    if (units.length === 1) {
      setLoggingUnit(units[0]);
      return;
    }
    setSelectedUnitId(units[0].id);
    setPickingUnit(true);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/readings" className="btn btn-secondary btn-sm">Update readings</Link>
        <button type="button" className="btn btn-primary btn-sm" onClick={startLogService}>
          Log service
        </button>
      </div>

      <Sheet
        open={pickingUnit}
        onClose={() => setPickingUnit(false)}
        title="Log service"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setPickingUnit(false)}>Cancel</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!selectedUnitId}
              onClick={() => {
                const chosen = units.find((u) => u.id === selectedUnitId) ?? null;
                setPickingUnit(false);
                setLoggingUnit(chosen);
              }}
            >
              Continue
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="form-group">
            <label className="form-label" htmlFor="dash-log-unit">Choose a unit</label>
            <select
              id="dash-log-unit"
              className="form-select"
              value={selectedUnitId}
              onChange={(e) => setSelectedUnitId(e.target.value)}
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  Unit {u.unitNumber}{u.make || u.model ? ` · ${[u.year, u.make, u.model].filter(Boolean).join(" ")}` : ""} ({u.type})
                </option>
              ))}
            </select>
          </div>
          <p className="text-secondary text-xs">
            Want to see every scheduled PM across the fleet?{" "}
            <Link href="/maintenance" className="text-accent" onClick={() => setPickingUnit(false)}>
              Open Maintenance schedule →
            </Link>
          </p>
        </div>
      </Sheet>

      {loggingUnit && (
        <LogServiceSheet
          unit={loggingUnit}
          schedules={schedules}
          open={true}
          onClose={() => setLoggingUnit(null)}
        />
      )}
    </>
  );
}
