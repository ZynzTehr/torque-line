"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { NETWORK_ERROR, PHOTO_READ_ERROR, useAction } from "@/components/ui/useAction";
import { resizeImage } from "@/lib/resizeImage";

/**
 * Pick or drop one photo, resize it, and hand it to `onPhoto`.
 * Omits `capture` so phones offer both camera and photo library, supports desktop drag-and-drop,
 * and catches decode or network failures instead of resetting silently.
 */
export function PhotoButton({
  label,
  onPhoto,
  onError,
  busyLabel = "Reading photo…",
}: {
  label: string;
  busyLabel?: string;
  onPhoto: (file: File) => Promise<void>;
  onError?: (message: string) => void;
}) {
  const { pending: busy, error, setError, run } = useAction();
  const [dragging, setDragging] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleFile = async (file: File | undefined) => {
    if (!file || busy) return;
    let failureMessage: string | null = null;
    await run(async () => {
      let resized: File;
      try {
        resized = await resizeImage(file);
      } catch {
        failureMessage = PHOTO_READ_ERROR;
        return;
      }
      if (!mountedRef.current) return;
      try {
        await onPhoto(resized);
      } catch {
        failureMessage = NETWORK_ERROR;
      }
    });
    if (!mountedRef.current || !failureMessage) return;
    if (onError) onError(failureMessage);
    else setError(failureMessage);
  };

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!busy) setDragging(true);
  };

  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  return (
    <div className="inline-flex flex-col gap-1">
      <label
        className={`btn btn-secondary btn-sm cursor-pointer${busy ? " pointer-events-none opacity-60" : ""}${dragging ? " photo-drop-active" : ""}`}
        aria-busy={busy}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {busy ? busyLabel : dragging ? "Drop photo here" : label}
        <input
          type="file"
          accept="image/*"
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFile(file);
          }}
        />
      </label>
      {error && !onError && <p role="alert" className="text-danger text-xs">{error}</p>}
    </div>
  );
}

/** A photo held in a form until the record saves, with a local preview URL released on replace or unmount. */
export function useHeldPhoto() {
  const [held, setHeld] = useState<{ file: File; preview: string } | null>(null);
  const previewRef = useRef<string | null>(null);

  const hold = useCallback((file: File | null) => {
    setHeld((prev) => {
      if (prev) URL.revokeObjectURL(prev.preview);
      const next = file ? { file, preview: URL.createObjectURL(file) } : null;
      previewRef.current = next?.preview ?? null;
      return next;
    });
  }, []);

  useEffect(() => () => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
  }, []);

  return { file: held?.file ?? null, preview: held?.preview ?? null, hold };
}

/** Thumbnail of a new photo (`preview`) or a saved one (`savedId`), with a Remove photo button. */
export function ReceiptPreview({
  preview,
  savedId,
  onRemove,
  alt = "Receipt photo",
  caption,
}: {
  preview: string | null;
  savedId: string | null;
  onRemove: () => void;
  alt?: string;
  caption?: string;
}) {
  if (!preview && !savedId) return null;
  const label = caption ?? (preview ? "Saved with the record" : "Receipt on file");
  return (
    <div className="flex items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL or an authenticated attachment, not an optimizable asset */}
      <img src={preview ?? `/api/attachments/${savedId}`} alt={alt} className="h-16 w-16 rounded border border-line object-cover" />
      <span className="text-secondary text-sm">{label}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove}>Remove photo</button>
    </div>
  );
}
