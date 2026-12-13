"use client";

import { useState } from "react";
import { refineDiagnosisAction, resolveDiagnosisAction } from "@/app/(app)/ai-actions";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useAction } from "@/components/ui/useAction";

export function RefinePanel({ sessionId, marked, questions }: { sessionId: string; marked: number; questions: string[] }) {
  const [note, setNote] = useState("");
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolution, setResolution] = useState("");
  const { pending, error: message, setError: setMessage, run } = useAction();
  const {
    pending: resolving,
    error: resolveError,
    setError: setResolveError,
    clearError: clearResolveError,
    run: runResolve,
  } = useAction();
  const { toast } = useToast();

  const refine = async () => {
    const r = await run(() => refineDiagnosisAction(sessionId, note));
    if (!r) return;
    if (r.ok) { setNote(""); toast("Causes updated"); }
    else setMessage(r.message);
  };

  const openResolve = () => {
    clearResolveError();
    setResolveOpen(true);
  };

  const closeResolve = () => {
    if (resolving) return;
    clearResolveError();
    setResolveOpen(false);
  };

  return (
    <section className="card flex flex-col gap-3" aria-labelledby="refine-title">
      <h3 id="refine-title" className="text-base">Narrow it down</h3>
      {questions.length > 0 && (
        <ul className="text-secondary list-disc pl-5 text-sm">{questions.map((q) => <li key={q}>{q}</li>)}</ul>
      )}
      <label className="form-label" htmlFor="refine-note">Anything new? Answers, codes, what you checked</label>
      <textarea id="refine-note" className="form-textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={pending || resolving || (!note.trim() && marked === 0)} onClick={refine}>
          {pending ? "Re-ranking…" : "Update causes"}
        </button>
        <button type="button" className="btn btn-ghost" disabled={pending || resolving} onClick={openResolve}>Mark fixed</button>
      </div>
      <p className="text-secondary text-xs">Mark causes as tried or ruled out (swipe right or left on a card), add what you learned, then update.</p>
      {message && <p role="alert" className="text-danger text-sm">{message}</p>}
      <Sheet open={resolveOpen} onClose={closeResolve} title="What fixed it?"
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={closeResolve} disabled={resolving}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={resolving} onClick={async () => {
            const r = await runResolve(() => resolveDiagnosisAction(sessionId, resolution));
            if (!r) return;
            if (r.ok) { clearResolveError(); setResolveOpen(false); toast("Diagnosis marked fixed"); }
            else setResolveError(r.message);
          }}>Save</button>
        </>}>
        <label className="form-label" htmlFor="resolution">Fix and notes</label>
        <textarea id="resolution" className="form-textarea" rows={3} disabled={resolving} value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="Replaced lift pump; power back to normal." />
        <p className="text-secondary text-xs">Log the repair as a service record on the unit page so it counts toward its history and spend.</p>
        {resolveError && <p role="alert" className="text-danger mt-2 text-sm">{resolveError}</p>}
      </Sheet>
    </section>
  );
}
