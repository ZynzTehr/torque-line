import { unstable_rethrow } from "next/navigation";
import { getDb } from "@/db";
import { exportFleet } from "@/server/exportStore";
import { requireFleet } from "@/server/fleet";
import { extractErrorMeta, logError, logInfo } from "@/server/logger";
import { neonObjectStore } from "@/server/objectStore";
import { checkRateLimit } from "@/server/rateLimit";

/**
 * Time spent streaming counts toward the function's limit. 300 s is the Hobby plan's ceiling (Pro allows 800).
 * exportFleet stops adding photos at 240 s and lists the rest in fleet.json, so the zip still finishes; the
 * summary event below logs duration, size and skipped photos, so a fleet approaching the limit shows up.
 */
export const maxDuration = 300;

/**
 * "Download my data": the signed-in owner's whole fleet as one zip, streamed as it is built. Streamed
 * function responses are not subject to Vercel's 4.5 MB body limit, so nothing is staged in storage.
 * Signed-out visitors go to sign in and paused accounts to the paused page (requireFleet). A closed or
 * deletion-scheduled account can still download its data.
 */
export async function GET() {
  const fleet = await requireFleet({ allowClosedAccount: true });
  try {
    const db = getDb();
    const limit = await checkRateLimit(db, {
      bucket: "export",
      subject: fleet.fleetId,
      limit: 5,
      windowSeconds: 3600,
    });
    if (!limit.ok) {
      return new Response("Too many export requests. Please wait before trying again.", {
        status: 429,
        headers: {
          "Retry-After": String(limit.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      });
    }
    const body = await exportFleet(db, await neonObjectStore(), fleet.fleetId, {
      onDone: (s) => {
        const meta = {
          cancelled: s.cancelled,
          ms: s.ms,
          photos: s.photos,
          bytes: s.bytes,
          missing: s.missing,
          unreadable: s.unreadable,
          skipped: s.skipped,
          ...(s.errors.length ? { errors: [...new Set(s.errors)] } : {}),
        };
        if (s.unreadable || s.skipped) logError("export.incomplete", meta);
        else logInfo("export.completed", meta);
      },
    });
    return new Response(body, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="torqueline-export-${new Date().toISOString().slice(0, 10)}.zip"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    logError("export.failed", { ...extractErrorMeta(error) });
    return new Response("We couldn't build your export. Please try again.", { status: 500 });
  }
}
