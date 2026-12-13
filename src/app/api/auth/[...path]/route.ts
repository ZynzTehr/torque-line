import { createHash } from "node:crypto";
import { getDb } from "@/db";
import { getAuth } from "@/lib/auth/server";
import { verifyTurnstileToken } from "@/lib/auth/turnstile";
import { extractErrorMeta, logError } from "@/server/logger";
import { checkRateLimit } from "@/server/rateLimit";

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
type Handler = (request: Request, context: { params: Promise<{ path: string[] }> }) => Promise<Response>;

const MAX_PATH_SEGMENTS = 4;
const MAX_BODY_BYTES = 64 * 1024;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RAW_TRAVERSAL_RE = /(^|\/)\.\.(\/|$)|%2e%2e|%252e%252e|%5c|%255c|%00|%2500|\\/i;
const SAFE_CALLBACK_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

const METHODS_WITH_BODY = new Set<HttpMethod>(["POST", "PUT", "PATCH"]);

/**
 * Only the Better Auth endpoints this app actually uses.
 * `reset-password` is intentionally excluded: password resets must go through `resetPasswordAction`
 * so all existing sessions are revoked in the same flow.
 */
const ALLOWED_EXACT_PATHS = new Set([
  "sign-in/email",
  "sign-up/email",
  "sign-out",
  "get-session",
  "change-password",
  "request-password-reset",
  "forget-password",
  "email-otp/send-verification-otp",
  "email-otp/verify-email",
  "verify-email",
  "send-verification-email",
  "token",
  "ok",
  "session",
]);

interface AuthRateConfig {
  bucket: string;
  limit: number;
  windowSeconds: number;
}

function validateSegments(rawSegments: unknown, requestUrl: string): string[] | null {
  try {
    const pathname = new URL(requestUrl).pathname;
    if (RAW_TRAVERSAL_RE.test(pathname) || CONTROL_CHAR_RE.test(pathname)) return null;
  } catch {
    return null;
  }
  if (!Array.isArray(rawSegments) || rawSegments.length === 0 || rawSegments.length > MAX_PATH_SEGMENTS) {
    return null;
  }
  const clean: string[] = [];
  for (const seg of rawSegments) {
    if (typeof seg !== "string" || seg.length === 0) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    for (const candidate of [seg, decoded]) {
      if (
        candidate.length === 0 ||
        candidate === "." ||
        candidate === ".." ||
        candidate.includes("..") ||
        candidate.includes("/") ||
        candidate.includes("\\") ||
        CONTROL_CHAR_RE.test(candidate)
      ) {
        return null;
      }
    }
    clean.push(seg);
  }
  return clean;
}

function isAllowedAuthPath(segments: string[], joined: string): boolean {
  if (segments[0] === "reset-password") return false;
  if (ALLOWED_EXACT_PATHS.has(joined)) return true;
  if (segments.length === 2 && segments[0] === "callback" && SAFE_CALLBACK_SEGMENT_RE.test(segments[1])) {
    return true;
  }
  return false;
}

function rateLimitConfigFor(method: HttpMethod, joined: string): AuthRateConfig | null {
  if (method !== "POST") return null;
  if (joined === "sign-up/email") return { bucket: "auth-signup", limit: 10, windowSeconds: 600 };
  if (joined === "sign-in/email") return { bucket: "auth-signin", limit: 20, windowSeconds: 300 };
  if (joined === "change-password") return { bucket: "auth-change-password", limit: 10, windowSeconds: 600 };
  if (joined === "request-password-reset" || joined === "forget-password") {
    return { bucket: "auth-forgot", limit: 10, windowSeconds: 600 };
  }
  if (joined === "send-verification-email" || joined === "email-otp/send-verification-otp") {
    return { bucket: "auth-verify-send", limit: 10, windowSeconds: 600 };
  }
  if (joined.startsWith("email-otp/")) {
    return { bucket: "auth-otp", limit: 15, windowSeconds: 300 };
  }
  return null;
}

function clientIpFromRequest(request: Request): { raw: string; hash: string } {
  const raw =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";
  const hash = createHash("sha256").update(raw.toLowerCase()).digest("hex").slice(0, 32);
  return { raw, hash };
}

async function readBoundedBody(request: Request): Promise<{ ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_BODY_BYTES) {
      return { ok: false };
    }
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: combined };
}

const method = (name: HttpMethod): Handler => async (request, context) => {
  const resolvedParams = await context.params;
  const segments = validateSegments(resolvedParams?.path, request.url);
  if (!segments) {
    return Response.json({ code: "INVALID_PATH", message: "Invalid auth path." }, { status: 400 });
  }

  const joined = segments.join("/");
  if (!isAllowedAuthPath(segments, joined)) {
    return Response.json({ code: "NOT_FOUND", message: "Not found." }, { status: 404 });
  }

  let forwardedRequest = request;
  if (METHODS_WITH_BODY.has(name)) {
    const bounded = await readBoundedBody(request);
    if (!bounded.ok) {
      return Response.json({ code: "PAYLOAD_TOO_LARGE", message: "Request body is too large." }, { status: 413 });
    }
    const headers = new Headers(request.headers);
    headers.delete("x-turnstile-token");
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    forwardedRequest = new Request(request.url, {
      method: name,
      headers,
      body: bounded.bytes.byteLength > 0 ? bounded.bytes : undefined,
    });
  }

  const clientIp = clientIpFromRequest(request);
  const rateConfig = rateLimitConfigFor(name, joined);
  if (rateConfig) {
    try {
      const rate = await checkRateLimit(getDb(), {
        bucket: rateConfig.bucket,
        subject: clientIp.hash,
        limit: rateConfig.limit,
        windowSeconds: rateConfig.windowSeconds,
      });
      if (!rate.ok) {
        return Response.json(
          { code: "TOO_MANY_REQUESTS", message: "Too many requests. Please wait a moment and try again." },
          { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
        );
      }
    } catch (caught) {
      logError("auth.rate_limit_failed", { path: joined, ...extractErrorMeta(caught) });
      return Response.json(
        { code: "SERVICE_UNAVAILABLE", message: "Authentication service is temporarily unavailable." },
        { status: 503 },
      );
    }
  }

  if (name === "POST" && joined === "sign-up/email") {
    const turnstile = await verifyTurnstileToken(request.headers.get("x-turnstile-token"), clientIp.raw);
    if (!turnstile.ok) {
      return Response.json(
        { code: "TURNSTILE_FAILED", message: turnstile.message },
        { status: 400 },
      );
    }
  }

  return (getAuth().handler()[name] as Handler)(forwardedRequest, {
    params: Promise.resolve({ path: segments }),
  });
};

export const GET = method("GET");
export const POST = method("POST");
export const PUT = method("PUT");
export const DELETE = method("DELETE");
export const PATCH = method("PATCH");
