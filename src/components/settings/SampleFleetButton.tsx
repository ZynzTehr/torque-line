"use client";

import { useRouter } from "next/navigation";
import { loadSampleFleetAction } from "@/app/(app)/actions";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";

export function SampleFleetButton({ disabled = false }: { disabled?: boolean }) {
  const router = useRouter();
  const { pending, error, setError, run } = useAction();
  const { toast } = useToast();

  async function load() {
    const r = await run(() => loadSampleFleetAction());
    if (!r) return;
    if (!r.ok) { setError(r.message); return; }
    toast(`Loaded ${r.counts.equipment}-unit sample fleet`);
    router.push("/dashboard");
  }

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-secondary" disabled={disabled || pending} onClick={load}>
        {pending ? "Loading sample fleet…" : "Load sample fleet"}
      </button>
      {error && <span role="alert" className="text-danger text-xs">{error}</span>}
    </div>
  );
}
