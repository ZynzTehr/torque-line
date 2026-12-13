import Link from "next/link";
import { BRAND } from "@/lib/brand";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-12">
      <section className="workboard-welcome max-w-lg">
        <span className="section-eyebrow">404 · {BRAND.name}</span>
        <h1>Page not found</h1>
        <p>
          The page you&apos;re looking for doesn&apos;t exist or may have moved.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href="/dashboard" className="btn btn-primary">
            Back to dashboard
          </Link>
          <Link href="/" className="btn btn-ghost">
            Go home
          </Link>
        </div>
      </section>
    </main>
  );
}
