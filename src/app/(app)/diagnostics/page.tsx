import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { formatDate } from "@/domain/format";
import { NewDiagnosisForm } from "@/components/diagnostics/NewDiagnosisForm";
import { listSessions } from "@/server/diagnosticsStore";
import { listEquipment } from "@/server/equipmentStore";
import { requireFleet } from "@/server/fleet";

export const metadata: Metadata = { title: "Diagnostics" };
export const maxDuration = 300;

const PAGE = 20;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export default function DiagnosticsPage({ searchParams }: PageProps<"/diagnostics">) {
  return (
    <>
      <header className="page-header"><h2>Diagnostics</h2></header>
      <div className="page-body flex max-w-3xl flex-col gap-6">
        <Suspense fallback={<p className="text-secondary">Loading…</p>}><Diagnostics searchParams={searchParams} /></Suspense>
      </div>
    </>
  );
}

async function Diagnostics({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const rawPage = Number(one(params.page));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const offset = (page - 1) * PAGE;
  const { fleetId } = await requireFleet();
  const db = getDb();
  const [units, rows] = await Promise.all([
    listEquipment(db, fleetId),
    listSessions(db, fleetId, PAGE + 1, offset),
  ]);
  const more = rows.length > PAGE;
  const sessions = rows.slice(0, PAGE);
  const pageHref = (nextPage: number) => (nextPage > 1 ? `/diagnostics?page=${nextPage}` : "/diagnostics");
  return (
    <>
      <section aria-labelledby="new-dx">
        <span className="section-eyebrow">New diagnosis</span>
        <h3 id="new-dx" className="mb-3">Describe the problem</h3>
        <NewDiagnosisForm units={units.map((u) => ({ id: u.id, unitNumber: u.unitNumber, label: [u.year, u.make, u.model].filter(Boolean).join(" ") || u.type }))} />
      </section>
      {(sessions.length > 0 || page > 1) && (
        <section aria-labelledby="past-dx">
          <span className="section-eyebrow">History{page > 1 || more ? ` · Page ${page}` : ""}</span>
          <h3 id="past-dx" className="mb-3">Recent diagnoses</h3>
          {sessions.length === 0 ? (
            <p className="text-secondary text-sm">No diagnoses on this page. <Link href="/diagnostics" className="text-accent">Back to page 1</Link></p>
          ) : (
            <ul className="attention-list">
              {sessions.map((s) => (
                <li key={s.id} className="border-b border-line last:border-b-0">
                  <Link href={`/diagnostics/${s.id}`} className="flex items-center gap-3 px-4 py-3">
                    <span className="font-mono text-sm font-bold">{s.unitNumber}</span>
                    <span className="min-w-0 flex-1 truncate text-sm">{s.symptom}</span>
                    <span className={`badge ${s.status === "resolved" ? "badge-green" : "badge-neutral"}`}>{s.status === "resolved" ? "Fixed" : "Open"}</span>
                    <span className="text-secondary hidden text-xs sm:inline">{formatDate(s.createdAt.toISOString())}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || more) && (
            <nav className="mt-4 flex items-center gap-2" aria-label="Diagnoses pagination">
              {page > 1 && <Link href={pageHref(page - 1)} className="btn btn-secondary btn-sm">← Previous</Link>}
              <span className="text-secondary text-xs">Page {page}</span>
              {more && <Link href={pageHref(page + 1)} className="btn btn-secondary btn-sm">Next →</Link>}
            </nav>
          )}
        </section>
      )}
    </>
  );
}
