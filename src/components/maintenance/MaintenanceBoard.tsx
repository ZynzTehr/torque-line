"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { LogServiceSheet } from "@/components/fleet/LogServiceSheet";
import { AddEquipmentButton, ApplyScheduleButton } from "@/components/fleet/UnitActions";
import { formatDate, formatMileage } from "@/domain/format";
import type { StatusResult } from "@/domain/types";
import type { AttentionItem, BoardEquipment, BoardSchedule } from "@/domain/workboard";

type StatusTab = "all" | StatusResult["status"];

const STATUS_META: Record<StatusResult["status"], { label: string; badge: string }> = {
  overdue: { label: "Overdue", badge: "badge-red" },
  "due-soon": { label: "Due soon", badge: "badge-yellow" },
  unknown: { label: "Needs history", badge: "badge-neutral" },
  ok: { label: "On track", badge: "badge-green" },
  disabled: { label: "Paused", badge: "badge-neutral" },
};

function intervalText(s: BoardSchedule, type: BoardEquipment["type"]): string {
  const parts: string[] = [];
  if (s.mileageInterval && type === "tractor") parts.push(`Every ${formatMileage(s.mileageInterval)} mi`);
  if (s.timeIntervalDays) parts.push(`Every ${s.timeIntervalDays} days`);
  return parts.join(" or ") || "Custom";
}

function lastServiceText(s: BoardSchedule, type: BoardEquipment["type"]): string {
  const parts: string[] = [];
  if (s.lastServiceDate) parts.push(formatDate(s.lastServiceDate));
  if (s.lastServiceMileage != null && type === "tractor") parts.push(`${formatMileage(s.lastServiceMileage)} mi`);
  return parts.join(" · ") || "No history yet";
}

