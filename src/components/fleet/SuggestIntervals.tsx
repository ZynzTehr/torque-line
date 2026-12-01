"use client";

import { useState } from "react";
import { acceptIntervalsAction, lookupIntervalsAction } from "@/app/(app)/ai-actions";
import { ApplyScheduleButton } from "./UnitActions";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatMileage } from "@/domain/format";

type Confidence = "high" | "medium" | "low";

type Item = {
  name: string;
  category: "PM-A" | "PM-B" | "PM-C" | "Annual";
  mileageInterval: number | null;
  timeInterval: number | null;
  description: string;
  source: string;
  confidence: Confidence;
  source_detail: string;
  warnings: string[];
};

const CONFIDENCE_BADGE: Record<Confidence, string> = {
  high: "badge-green",
  medium: "badge-yellow",
  low: "badge-red",
};

/** AI-suggested PM intervals. Nothing is saved until the owner selects items and confirms. */
export function SuggestIntervals({ equipmentId, existingCount = 0 }: { equipmentId: string; existingCount?: number }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [vehicleIdentified, setVehicleIdentified] = useState<boolean | null>(null);
  const [overallConfidence, setOverallConfidence] = useState<Confidence | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [mode, setMode] = useState<"add" | "replace">("add");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const { pending, error: message, setError: setMessage, clearError, run } = useAction();
  const { toast } = useToast();

  function close() {
    if (pending) return;
    setOpen(false);
    setConfirmReplace(false);
    clearError();
  }

  const load = async () => {
    setOpen(true);
    setLoaded(false);
    setItems([]);
    setWarnings([]);
    setNotes("");
    setVehicleIdentified(null);
    setOverallConfidence(null);
    setMode("add");
    setConfirmReplace(false);
    clearError();

    const r = await run(() => lookupIntervalsAction(equipmentId));
    setLoaded(true);
    if (!r) return;
    if (!r.ok) { setMessage(r.message); return; }
    setItems(r.items as Item[]);
    setWarnings(r.globalWarnings);
    setNotes(r.notes ?? "");
    setVehicleIdentified(r.vehicleIdentified);
    setOverallConfidence(r.overallConfidence ?? null);
    setPicked(new Set(r.items.map((it, i) => (it.warnings.length ? -1 : i)).filter((i) => i >= 0)));
  };

  const save = async () => {
    if (mode === "replace" && existingCount > 0 && !confirmReplace) {
      setConfirmReplace(true);
      return;
    }
    const chosen = items.filter((_, i) => picked.has(i)).map((it) => ({
      name: it.name,
      category: it.category,
      mileageInterval: it.mileageInterval,
      timeInterval: it.timeInterval,
      description: it.description,
      sourceDetail: `${it.source}: ${it.source_detail}`.slice(0, 500),
    }));
    const r = await run(() => acceptIntervalsAction(equipmentId, chosen, mode));
    if (!r) return;
    if (!r.ok) { setMessage(r.message); return; }

    const parts: string[] = [];
    if (r.added) parts.push(`${r.added} added`);
    if (r.updated) parts.push(`${r.updated} updated`);
    if (r.removed) parts.push(`${r.removed} removed`);
    if (r.skipped) parts.push(`${r.skipped} skipped`);
    toast(parts.length ? `Schedule updated: ${parts.join(", ")}` : "Schedule unchanged");
    setOpen(false);
    setItems([]);
    setConfirmReplace(false);
  };

  const allSelected = items.length > 0 && picked.size === items.length;

  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" onClick={load}>Suggest intervals with AI</button>
      <Sheet
        open={open}
        onClose={close}
        title="Suggested PM intervals"
        footer={
          items.length > 0 ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={close} disabled={pending}>Cancel</button>
              <button
                type="button"
                className={mode === "replace" && confirmReplace ? "btn btn-danger" : "btn btn-primary"}
                disabled={pending || picked.size === 0}
                onClick={save}
              >
                {pending
                  ? "Saving…"
                  : mode === "replace"
                    ? (confirmReplace ? `Confirm replace (${picked.size} items)` : `Replace schedule (${picked.size})`)
                    : `Add ${picked.size} to schedule`}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={close}>Close</button>
          )
        }
      >
        <div className="flex flex-col gap-3">
          {pending && !loaded && (
            <p className="text-secondary text-sm" role="status">Looking up manufacturer intervals for this unit…</p>
          )}

          {message && (
            <div role="alert" className="alert-item alert-item-red flex-col items-start gap-2 text-sm">
              <span>{message}</span>
              {existingCount === 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs">Or start from the standard template:</span>
                  <ApplyScheduleButton equipmentId={equipmentId} />
                </div>
              )}
            </div>
          )}

          {loaded && !message && items.length === 0 && (
            <div className="alert-item alert-item-yellow flex-col items-start gap-2 text-sm">
              <strong>No maintenance intervals were returned for this unit.</strong>
              <span>Make sure year, make, model, or engine details are filled in, or apply the standard template below.</span>
              {existingCount === 0 && <ApplyScheduleButton equipmentId={equipmentId} />}
            </div>
          )}

          {items.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {vehicleIdentified != null && (
                    <span className={`badge ${vehicleIdentified ? "badge-green" : "badge-yellow"}`}>
                      {vehicleIdentified ? "Vehicle identified" : "Industry estimate"}
                    </span>
                  )}
                  {overallConfidence && (
                    <span className={`badge ${CONFIDENCE_BADGE[overallConfidence]}`}>
                      {overallConfidence} confidence
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setPicked(allSelected ? new Set() : new Set(items.map((_, i) => i)))}
                >
                  {allSelected ? "Select none" : "Select all"}
                </button>
              </div>

              {warnings.map((w) => <p key={w} className="alert-item alert-item-yellow text-sm">{w}</p>)}

              {notes && (
                <div className="rounded border border-line bg-surface-muted px-3 py-2 text-xs">
                  <strong className="block">AI notes</strong>
                  <p className="text-secondary mt-0.5 whitespace-pre-line">{notes}</p>
                </div>
              )}

              {existingCount > 0 && (
                <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-muted p-3 text-sm">
                  <span className="text-xs font-semibold">How should selected items be applied?</span>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="interval-apply-mode"
                        checked={mode === "add"}
                        onChange={() => { setMode("add"); setConfirmReplace(false); }}
                      />
                      <span>Add alongside ({existingCount} existing)</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="interval-apply-mode"
                        checked={mode === "replace"}
                        onChange={() => { setMode("replace"); setConfirmReplace(false); }}
                      />
                      <span>Replace current schedule</span>
                    </label>
                  </div>
                  {mode === "replace" && confirmReplace && (
                    <p role="alert" className="alert-item alert-item-yellow text-xs">
                      This will update name-matched items in place (keeping past service links) and remove any of your {existingCount} existing schedule item{existingCount === 1 ? "" : "s"} not selected below. Click &ldquo;Confirm replace&rdquo; to apply.
                    </p>
                  )}
                </div>
              )}

              <ul className="flex flex-col gap-2">
                {items.map((it, i) => (
                  <li key={`${it.name}-${i}`}>
                    <label className={`card flex cursor-pointer items-start gap-3 !p-3${it.warnings.length > 0 ? " border-yellow-500/40 bg-yellow-500/5" : ""}`}>
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={picked.has(i)}
                        onChange={(e) => {
                          setConfirmReplace(false);
                          setPicked((s) => {
                            const n = new Set(s);
                            if (e.target.checked) n.add(i); else n.delete(i);
                            return n;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="badge badge-neutral text-[11px]">{it.category}</span>
                          <strong>{it.name}</strong>
                          <span className={`badge ${CONFIDENCE_BADGE[it.confidence] ?? "badge-neutral"} text-[11px]`}>
                            {it.confidence}
                          </span>
                        </span>
                        <span className="text-secondary mt-0.5 block text-xs">
                          Every {[it.mileageInterval && `${formatMileage(it.mileageInterval)} mi`, it.timeInterval && `${it.timeInterval} days`].filter(Boolean).join(" or ")}
                        </span>
                        {it.description && <span className="text-secondary mt-1 block text-xs">{it.description}</span>}
                        {it.source_detail && (
                          <span className="text-secondary mt-0.5 block text-[11px]">
                            Source ({it.source.replace("_", " ")}): {it.source_detail}
                          </span>
                        )}
                        {it.warnings.map((w) => <span key={w} className="text-warn mt-0.5 block text-xs">{w}</span>)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}

          <p className="text-secondary text-xs">
            Confirm intervals against your equipment documentation and operating conditions. Items with warnings start unchecked.
          </p>
        </div>
      </Sheet>
    </>
  );
}
