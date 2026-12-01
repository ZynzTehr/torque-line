"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { clearAllDataAction } from "@/app/(app)/settings/actions";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";

/** Danger-zone control that empties all fleet records while keeping the user's account and daily AI usage. */
export function ClearFleetData() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  function close() {
    if (pending) return;
    setOpen(false);
    setPassword("");
    clearError();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    const r = await run(() => clearAllDataAction({ password }));
    if (!r) return;
    if (!r.ok) {
      setError(r.message);
      return;
    }
    toast("All fleet data cleared");
    close();
    router.push("/dashboard");
  }

  return (
    <>
      <button type="button" className="btn btn-danger" onClick={() => setOpen(true)}>
        Clear all data
      </button>

      <Sheet
        open={open}
        onClose={close}
        title="Clear all fleet data?"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
            <button
              type="submit"
              form="clear-fleet-data-form"
              className="btn btn-danger"
              disabled={pending || !password}
            >
              {pending ? "Clearing…" : "Clear all data"}
            </button>
          </>
        }
      >
        <form id="clear-fleet-data-form" onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-secondary text-sm">
            This permanently deletes every unit, maintenance schedule, service record, fuel stop, permit,
            insurance policy, diagnostic session, and uploaded photo in your fleet. Your account stays open
            so you can start fresh or import a backup.
          </p>
          <p className="text-secondary text-sm">
            Want a copy first? <a className="text-accent underline" href="/api/export">Download my data</a>
          </p>
          <PasswordInput
            id="clear-data-password"
            label="Confirm with your password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
          />
          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        </form>
      </Sheet>
    </>
  );
}
