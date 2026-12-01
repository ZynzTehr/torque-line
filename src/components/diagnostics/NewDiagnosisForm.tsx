"use client";

import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { startDiagnosisAction } from "@/app/(app)/ai-actions";
import { PHOTO_READ_ERROR, useAction } from "@/components/ui/useAction";
import { resizeImage } from "@/lib/resizeImage";

const MAX_PHOTOS = 5;

interface HeldDiagnosticPhoto {
  file: File;
  preview: string;
}

export function NewDiagnosisForm({ units }: { units: { id: string; unitNumber: string; label: string }[] }) {
  const router = useRouter();
  const [photos, setPhotos] = useState<HeldDiagnosticPhoto[]>([]);
  const photosRef = useRef<HeldDiagnosticPhoto[]>([]);
  const [dragging, setDragging] = useState(false);
  const { pending, error, setError, run } = useAction();

  useEffect(() => { photosRef.current = photos; }, [photos]);
  useEffect(() => () => {
    for (const p of photosRef.current) URL.revokeObjectURL(p.preview);
  }, []);

  async function addPhotos(list: FileList | null) {
    if (!list || list.length === 0) return;
    const remaining = MAX_PHOTOS - photos.length;
    if (remaining <= 0) return;
    setError(null);
    try {
      const resized = await Promise.all([...list].slice(0, remaining).map((f) => resizeImage(f)));
      const next = resized.map((file) => ({ file, preview: URL.createObjectURL(file) }));
      setPhotos((prev) => [...prev, ...next].slice(0, MAX_PHOTOS));
    } catch {
      setError(PHOTO_READ_ERROR);
    }
  }

  function removePhoto(index: number) {
    setPhotos((prev) => {
      const removed = prev[index];
      if (removed) URL.revokeObjectURL(removed.preview);
      return prev.filter((_, j) => j !== index);
    });
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    form.delete("photos");
    photos.forEach((p) => form.append("photos", p.file));
    const r = await run(() => startDiagnosisAction(form));
    if (!r) return;
    if (r.ok) { router.push(`/diagnostics/${r.sessionId}`); return; }
    if ("sessionId" in r && r.sessionId) { router.push(`/diagnostics/${r.sessionId}?error=${encodeURIComponent(r.message)}`); return; }
    setError(r.message);
  }

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!pending) setDragging(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void addPhotos(e.dataTransfer.files);
  };

  if (!units.length) return <p className="text-secondary text-sm">Add a unit first, then describe what it’s doing.</p>;

  return (
    <form onSubmit={submit} className="card flex flex-col gap-4" aria-busy={pending}>
      <div className="form-group">
        <label className="form-label" htmlFor="dx-unit">Unit</label>
        <select id="dx-unit" name="equipmentId" className="form-select" required>
          {units.map((u) => <option key={u.id} value={u.id}>{u.unitNumber} · {u.label}</option>)}
        </select>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="dx-symptom">What is it doing?</label>
        <textarea id="dx-symptom" name="symptom" className="form-textarea" rows={4} required maxLength={4000}
          placeholder="Loses power climbing grades after 20 minutes. Check engine light on. Started after the last fuel stop." />
        <span className="text-secondary text-xs">When it happens, what changed recently, any dash codes, sounds, or smells.</span>
      </div>
      <div className="form-group">
        <span className="form-label">Photos (optional, up to {MAX_PHOTOS})</span>
        <div className="flex flex-wrap items-center gap-3">
          {photos.map((p, i) => (
            <div key={p.preview} className="flex items-center gap-2 rounded border border-line p-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
              <img src={p.preview} alt={`Diagnostic photo ${i + 1}`} className="h-12 w-12 rounded object-cover" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => removePhoto(i)}
                aria-label={`Remove photo ${i + 1}`}>Remove photo</button>
            </div>
          ))}
          {photos.length < MAX_PHOTOS && (
            <label
              className={`btn btn-secondary btn-sm cursor-pointer${dragging ? " photo-drop-active" : ""}`}
              onDragOver={onDragOver}
              onDragEnter={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              {dragging ? "Drop photo here" : "Add photo"}
              <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { void addPhotos(e.target.files); e.target.value = ""; }} />
            </label>
          )}
        </div>
        <span className="text-secondary text-xs">Dash warning lights, leaks, worn parts, or the area that’s making noise. Video and audio aren’t supported yet.</span>
      </div>
      {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      <button type="submit" className="btn btn-primary self-start" disabled={pending}>
        {pending ? "Working through likely causes…" : "Find probable causes"}
      </button>
      <p className="text-secondary text-xs">Suggestions come from AI and can be wrong. They don’t replace an inspection, and they never mark a unit safe to drive.</p>
    </form>
  );
}
