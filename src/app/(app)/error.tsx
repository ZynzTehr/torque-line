"use client";

import { useEffect } from "react";
import Link from "next/link";
import { BRAND } from "@/lib/brand";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="page-body">
      <section className="workboard-welcome max-w-lg" role="alert">
        <span className="section-eyebrow">{BRAND.name}</span>
        <h2>Something went wrong</h2>
        <p>
          We couldn&apos;t load this screen right now. Try again, or return to the dashboard.
        </p>
        {error?.digest && (
          <p className="text-secondary font-mono text-xs">Reference: {error.digest}</p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn btn-primary" onClick={() => reset()}>
            Try again
          </button>
          <Link href="/dashboard" className="btn btn-ghost">
            Back to dashboard
          </Link>
        </div>
      </section>
    </div>
  );
}
