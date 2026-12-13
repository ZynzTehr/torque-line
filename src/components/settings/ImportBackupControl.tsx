"use client";

import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { attachReceiptAction, importLegacyBackupAction } from "@/app/(app)/actions";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";
import { decryptBackup, isEncryptedBackup, type EncryptedBackupEnvelope } from "@/domain/legacyCrypto";
import {
  planLegacyImport,
  stripPhotosAndSettingsForUpload,
  type LegacyImportPlan,
  type PlannedPhoto,
} from "@/domain/legacyImport";
import type { ImportIdMap } from "@/server/importStore";

function dataUrlToFile(dataUrl: string, name: string): File | null {
  const match = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: mime });
}

function parentIdForPhoto(photo: PlannedPhoto, idMap: ImportIdMap): string | null {
  switch (photo.kind) {
    case "unit_photo": return idMap.equipment[photo.refIndex] ?? null;
    case "service_receipt": return idMap.serviceRecords[photo.refIndex] ?? null;
    case "fuel_receipt": return idMap.fuelStops[photo.refIndex] ?? null;
    case "permit_document": return idMap.permits[photo.refIndex] ?? null;
    case "insurance_document": return idMap.insurancePolicies[photo.refIndex] ?? null;
  }
}

export function ImportBackupControl({
  fleetEmpty,
  label = "Import FleetPulse backup",
}: {
  fleetEmpty: boolean;
  label?: string;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [fileName, setFileName] = useState("");
  const [encrypted, setEncrypted] = useState<EncryptedBackupEnvelope | null>(null);
  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [rawPayload, setRawPayload] = useState<unknown>(null);
  const [plan, setPlan] = useState<LegacyImportPlan | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const { pending, error, setError, clearError, run } = useAction();
  const { toast } = useToast();

  function reset() {
    if (pending || unlocking) return;
    setOpen(false);
    setFileName("");
    setEncrypted(null);
    setPassword("");
    setRawPayload(null);
    setPlan(null);
    setUploadStatus(null);
    clearError();
    if (inputRef.current) inputRef.current.value = "";
  }

  function loadPlainPayload(payload: unknown) {
    const planned = planLegacyImport(payload);
    if (!planned.ok) {
      setPlan(null);
      setRawPayload(null);
      setError(planned.message);
      return;
    }
    setRawPayload(payload);
    setPlan(planned);
    setEncrypted(null);
    clearError();
  }

  async function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    clearError();
    setFileName(file.name);
    setOpen(true);
    setEncrypted(null);
    setPlan(null);
    setRawPayload(null);
    setPassword("");
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (isEncryptedBackup(parsed)) {
        setEncrypted(parsed);
        return;
      }
      loadPlainPayload(parsed);
    } catch {
      setError("Could not read that file. Choose a valid FleetPulse .json backup.");
    }
  }

  async function unlock(e: FormEvent) {
    e.preventDefault();
    if (!encrypted || !password) return;
    clearError();
    setUnlocking(true);
    try {
      const plain = await decryptBackup(encrypted, password);
      loadPlainPayload(plain);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect password or corrupted backup file.");
    } finally {
      setUnlocking(false);
    }
  }

  async function commitImport() {
    if (!plan || !rawPayload) return;
    const stripped = stripPhotosAndSettingsForUpload(rawPayload);
    const result = await run(async () => {
      setUploadStatus("Importing records…");
      const commit = await importLegacyBackupAction(stripped);
      if (!commit.ok) return { commit, photoFailed: 0 };
      let photoFailed = 0;
      for (let i = 0; i < plan.photos.length; i++) {
        const p = plan.photos[i];
        const parentId = parentIdForPhoto(p, commit.idMap);
        if (!parentId) continue;
        setUploadStatus(`Uploading photo ${i + 1} of ${plan.photos.length}…`);
        const file = dataUrlToFile(p.dataUrl, `import-${p.kind}-${i + 1}.jpg`);
        if (!file) { photoFailed += 1; continue; }
        const fd = new FormData();
        fd.set("kind", p.kind);
        fd.set("parentId", parentId);
        fd.set("photo", file);
        const up = await attachReceiptAction(fd);
        if (!up.ok) photoFailed += 1;
      }
      return { commit, photoFailed };
    });

    setUploadStatus(null);
    if (!result) return;
    if (!result.commit.ok) {
      setError(result.commit.message);
      return;
    }
    const { counts } = result.commit;
    toast(
      result.photoFailed > 0
        ? `Imported ${counts.equipment} units (${result.photoFailed} photo${result.photoFailed === 1 ? "" : "s"} skipped)`
        : `Imported ${counts.equipment} units from FleetPulse backup`,
    );
    reset();
    router.push("/dashboard");
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label={label}
        disabled={!fleetEmpty}
        onChange={onPickFile}
      />
      <button
        type="button"
        className="btn btn-secondary"
        disabled={!fleetEmpty}
        onClick={() => inputRef.current?.click()}
      >
        {label}
      </button>

      <Sheet
        open={open}
        onClose={reset}
        title={encrypted ? "Unlock encrypted backup" : "Import FleetPulse backup"}
        footer={
          encrypted ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={reset}>Cancel</button>
              <button type="submit" form="unlock-backup-form" className="btn btn-primary" disabled={unlocking || !password}>
                {unlocking ? "Decrypting…" : "Unlock"}
              </button>
            </>
          ) : plan ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={reset} disabled={pending}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={commitImport} disabled={pending}>
                {uploadStatus ?? "Import backup"}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={reset}>Close</button>
          )
        }
      >
        <div className="flex flex-col gap-4">
          {fileName && <p className="text-secondary text-xs">File: <strong className="text-fg">{fileName}</strong></p>}

          {encrypted && (
            <form id="unlock-backup-form" onSubmit={unlock} className="flex flex-col gap-3">
              <p className="text-secondary text-sm">
                This backup is password-protected (AES-256-GCM). It is decrypted locally in your browser — your password never leaves this device.
              </p>
              <PasswordInput
                id="backup-unlock-password"
                label="Backup password"
                autoComplete="current-password"
                value={password}
                onChange={setPassword}
              />
            </form>
          )}

          {plan && (
            <>
              <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-surface-muted p-3 text-sm sm:grid-cols-3">
                <div><dt className="text-secondary text-xs">Equipment</dt><dd className="font-mono font-bold">{plan.counts.equipment}</dd></div>
                <div><dt className="text-secondary text-xs">Schedules</dt><dd className="font-mono font-bold">{plan.counts.schedules}</dd></div>
                <div><dt className="text-secondary text-xs">Service records</dt><dd className="font-mono font-bold">{plan.counts.serviceRecords}</dd></div>
                <div><dt className="text-secondary text-xs">Fuel stops</dt><dd className="font-mono font-bold">{plan.counts.fuelStops}</dd></div>
                <div><dt className="text-secondary text-xs">Permits</dt><dd className="font-mono font-bold">{plan.counts.permits}</dd></div>
                <div><dt className="text-secondary text-xs">Insurance</dt><dd className="font-mono font-bold">{plan.counts.insurancePolicies}</dd></div>
                {plan.counts.photos > 0 && (
                  <div><dt className="text-secondary text-xs">Photos</dt><dd className="font-mono font-bold">{plan.counts.photos}</dd></div>
                )}
              </dl>

              {plan.categoryMappings.length > 0 && (
                <div className="rounded border border-line bg-surface-muted px-3 py-2 text-xs">
                  <strong className="block">Schedule categories mapped to Torqueline:</strong>
                  <ul className="text-secondary mt-1 list-disc pl-4">
                    {plan.categoryMappings.map((m) => (
                      <li key={`${m.from}-${m.to}`}>
                        {m.from} → {m.to} ({m.count})
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {plan.droppedSettings && (
                <p className="text-secondary text-xs">
                  Saved Gemini API keys and browser preferences from FleetPulse are not imported.
                </p>
              )}

              {plan.skipped.length > 0 && (
                <div className="alert-item alert-item-yellow flex-col items-start gap-1 text-xs">
                  <strong>{plan.skipped.length} item{plan.skipped.length === 1 ? "" : "s"} will be skipped:</strong>
                  <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-4">
                    {plan.skipped.map((s, idx) => (
                      <li key={`${s.section}-${idx}`}>
                        <strong>{s.section}</strong> ({s.label}): {s.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        </div>
      </Sheet>
    </>
  );
}