export function MaintenanceBoard({
  units,
  schedules,
  allItems,
  noSchedule,
  counts,
}: {
  units: BoardEquipment[];
  schedules: BoardSchedule[];
  allItems: AttentionItem[];
  noSchedule: BoardEquipment[];
  counts: { overdue: number; dueSoon: number; unknown: number; ok: number; disabled: number };
}) {
  const [tab, setTab] = useState<StatusTab>("all");
  const [unitFilter, setUnitFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [search, setSearch] = useState("");
  const [logging, setLogging] = useState<{ unit: BoardEquipment; scheduleId: string } | null>(null);

  const categories = useMemo(
    () => Array.from(new Set(allItems.map((i) => i.schedule.category))).sort(),
    [allItems],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allItems.filter((item) => {
      if (tab !== "all" && item.status !== tab) return false;
      if (unitFilter && item.equipment.id !== unitFilter) return false;
      if (categoryFilter && item.schedule.category !== categoryFilter) return false;
      if (q) {
        const haystack = [
          item.equipment.unitNumber,
          item.equipment.make,
          item.equipment.model,
          item.schedule.name,
          item.schedule.category,
          item.reason,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allItems, tab, unitFilter, categoryFilter, search]);

  const hasFilters = tab !== "all" || unitFilter !== "" || categoryFilter !== "" || search.trim() !== "";

  if (units.length === 0) {
    return (
      <section className="workboard-welcome">
        <span className="section-eyebrow">Preventive maintenance</span>
        <h3>No equipment yet.</h3>
        <p>Add a tractor, trailer, or reefer first. Torqueline applies a starter PM schedule automatically.</p>
        <AddEquipmentButton label="Add equipment" primary />
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <dl className="fleet-summary" aria-label="Maintenance summary">
        <div><dt>Total items</dt><dd>{allItems.length}</dd></div>
        <div><dt>Overdue</dt><dd className={counts.overdue ? "text-red" : ""}>{counts.overdue}</dd></div>
        <div><dt>Due soon</dt><dd className={counts.dueSoon ? "text-yellow" : ""}>{counts.dueSoon}</dd></div>
        <div><dt>Needs history</dt><dd>{counts.unknown}</dd></div>
        <div><dt>On track</dt><dd className={counts.ok ? "text-green" : ""}>{counts.ok}</dd></div>
        <div><dt>Paused</dt><dd>{counts.disabled}</dd></div>
      </dl>

      {noSchedule.length > 0 && (
        <section className="card flex flex-col gap-2" aria-label="Units without schedules">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-sm">Units with no active schedule</strong>
              <p className="text-secondary text-xs">Add a starter schedule to track PM intervals.</p>
            </div>
          </div>
          <ul className="flex flex-col gap-2">
            {noSchedule.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-sm">
                <Link href={`/equipment/${u.id}`} className="unit-link">
                  Unit {u.unitNumber}{u.make || u.model ? ` · ${[u.year, u.make, u.model].filter(Boolean).join(" ")}` : ""}
                </Link>
                <ApplyScheduleButton equipmentId={u.id} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="permit-tabs" role="tablist" aria-label="Filter maintenance by status">
        {(
          [
            ["all", "All", allItems.length],
            ["overdue", "Overdue", counts.overdue],
            ["due-soon", "Due soon", counts.dueSoon],
            ["unknown", "Needs history", counts.unknown],
            ["ok", "On track", counts.ok],
            ["disabled", "Paused", counts.disabled],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`permit-tab${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label} <span className="permit-tab-count">{count}</span>
          </button>
        ))}
      </div>

      <div className="card grid grid-cols-1 gap-3 md:grid-cols-[1fr_180px_160px_auto] md:items-end">
        <div className="form-group">
          <label className="form-label" htmlFor="maint-search">Search</label>
          <input
            id="maint-search"
            className="form-input"
            placeholder="Unit, service name, or reason…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="maint-unit">Unit</label>
          <select id="maint-unit" className="form-select" value={unitFilter} onChange={(e) => setUnitFilter(e.target.value)}>
            <option value="">All units</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                Unit {u.unitNumber}{u.make || u.model ? ` · ${[u.make, u.model].filter(Boolean).join(" ")}` : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="maint-cat">Category</label>
          <select id="maint-cat" className="form-select" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        {hasFilters && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => { setTab("all"); setUnitFilter(""); setCategoryFilter(""); setSearch(""); }}
          >
            Reset
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="text-secondary text-sm">
          {allItems.length === 0
            ? "No maintenance schedule items yet. Set up a starter schedule on a unit above."
            : "No schedule items match these filters."}
        </p>
      ) : (
        <div className="fleet-register-wrap" tabIndex={0} role="region" aria-label="Fleet maintenance schedule" data-no-swipe>
          <table className="fleet-register">
            <thead>
              <tr>
                <th>Unit</th>
                <th>Service</th>
                <th>Interval</th>
                <th>Last service</th>
                <th>Status</th>
                <th><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ equipment: eq, schedule, status, reason }) => {
                const meta = STATUS_META[status];
                return (
                  <tr key={schedule.id}>
                    <td>
                      <Link className="unit-link unit-identity" href={`/equipment/${eq.id}`}>
                        <strong>Unit {eq.unitNumber}</strong>
                      </Link>
                      <span className="register-sub">
                        {[eq.year, eq.make, eq.model].filter(Boolean).join(" ") || eq.type}
                      </span>
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-2">
                        <strong>{schedule.name}</strong>
                        <span className="badge badge-neutral text-[11px]">{schedule.category}</span>
                      </div>
                    </td>
                    <td className="text-sm">{intervalText(schedule, eq.type)}</td>
                    <td className="text-secondary text-sm">{lastServiceText(schedule, eq.type)}</td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <span className={`badge ${meta.badge}`}>{meta.label}</span>
                        {reason && reason !== meta.label && (
                          <span className={status === "overdue" ? "text-red text-xs" : "text-secondary text-xs"}>{reason}</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setLogging({ unit: eq, scheduleId: schedule.id })}
                      >
                        Log
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {logging && (
        <LogServiceSheet
          unit={logging.unit}
          schedules={schedules}
          scheduleId={logging.scheduleId}
          open={true}
          onClose={() => setLogging(null)}
        />
      )}
    </div>
  );
}
