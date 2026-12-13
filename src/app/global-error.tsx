"use client";

import { useEffect } from "react";
import { BRAND } from "@/lib/brand";

export default function GlobalError({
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
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "2rem 1.5rem",
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          backgroundColor: "#0a0e17",
          color: "#f1f5f9",
        }}
      >
        <main style={{ maxWidth: "32rem", width: "100%" }} role="alert">
          <p
            style={{
              margin: "0 0 0.5rem",
              fontSize: "0.75rem",
              fontWeight: 600,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#94a3b8",
            }}
          >
            {BRAND.name}
          </p>
          <h1 style={{ margin: "0 0 0.75rem", fontSize: "1.5rem", lineHeight: 1.2 }}>
            Something went wrong
          </h1>
          <p style={{ margin: "0 0 1.25rem", color: "#cbd5e1", lineHeight: 1.5 }}>
            An unexpected error interrupted {BRAND.name}. Try reloading the page or returning home.
          </p>
          {error?.digest && (
            <p style={{ margin: "0 0 1.25rem", fontSize: "0.75rem", fontFamily: "monospace", color: "#94a3b8" }}>
              Reference: {error.digest}
            </p>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: "0.6rem 1.1rem",
                borderRadius: "0.5rem",
                border: "none",
                backgroundColor: "#22d3ee",
                color: "#0a0e17",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- full reload recovery when root layout crashes */}
            <a
              href="/"
              style={{
                padding: "0.6rem 1.1rem",
                borderRadius: "0.5rem",
                border: "1px solid #334155",
                color: "#f1f5f9",
                textDecoration: "none",
                fontWeight: 500,
              }}
            >
              Go home
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
