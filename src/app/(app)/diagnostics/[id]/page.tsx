import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { diagnosisSchema } from "@/ai/diagnosis";
import { CauseCard } from "@/components/diagnostics/CauseCard";
import { RefinePanel } from "@/components/diagnostics/RefinePanel";
import { getSession } from "@/server/diagnosticsStore";
import { listAttachments } from "@/server/attachmentsStore";
import { getEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";

export const metadata: Metadata = { title: "Diagnosis" };
export const maxDuration = 300;

const DIAGNOSIS_ERROR_MESSAGES: Record<string, string> = {
  refused: "The assistant couldn't help with this one. You can enter it manually.",
  unreadable: "That didn't come through clearly. Try another photo, or enter it manually.",
  unavailable: "The assistant is unavailable right now. Try again in a minute, or enter it manually.",
  quota: "Your fleet has used today's AI requests. They reset tomorrow.",
  "not-configured": "AI features aren't configured on this server yet.",
  "save-failed": "The causes couldn't be saved. Open the diagnosis and use Update causes to try again.",
};

const KNOWN_DIAGNOSIS_MESSAGES = new Set(Object.values(DIAGNOSIS_ERROR_MESSAGES));

function resolveDiagnosisError(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  if (Object.hasOwn(DIAGNOSIS_ERROR_MESSAGES, value)) return DIAGNOSIS_ERROR_MESSAGES[value];
  if (KNOWN_DIAGNOSIS_MESSAGES.has(value)) return value;
  return null;
}

export default function DiagnosisPage(props: PageProps<"/diagnostics/[id]">) {
  return (
    <>
      <header className="page-header">
        <Link href="/diagnostics" className="text-secondary text-sm hover:text-fg">← All diagnoses</Link>
      </header>
      <div className="page-body flex max-w-3xl flex-col gap-5">
        <Suspense fallback={<p className="text-secondary">Loading diagnosis…</p>}><Diagnosis {...props} /></Suspense>
      </div>
    </>
  );
}

/** Follow-up questions from the latest model turn; tolerant of older or malformed stored turns. */
function latestQuestions(turns: { role: string; content: unknown }[]): string[] {
  const last = [...turns].reverse().find((t) => t.role === "assistant");
  try {
    const text = (last?.content as { text?: string }[])?.[0]?.text;
    const parsed = diagnosisSchema.safeParse(text ? JSON.parse(text) : null);
    return parsed.success ? parsed.data.follow_up_questions.slice(0, 3) : [];
  } catch { return []; }
}

async function Diagnosis({ params, searchParams }: PageProps<"/diagnostics/[id]">) {
  const { id } = await params;
  const { error } = await searchParams;
  const { fleetId } = await requireFleet();
  const db = getDb();
  const view = await getSession(db, fleetId, id);
  if (!view) notFound();
  const [unit, photos] = await Promise.all([
    getEquipment(db, fleetId, view.session.equipmentId),
    listAttachments(db, fleetId, "diagnostic_photo", view.session.id),
  ]);
  const open = view.causes.filter((c) => !c.ruledOut);
  const stop = open.some((c) => c.safetyCritical);
  const resolved = view.session.status === "resolved";
  const errorMessage = resolveDiagnosisError(error);

  return (
    <>
      <header>
        <span className="section-eyebrow">{unit ? `Unit ${unit.unitNumber}` : "Archived unit"}</span>
        <h1 className="text-xl">{view.session.symptom}</h1>
        {resolved && <p className="badge badge-green mt-2">Fixed: {view.session.resolutionNote ?? "resolved"}</p>}
      </header>
      {photos.length > 0 && (
        <ul className="flex gap-2 overflow-x-auto" aria-label="Photos" data-no-swipe>
          {photos.map((p, i) => (
            <li key={p.id} className="shrink-0">
              <a href={`/api/attachments/${p.id}`} target="_blank" rel="noopener">
                {/* eslint-disable-next-line @next/next/no-img-element -- private, authenticated bytes; not optimizable */}
                <img src={`/api/attachments/${p.id}`} alt={`Photo ${i + 1} of the problem`} className="size-24 rounded-[var(--radius-md)] object-cover" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {errorMessage && <p role="alert" className="alert-item alert-item-yellow">{errorMessage}</p>}
      {stop && (
        <p role="alert" className="alert-item alert-item-red">
          <strong>Stop and inspect before driving.</strong> At least one likely cause involves a safety system. Have the unit inspected before it goes back on the road.
        </p>
      )}
      {view.causes.length === 0 ? (
        <p className="text-secondary text-sm">No causes yet. {resolved || !unit ? "" : "Try updating with more detail."}</p>
      ) : (
        <ol className="flex flex-col gap-3" aria-label="Probable causes, most likely first">
          {view.causes.map((c) => <CauseCard key={c.id} cause={c} disabled={resolved} />)}
        </ol>
      )}
      {!resolved && unit && <RefinePanel sessionId={view.session.id} marked={view.causes.filter((c) => c.tried || c.ruledOut).length} questions={latestQuestions(view.turns)} />}
      {!resolved && !unit && (
        <p className="text-secondary text-sm">This unit is archived, so this diagnosis can no longer be updated.</p>
      )}
      <p className="text-secondary text-xs">AI suggestions can be wrong. They don’t replace an inspection, and nothing here certifies a unit is safe to operate.</p>
    </>
  );
}
