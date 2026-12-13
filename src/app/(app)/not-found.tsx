import Link from "next/link";
import { BRAND } from "@/lib/brand";

export default function AppNotFound() {
  return (
    <div className="page-body">
      <section className="workboard-welcome max-w-lg">
        <span className="section-eyebrow">{BRAND.name}</span>
        <h2>Page not found</h2>
        <p>
          That page doesn&apos;t exist in this workspace, or it may have been removed.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href="/dashboard" className="btn btn-primary">
            Back to dashboard
          </Link>
          <Link href="/equipment" className="btn btn-ghost">
            Equipment
          </Link>
        </div>
      </section>
    </div>
  );
}
