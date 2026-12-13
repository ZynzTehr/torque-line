"use client";

import { useEffect } from "react";
import Link from "next/link";
import { BRAND } from "@/lib/brand";

export default function RootError({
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
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-12">
      <section className="workboard-welcome max-w-lg" role="alert">
        <span className="section-eyebrow">{BRAND.name}</span>
        <h1>Something went wrong</h1>
        <p>
          We hit an unexpected error loading this page. Try again, or head back to the home page.
        </p>
        {error?.digest && (
          <p className="text-secondary font-mono text-xs">Reference: {error.digest}</p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn btn-primary" onClick={() => reset()}>
            Try again
          </button>
          <Link href="/" className="btn btn-ghost">
            Go home
          </Link>
        </div>
      </section>
    </main>
  );
}
