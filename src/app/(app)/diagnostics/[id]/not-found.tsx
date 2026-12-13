import Link from "next/link";

export default function DiagnosisNotFound() {
  return (
    <div className="page-body">
      <section className="workboard-welcome max-w-lg">
        <span className="section-eyebrow">Diagnostics</span>
        <h2>Diagnosis not found</h2>
        <p>
          That diagnosis doesn&apos;t exist in this fleet, or it was already removed. Check the diagnostics history to view open cases.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href="/diagnostics" className="btn btn-primary">
            Back to diagnostics
          </Link>
          <Link href="/dashboard" className="btn btn-ghost">
            Dashboard
          </Link>
        </div>
      </section>
    </div>
  );
}
