"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { clearSampleDataAction } from "@/app/(app)/actions";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";

/** Persistent banner shown while the built-in 15-unit sample fleet is loaded. */
export function SampleDataBanner() {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  async function clear() {
    const r = await run(() => clearSampleDataAction());
    if (!r) return;
    if (!r.ok) { setError(r.message); return; }
    toast("Sample data cleared");
    setConfirmOpen(false);
    router.push("/dashboard");
  }

  return (
    <>
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-muted px-4 py-2 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge badge-yellow">Sample data</span>
          <span className="text-secondary text-xs sm:text-sm">
            You&apos;re exploring the 15-unit sample fleet. Clear it whenever you&apos;re ready to enter your own units.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => { clearError(); setConfirmOpen(true); }}
        >
          Clear sample data
        </button>
      </div>

      <Sheet
        open={confirmOpen}
        onClose={() => { if (!pending) setConfirmOpen(false); }}
        title="Clear sample data?"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmOpen(false)} disabled={pending}>
              Keep exploring
            </button>
            <button type="button" className="btn btn-danger" onClick={clear} disabled={pending}>
              {pending ? "Clearing…" : "Clear sample data"}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-secondary text-sm">
            This clears every unit, schedule, service record, fuel stop, permit, and insurance policy currently in this fleet
            so you can start fresh or import a FleetPulse backup.
          </p>
          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        </div>
      </Sheet>
    </>
  );
}
