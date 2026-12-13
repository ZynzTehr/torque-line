"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { isAuthApiError } from "@neondatabase/auth/next";
import { getDb } from "@/db";
import { getAuth } from "@/lib/auth/server";
import { checkNewPassword, isInvalidResetLink, isRateLimited, orThrow, PASSWORD_RULE } from "@/lib/auth/errors";
import { endAllSessions, resetTokenOwner } from "@/server/authSessionsStore";
import { guarded } from "@/server/guarded";
import { extractErrorMeta, logError } from "@/server/logger";
import { checkRateLimit } from "@/server/rateLimit";

const SESSIONS_NOT_ENDED =
  "Your password was changed, but other devices may still be signed in. Sign in, then change your password in Settings to sign them out.";
const RATE_LIMITED_MESSAGE = "Too many tries. Wait a minute and try again.";
const GENERIC_RESET_FAILED = "We couldn't update your password right now. Please try again.";

const MAX_RESET_TOKEN_LENGTH = 512;
const RESET_RATE_LIMIT = 10;
const RESET_RATE_WINDOW_SECONDS = 600;

export type ResetPasswordResult = { ok: true } | { ok: false; code: "invalid-link" } | { ok: false; code: "failed"; message: string };

async function resetRateLimitSubject(): Promise<string> {
  try {
    const h = await headers();
    const raw = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown";
    return createHash("sha256").update(raw.toLowerCase()).digest("hex").slice(0, 32);
  } catch {
    return "no-request-scope";
  }
}

/**
 * Sets a new password from an emailed reset link, then signs the account out everywhere. Neon Auth has no setting
 * to end sessions on reset, so without this a leaked password would stay usable on every device signed in with it.
 * The token itself is the proof: whoever holds it could set the password anyway.
 */
export async function resetPasswordAction(token: string, newPassword: string) {
  return guarded("resetPasswordAction", async (): Promise<ResetPasswordResult> => {
    if (typeof token !== "string" || typeof newPassword !== "string") return { ok: false, code: "invalid-link" };
    if (token.length < 1 || token.length > MAX_RESET_TOKEN_LENGTH) return { ok: false, code: "invalid-link" };
    const problem = checkNewPassword(newPassword, newPassword);
    if (problem) return { ok: false, code: "failed", message: problem };

    const db = getDb();
    const subject = await resetRateLimitSubject();
    const rateLimit = await checkRateLimit(db, {
      bucket: "auth-reset",
      subject,
      limit: RESET_RATE_LIMIT,
      windowSeconds: RESET_RATE_WINDOW_SECONDS,
    });
    if (!rateLimit.ok) return { ok: false, code: "failed", message: RATE_LIMITED_MESSAGE };

    // Read before the reset: the auth service deletes the token once it's used.
    const userId = await resetTokenOwner(db, token);
    if (!userId) return { ok: false, code: "invalid-link" };
    try {
      orThrow(await getAuth().resetPassword({ newPassword, token }));
    } catch (caught) {
      if (isInvalidResetLink(caught)) return { ok: false, code: "invalid-link" };
      if (isRateLimited(caught)) return { ok: false, code: "failed", message: RATE_LIMITED_MESSAGE };
      if (isAuthApiError(caught) && caught.code === "weak_password") {
        return { ok: false, code: "failed", message: PASSWORD_RULE };
      }
      logError("auth.reset_password_failed", { ...extractErrorMeta(caught) });
      return { ok: false, code: "failed", message: GENERIC_RESET_FAILED };
    }
    try {
      await endAllSessions(db, userId);
    } catch (caught) {
      logError("auth.reset_end_sessions_failed", { ...extractErrorMeta(caught) });
      return { ok: false, code: "failed", message: SESSIONS_NOT_ENDED };
    }
    return { ok: true };
  });
}
