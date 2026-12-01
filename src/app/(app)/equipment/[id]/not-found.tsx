import Link from "next/link";

export default function UnitNotFound() {
  return (
    <div className="page-body">
      <section className="workboard-welcome max-w-lg">
        <span className="section-eyebrow">Equipment</span>
        <h3>Unit not found</h3>
        <p>
          That unit doesn&apos;t exist in this fleet, or it was already removed. Check the equipment list for active units.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href="/equipment" className="btn btn-primary">Back to equipment</Link>
          <Link href="/dashboard" className="btn btn-ghost">Dashboard</Link>
        </div>
      </section>
    </div>
  );
}
