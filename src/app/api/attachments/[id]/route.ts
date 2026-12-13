import { unstable_rethrow } from "next/navigation";
import { getDb } from "@/db";
import { readAttachment } from "@/server/attachmentsStore";
import { fleetForRequest } from "@/server/fleet";
import { extractErrorMeta, logError } from "@/server/logger";
import { neonObjectStore } from "@/server/objectStore";

/**
 * Streams a private attachment to its own fleet only. Authorization is checked on every request;
 * there are no reusable public links. Unknown and foreign ids both return 404.
 */
export async function GET(_request: Request, { params }: RouteContext<"/api/attachments/[id]">) {
  const fleet = await fleetForRequest();
  if (!fleet) return new Response("Sign in required", { status: 401 });
  const { id } = await params;
  try {
    const file = await readAttachment(getDb(), await neonObjectStore(), fleet.fleetId, id);
    if (!file) return new Response("Not found", { status: 404 });
    // Zero-copy view when backed by an ArrayBuffer (always true for storage downloads).
    const body: BodyInit = file.bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength)
      : new Uint8Array(file.bytes);
    return new Response(body, {
      headers: {
        "Content-Type": file.contentType,
        "Content-Length": String(file.bytes.byteLength),
        "Cache-Control": "private, max-age=300, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    logError("attachment.read.failed", { ...extractErrorMeta(error) });
    return new Response("Could not load attachment.", { status: 500 });
  }
}
