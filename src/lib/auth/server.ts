import "server-only";
import { cache } from "react";
import { createNeonAuth } from "@neondatabase/auth/next/server";
import { getDb } from "@/db";
import { sessionIsLive } from "@/server/authSessionsStore";

type NeonAuthInstance = ReturnType<typeof createNeonAuth>;
let instance: NeonAuthInstance | null = null;

/**
 * Created on first use, not at import: the SDK throws when the cookie secret is missing,
 * and Next evaluates route modules during `next build`, before deployment env exists.
 */
export function getAuth(): NeonAuthInstance {
  if (instance) return instance;
  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  const secret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl) throw new Error("NEON_AUTH_BASE_URL is not set. Enable Neon Auth and run `neon env pull`.");
  if (!secret || secret.length < 32) throw new Error("NEON_AUTH_COOKIE_SECRET must be at least 32 characters (openssl rand -base64 32).");
  instance = createNeonAuth({ baseUrl, cookies: { secret } });
  return instance;
}

export { LOGIN_URL } from "./routes";

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  emailVerified?: boolean;
}

/**
 * The signed-in user, or null. Never throws for an anonymous request. Once per request.
 * The SDK answers from a signed session cache cookie for up to five minutes without asking the auth service, so a
 * session ended elsewhere (a password reset or change signing out other devices) would keep working until then.
 * Checking the session's row makes the sign-out take effect on that device's next request.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const { data: session } = await getAuth().getSession();
  const user = session?.user;
  const token = session?.session?.token;
  if (!user?.id || !token) return null;
  if (!(await sessionIsLive(getDb(), token))) return null;
  const verified = (user as { emailVerified?: unknown }).emailVerified;
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    ...(typeof verified === "boolean" ? { emailVerified: verified } : {}),
  };
});
