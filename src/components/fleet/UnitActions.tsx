"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { applyDefaultScheduleAction, archiveEquipmentAction, deleteEquipmentPermanentlyAction } from "@/app/(app)/actions";
import { Sheet } from "@/components/ui/Sheet";
import { SwipeRow } from "@/components/ui/SwipeRow";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import type { BoardEquipment, BoardSchedule } from "@/domain/workboard";
import { AddEquipmentSheet, type EditableUnit } from "./AddEquipmentSheet";
import { LogServiceSheet } from "./LogServiceSheet";
import { ReadingSheet } from "./ReadingSheet";

type Sheet = "reading" | "service" | null;

/** Buttons that open the reading or service sheet for one unit. */
export function UnitActions({ unit, schedules, scheduleId, show = ["reading", "service"], size = "sm" }: {
  unit: BoardEquipment; schedules: BoardSchedule[]; scheduleId?: string;
  show?: ("reading" | "service")[]; size?: "sm" | "md";
}) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const cls = `btn btn-secondary${size === "sm" ? " btn-sm" : ""}`;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {show.includes("reading") && unit.type !== "trailer" && (
          <button type="button" className={cls} onClick={() => setSheet("reading")}>Update reading</button>
        )}
        {show.includes("service") && (
          <button type="button" className={cls} onClick={() => setSheet("service")}>Log service</button>
        )}
      </div>
      {sheet === "reading" && <ReadingSheet unit={unit} open onClose={() => setSheet(null)} />}
      {sheet === "service" && <LogServiceSheet unit={unit} schedules={schedules} scheduleId={scheduleId} open onClose={() => setSheet(null)} />}
    </>
  );
}

/** A unit row with swipe-to-reveal actions on phones and inline actions on wider screens. */
export function UnitRow({ unit, schedules, children }: { unit: BoardEquipment; schedules: BoardSchedule[]; children: React.ReactNode }) {
  const router = useRouter();
  const [sheet, setSheet] = useState<Sheet>(null);
  const actions = [
    ...(unit.type !== "trailer" ? [{ label: "Reading", onSelect: () => setSheet("reading") }] : []),
    { label: "Service", onSelect: () => setSheet("service") },
    { label: "Open", onSelect: () => router.push(`/equipment/${unit.id}`) },
  ];
  return (
    <>
      <SwipeRow label={`Unit ${unit.unitNumber}`} actions={actions}>{children}</SwipeRow>
      {sheet === "reading" && <ReadingSheet unit={unit} open onClose={() => setSheet(null)} />}
      {sheet === "service" && <LogServiceSheet unit={unit} schedules={schedules} open onClose={() => setSheet(null)} />}
    </>
  );
}

export function AddEquipmentButton({ label = "Add unit", primary = false }: { label?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`btn ${primary ? "btn-primary" : "btn-ghost btn-sm"}`} onClick={() => setOpen(true)}>+ {label}</button>
      {open && <AddEquipmentSheet open onClose={() => setOpen(false)} />}
    </>
  );
}

export function ApplyScheduleButton({ equipmentId }: { equipmentId: string }) {
  const { pending, error, setError, run } = useAction();
  const { toast } = useToast();
  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={async () => {
        const r = await run(() => applyDefaultScheduleAction(equipmentId));
        if (!r) return;
        if (!r.ok) { setError(r.message); return; }
        toast(r.added > 0 ? `Added ${r.added} PM schedule items` : "Starter schedule already in place");
      }}>Set up schedule</button>
      {error && <span role="alert" className="text-danger text-xs">{error}</span>}
    </div>
  );
}

/** Edit a unit's details, archive it while keeping history, or permanently delete it and all related records. */
export function UnitManage({ unit }: { unit: EditableUnit }) {
  const router = useRouter();
  const [sheet, setSheet] = useState<"edit" | "remove" | null>(null);
  const [mode, setMode] = useState<"archive" | "permanent">("archive");
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  function closeRemove() {
    if (pending) return;
    setSheet(null);
    setMode("archive");
    clearError();
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet("edit")}>Edit unit</button>
        <button type="button" className="btn btn-ghost btn-sm text-danger" onClick={() => { setMode("archive"); clearError(); setSheet("remove"); }}>Remove unit</button>
      </div>
      {error && sheet !== "remove" && <p role="alert" className="text-danger text-xs">{error}</p>}
      {sheet === "edit" && <AddEquipmentSheet existing={unit} open onClose={() => setSheet(null)} />}
      {sheet === "remove" && <Sheet open onClose={closeRemove} title={`Remove unit ${unit.unitNumber}?`}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={closeRemove}>Keep it</button>
          <button type="button" className="btn btn-danger" disabled={pending} onClick={async () => {
            const r = await run(() => mode === "permanent"
              ? deleteEquipmentPermanentlyAction(unit.id)
              : archiveEquipmentAction(unit.id));
            if (!r) return;
            if (!r.ok) { setError(r.message); return; }
            toast(mode === "permanent" ? `Unit ${unit.unitNumber} permanently deleted` : `Unit ${unit.unitNumber} removed`);
            closeRemove();
            router.push("/equipment");
          }}>
            {pending
              ? (mode === "permanent" ? "Deleting…" : "Removing…")
              : (mode === "permanent" ? "Delete permanently" : "Remove unit")}
          </button>
        </>}>
        <div className="flex flex-col gap-3">
          <label className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${mode === "archive" ? "border-accent bg-surface-muted" : "border-line"}`}>
            <input
              type="radio"
              name="remove-unit-mode"
              className="mt-1"
              checked={mode === "archive"}
              onChange={() => setMode("archive")}
            />
            <span className="flex flex-col gap-0.5 text-sm">
              <strong>Remove but keep history</strong>
              <span className="text-secondary text-xs">
                Unit {unit.unitNumber} leaves the equipment list, workboard, and fuel form, and its unit number becomes free to reuse.
                Service and fuel history stay in the Records and Fuel pages.
              </span>
            </span>
          </label>

          <label className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${mode === "permanent" ? "border-danger bg-surface-muted" : "border-line"}`}>
            <input
              type="radio"
              name="remove-unit-mode"
              className="mt-1"
              checked={mode === "permanent"}
              onChange={() => setMode("permanent")}
            />
            <span className="flex flex-col gap-0.5 text-sm">
              <strong className="text-danger">Delete permanently with all records</strong>
              <span className="text-secondary text-xs">
                Permanently erases Unit {unit.unitNumber}, its schedules, readings, service records, fuel lines, permits,
                unit-specific insurance policies, diagnostic sessions, and attached photos. Cannot be undone.
              </span>
            </span>
          </label>

          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        </div>
      </Sheet>}
    </>
  );
}
