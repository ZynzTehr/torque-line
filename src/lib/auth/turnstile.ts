import "server-only";
import { extractErrorMeta, logError } from "@/server/logger";

export type TurnstileResult = { ok: true } | { ok: false; message: string };

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 8_000;
const MAX_TOKEN_LENGTH = 2048;

/**
 * Verifies a Cloudflare Turnstile token against Cloudflare's siteverify endpoint.
 * When `TURNSTILE_SECRET_KEY` is unset, Turnstile is treated as disabled (no-op) so local dev and CI work without it.
 */
export async function verifyTurnstileToken(
  token: string | null | undefined,
  remoteIp?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return { ok: true };

  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH) {
    return { ok: false, message: "Please complete the verification check and try again." };
  }

  const params = new URLSearchParams({ secret, response: trimmed });
  if (remoteIp && remoteIp !== "unknown") {
    params.set("remoteip", remoteIp);
  }

  let res: Response;
  try {
    res = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (caught) {
    logError("auth.turnstile_request_failed", { ...extractErrorMeta(caught) });
    return { ok: false, message: "Verification check could not be completed. Please try again." };
  }

  if (!res.ok) {
    logError("auth.turnstile_http_error", { status: res.status });
    return { ok: false, message: "Verification check could not be completed. Please try again." };
  }

  const body = (await res.json().catch(() => null)) as { success?: unknown } | null;
  if (body?.success === true) return { ok: true };

  return { ok: false, message: "Verification check failed. Please try again." };
}
