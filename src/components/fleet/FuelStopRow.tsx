"use client";

import { useState } from "react";
import { deleteFuelStopAction } from "@/app/(app)/actions";
import { Sheet } from "@/components/ui/Sheet";
import { SwipeRow } from "@/components/ui/SwipeRow";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { formatCurrency, formatDate } from "@/domain/format";
import { AddFuelStopSheet, type EditableFuelStop, type FuelUnitOption } from "./AddFuelStopSheet";

/**
 * One fuel stop with Edit and Delete (swipe on phones, inline on wider screens) and its receipt.
 * Clicking the receipt thumbnail opens an in-app photo viewer Sheet while keeping the link href intact.
 */
export function FuelStopRow({ stop, total, editable, tractors, reefers, children }: {
  stop: EditableFuelStop; total: number; editable: boolean; tractors: FuelUnitOption[]; reefers: FuelUnitOption[]; children: React.ReactNode;
}) {
  const [sheet, setSheet] = useState<"edit" | "delete" | "viewer" | null>(null);
  const { pending, error, setError, run } = useAction();
  const { toast } = useToast();
  const label = `Fuel stop ${formatDate(stop.date)}`;
  return (
    <>
      <SwipeRow label={label} actions={[
        ...(editable ? [{ label: "Edit", onSelect: () => setSheet("edit") }] : []),
        { label: "Delete", tone: "danger" as const, onSelect: () => setSheet("delete") },
      ]}>
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1">{children}</div>
          {stop.receiptId && (
            <a
              href={`/api/attachments/${stop.receiptId}`}
              target="_blank"
              rel="noopener"
              className="shrink-0"
              aria-label={`Receipt for ${label}`}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                  e.preventDefault();
                  setSheet("viewer");
                }
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- authenticated attachment, not an optimizable asset */}
              <img src={`/api/attachments/${stop.receiptId}`} alt="" className="h-10 w-10 rounded border border-line object-cover" loading="lazy" />
            </a>
          )}
        </div>
      </SwipeRow>
      {error && <p role="alert" className="text-danger px-2 text-xs">{error}</p>}
      {/* Keyed by content so reopening after a save starts from the saved values. */}
      {editable && <AddFuelStopSheet key={JSON.stringify(stop)} existing={stop} tractors={tractors} reefers={reefers} open={sheet === "edit"} onClose={() => setSheet(null)} />}
      {stop.receiptId && (
        <Sheet
          open={sheet === "viewer"}
          onClose={() => setSheet(null)}
          title={`Receipt · ${label}`}
          footer={
            <>
              <a href={`/api/attachments/${stop.receiptId}`} target="_blank" rel="noopener" className="btn btn-secondary">
                Open in new tab
              </a>
              <button type="button" className="btn btn-primary" onClick={() => setSheet(null)}>Close</button>
            </>
          }
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated attachment */}
          <img
            src={`/api/attachments/${stop.receiptId}`}
            alt={`Receipt for ${label}`}
            className="mx-auto max-h-[70vh] w-auto max-w-full rounded border border-line object-contain"
          />
        </Sheet>
      )}
      <Sheet open={sheet === "delete"} onClose={() => setSheet(null)} title="Delete this fuel stop?"
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Keep it</button>
          <button type="button" className="btn btn-danger" disabled={pending} onClick={async () => {
            const r = await run(() => deleteFuelStopAction(stop.id));
            setSheet(null);
            if (!r) return;
            if (!r.ok) { setError(r.message); return; }
            toast("Fuel stop deleted");
          }}>Delete</button>
        </>}>
        <p className="text-secondary text-sm">
          The {formatDate(stop.date)} stop{stop.station ? ` at ${stop.station}` : ""} ({formatCurrency(total)}) and its receipt photo will be removed from fuel spend.
          Meter readings already recorded stay in history. This can&apos;t be undone.
        </p>
      </Sheet>
    </>
  );
}
