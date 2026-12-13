import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { AuthApiError } from "@neondatabase/auth/next";
import * as schema from "@/db/schema";
import { verifyPassword } from "@/lib/auth/verifyPassword";
import { verifyTurnstileToken } from "@/lib/auth/turnstile";
import {
  addPlatformAdmin,
  removePlatformAdmin,
  setFleetStatus,
  setPlatformAdminRole,
} from "@/server/adminStore";
import { closeAccount } from "@/server/accountStore";
import { resolveFleetForUser } from "@/server/fleetStore";
import { checkRateLimit, purgeStaleRateLimits } from "@/server/rateLimit";
import nextConfig from "../../next.config";
import { createTestDb, type TestDb } from "../helpers/testDb";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  user: null as null | { id: string; email: string; name: string | null },
  headers: new Headers(),
  upstreamHandler: vi.fn(async (req: Request) => {
    const body = req.method === "GET" || req.method === "DELETE" ? null : await req.text();
    return Response.json({ proxied: true, method: req.method, body, turnstileHeader: req.headers.get("x-turnstile-token") });
  }),
  resetPassword: vi.fn(),
}));

vi.mock("@/db", () => ({ getDb: () => holder.db }));
vi.mock("@/lib/auth/server", () => ({
  LOGIN_URL: "/auth/sign-in",
  getSessionUser: async () => holder.user,
  getAuth: () => ({
    resetPassword: holder.resetPassword,
    handler: () => ({
      GET: holder.upstreamHandler,
      POST: holder.upstreamHandler,
      PUT: holder.upstreamHandler,
      DELETE: holder.upstreamHandler,
      PATCH: holder.upstreamHandler,
    }),
  }),
}));
vi.mock("next/headers", () => ({
  headers: async () => holder.headers,
}));
vi.mock("next/server", () => ({
  connection: async () => {},
}));

const authRoute = await import("@/app/api/auth/[...path]/route");
const { resetPasswordAction } = await import("@/app/auth/actions");
const { requireAdmin } = await import("@/server/fleet");

let db: TestDb;
let close: () => Promise<void>;

const person = (n: number, name: string) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  email: `${name.toLowerCase()}@example.com`,
  name,
});

const superAdmin = person(1, "Sue");
const supportAdmin = person(2, "Sam");
const owner = person(3, "Olga");
const fleetlessAdmin = person(4, "NoFleet");

let superFleetId = "";
let supportFleetId = "";
let ownerFleetId = "";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  holder.db = db;
  await db.execute(sql`create schema neon_auth`);
  await db.execute(sql`create table neon_auth."user" (id uuid primary key, email text not null, name text, "emailVerified" boolean not null default true)`);
  await db.execute(sql`create table neon_auth.session (id uuid primary key default gen_random_uuid(), token text not null, "userId" uuid not null, "expiresAt" timestamptz not null default now() + interval '7 days')`);
  await db.execute(sql`create table neon_auth.verification (id uuid primary key default gen_random_uuid(), identifier text not null, value text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz not null default now())`);

  for (const p of [superAdmin, supportAdmin, owner, fleetlessAdmin]) {
    await db.execute(sql`insert into neon_auth."user" (id, email, name) values (${p.id}::uuid, ${p.email}, ${p.name})`);
  }
  superFleetId = (await resolveFleetForUser(db, superAdmin)).fleetId;
  supportFleetId = (await resolveFleetForUser(db, supportAdmin)).fleetId;
  ownerFleetId = (await resolveFleetForUser(db, owner)).fleetId;
});

afterAll(() => close());

beforeEach(async () => {
  holder.user = null;
  holder.headers = new Headers();
  holder.upstreamHandler.mockClear();
  holder.resetPassword.mockReset();
  await db.delete(schema.rateLimits);
  await db.delete(schema.accountStates);
  await db.delete(schema.platformAdmins);
  await db.update(schema.fleets).set({ status: "active", statusNote: null });
  await db.insert(schema.platformAdmins).values([
    { userId: superAdmin.id, role: "super" },
    { userId: supportAdmin.id, role: "support" },
    { userId: fleetlessAdmin.id, role: "super" },
  ]);
  await db.execute(sql`delete from neon_auth.session`);
  await db.execute(sql`delete from neon_auth.verification`);
  await db.execute(sql`insert into neon_auth.session (token, "userId") values ('sess-1', ${owner.id})`);
  await db.execute(sql`insert into neon_auth.verification (identifier, value, "expiresAt") values ('reset-password:live-token', ${owner.id}, now() + interval '1 hour')`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ctxFor = (path: string[]) => ({ params: Promise.resolve({ path }) });

describe("auth proxy route hardening", () => {
  it("blocks path traversal, backslashes, control chars, empty segments, and deep paths with 400", async () => {
    const badCases: Array<{ url: string; path: string[] }> = [
      { url: "https://app.test/api/auth/sign-in/email", path: ["..", "admin"] },
      { url: "https://app.test/api/auth/sign-in/email", path: ["sign-in", ".."] },
      { url: "https://app.test/api/auth/sign-in/email", path: ["sign-in", "%2e%2e"] },
      { url: "https://app.test/api/auth/sign-in/email", path: ["sign-in\\email"] },
      { url: "https://app.test/api/auth/sign-in/email", path: ["sign-in\x00email"] },
      { url: "https://app.test/api/auth/sign-in/email", path: ["sign-in", ""] },
      { url: "https://app.test/api/auth/sign-in/email", path: [] },
      { url: "https://app.test/api/auth/a/b/c/d/e", path: ["a", "b", "c", "d", "e"] },
      { url: "https://app.test/api/auth/%252e%252e/secret", path: ["%2e%2e", "secret"] },
      { url: "https://app.test/api/auth/%252e%252e/secret", path: ["sign-in", "email"] },
    ];

    for (const c of badCases) {
      const res = await authRoute.POST(new Request(c.url, { method: "POST" }), ctxFor(c.path));
      expect(res.status).toBe(400);
    }
    expect(holder.upstreamHandler).not.toHaveBeenCalled();
  });

  it("blocks reset-password and unknown/disallowed Better Auth paths with 404", async () => {
    const blocked: string[][] = [
      ["reset-password"],
      ["reset-password", "some-token"],
      ["admin", "list-users"],
      ["delete-user"],
      ["organization", "create"],
      ["unknown-endpoint"],
      ["callback", "google", "extra"],
    ];

    for (const path of blocked) {
      const res = await authRoute.POST(
        new Request(`https://app.test/api/auth/${path.join("/")}`, { method: "POST", body: "{}" }),
        ctxFor(path),
      );
      expect(res.status).toBe(404);
    }
    expect(holder.upstreamHandler).not.toHaveBeenCalled();
  });

  it("allows allowlisted endpoints including callback/* and forwards body cleanly", async () => {
    const getRes = await authRoute.GET(
      new Request("https://app.test/api/auth/get-session", { method: "GET" }),
      ctxFor(["get-session"]),
    );
    expect(getRes.status).toBe(200);

    const callbackRes = await authRoute.GET(
      new Request("https://app.test/api/auth/callback/google", { method: "GET" }),
      ctxFor(["callback", "google"]),
    );
    expect(callbackRes.status).toBe(200);

    const postRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.10" },
        body: JSON.stringify({ email: "a@example.com", password: "Password123!" }),
      }),
      ctxFor(["sign-in", "email"]),
    );
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toMatchObject({
      proxied: true,
      method: "POST",
      body: JSON.stringify({ email: "a@example.com", password: "Password123!" }),
    });
  });

  it("enforces the 64 KB body size limit on POST/PUT/PATCH via Content-Length and streamed bodies", async () => {
    const oversizedHeaderRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-length": String(65 * 1024), "content-type": "application/json" },
        body: "{}",
      }),
      ctxFor(["sign-in", "email"]),
    );
    expect(oversizedHeaderRes.status).toBe(413);

    const bigPayload = "x".repeat(64 * 1024 + 1);
    const streamedReq = new Request("https://app.test/api/auth/sign-in/email", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: bigPayload,
    });
    const oversizedBodyRes = await authRoute.PATCH(streamedReq, ctxFor(["sign-in", "email"]));
    expect(oversizedBodyRes.status).toBe(413);
    expect(holder.upstreamHandler).not.toHaveBeenCalled();
  });

  it("rate-limits sensitive POST auth endpoints per client IP and returns 429 with Retry-After", async () => {
    const ipA = "203.0.113.1";
    const ipB = "203.0.113.2";

    for (let i = 0; i < 10; i++) {
      const res = await authRoute.POST(
        new Request("https://app.test/api/auth/request-password-reset", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `${ipA}, 10.0.0.1` },
          body: JSON.stringify({ email: "a@example.com" }),
        }),
        ctxFor(["request-password-reset"]),
      );
      expect(res.status).toBe(200);
    }

    const blocked = await authRoute.POST(
      new Request("https://app.test/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ipA },
        body: JSON.stringify({ email: "a@example.com" }),
      }),
      ctxFor(["request-password-reset"]),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // Different client IP is not blocked.
    const otherIpRes = await authRoute.POST(
      new Request("https://app.test/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ipB },
        body: JSON.stringify({ email: "a@example.com" }),
      }),
      ctxFor(["request-password-reset"]),
    );
    expect(otherIpRes.status).toBe(200);
  });

  it("enforces Turnstile on sign-up/email only when TURNSTILE_SECRET_KEY is set", async () => {
    // Disabled when secret unset.
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const noSecretRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.20" },
        body: JSON.stringify({ email: "new@example.com", password: "Password123!", name: "New" }),
      }),
      ctxFor(["sign-up", "email"]),
    );
    expect(noSecretRes.status).toBe(200);

    // Enabled when secret set: missing token -> 400.
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret-key");
    const fetchMock = vi.fn(async () => Response.json({ success: false }));
    vi.stubGlobal("fetch", fetchMock);

    const missingTokenRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.21" },
        body: JSON.stringify({ email: "new@example.com", password: "Password123!", name: "New" }),
      }),
      ctxFor(["sign-up", "email"]),
    );
    expect(missingTokenRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    // Invalid token -> 400.
    const invalidTokenRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.22", "x-turnstile-token": "bad-tok" },
        body: JSON.stringify({ email: "new@example.com", password: "Password123!", name: "New" }),
      }),
      ctxFor(["sign-up", "email"]),
    );
    expect(invalidTokenRes.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Valid token -> 200 and header stripped before forwarding upstream.
    fetchMock.mockResolvedValueOnce(Response.json({ success: true }));
    const validTokenRes = await authRoute.POST(
      new Request("https://app.test/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.23", "x-turnstile-token": "good-tok" },
        body: JSON.stringify({ email: "new@example.com", password: "Password123!", name: "New" }),
      }),
      ctxFor(["sign-up", "email"]),
    );
    expect(validTokenRes.status).toBe(200);
    expect(await validTokenRes.json()).toMatchObject({ proxied: true, turnstileHeader: null });
  });
});

describe("verifyTurnstileToken", () => {
  it("passes an AbortSignal and returns a safe failure on network/timeout errors", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "turnstile-secret");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    const result = await verifyTurnstileToken("valid-token", "203.0.113.9", fetchMock as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, message: "Verification check could not be completed. Please try again." });
    expect(errSpy).toHaveBeenCalledTimes(1);
  });
});

describe("resetPasswordAction hardening", () => {
  it("rejects empty and oversized tokens before hitting the database or auth service", async () => {
    expect(await resetPasswordAction("", "Wrench-123?")).toEqual({ ok: false, code: "invalid-link" });
    expect(await resetPasswordAction("a".repeat(513), "Wrench-123?")).toEqual({ ok: false, code: "invalid-link" });
    expect(holder.resetPassword).not.toHaveBeenCalled();
  });

  it("rate-limits repeated reset attempts per IP before checking the token", async () => {
    holder.headers = new Headers({ "x-forwarded-for": "198.51.100.55" });
    for (let i = 0; i < 10; i++) {
      expect(await resetPasswordAction("nonexistent-token", "Wrench-123?")).toEqual({ ok: false, code: "invalid-link" });
    }
    // Even with a live token, the 11th attempt from the same IP is rate-limited before touching resetTokenOwner/auth.
    expect(await resetPasswordAction("live-token", "Wrench-123?")).toEqual({
      ok: false,
      code: "failed",
      message: "Too many tries. Wait a minute and try again.",
    });
    expect(holder.resetPassword).not.toHaveBeenCalled();
  });

  it("never leaks raw server exception text and logs structured error metadata", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    holder.headers = new Headers({ "x-forwarded-for": "198.51.100.56" });
    holder.resetPassword.mockRejectedValueOnce(new Error("ECONNREFUSED postgres://user:topsecret@internal-db:5432"));

    const res = await resetPasswordAction("live-token", "Wrench-123?");
    expect(res).toEqual({
      ok: false,
      code: "failed",
      message: "We couldn't update your password right now. Please try again.",
    });
    expect(JSON.stringify(res)).not.toContain("topsecret");
    expect(JSON.stringify(res)).not.toContain("ECONNREFUSED");
    expect(errSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(errSpy.mock.calls[0][0]));
    expect(logged).toMatchObject({ level: "error", event: "auth.reset_password_failed", errorName: "Error" });
    expect(JSON.stringify(logged)).not.toContain("topsecret");

    // Still maps known user-facing AuthApiError codes accurately.
    holder.resetPassword.mockRejectedValueOnce(new AuthApiError("Password too weak", 400, "weak_password"));
    expect(await resetPasswordAction("live-token", "Wrench-123?")).toEqual({
      ok: false,
      code: "failed",
      message: "Use 8 to 128 characters.",
    });
  });
});

describe("verifyPassword timeout handling", () => {
  it("attaches an AbortSignal timeout and reports timeout aborts as unavailable", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    const result = await verifyPassword(
      {
        baseUrl: "https://auth.example.test",
        origin: "https://app.example.test",
        userId: "u1",
        email: "a@example.com",
        password: "Password-123!",
      },
      fetchMock as unknown as typeof fetch,
    );
    expect(result).toEqual({ ok: false, reason: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("admin authorization hardening", () => {
  const FORBIDDEN = { ok: false, code: "forbidden", message: "You don't have access to that." };

  it("prevents a support admin from pausing a super admin's fleet", async () => {
    expect(await setFleetStatus(db, supportAdmin.id, { fleetId: superFleetId, status: "inactive" })).toEqual(FORBIDDEN);
    const [row] = await db.select({ status: schema.fleets.status }).from(schema.fleets).where(eq(schema.fleets.id, superFleetId));
    expect(row.status).toBe("active");
  });

  it("rejects closed-account admins in setFleetStatus and managingAdmins", async () => {
    expect(await closeAccount(db, supportAdmin.id)).toEqual({ ok: true });
    expect(await setFleetStatus(db, supportAdmin.id, { fleetId: ownerFleetId, status: "inactive" })).toEqual(FORBIDDEN);

    expect(await closeAccount(db, superAdmin.id)).toEqual({ ok: true });
    expect(await setFleetStatus(db, superAdmin.id, { fleetId: ownerFleetId, status: "inactive" })).toEqual(FORBIDDEN);
    expect(await addPlatformAdmin(db, superAdmin.id, { email: owner.email, role: "support" })).toEqual(FORBIDDEN);
    expect(await setPlatformAdminRole(db, superAdmin.id, { userId: supportAdmin.id, role: "super" })).toEqual(FORBIDDEN);
    expect(await removePlatformAdmin(db, superAdmin.id, { userId: supportAdmin.id })).toEqual(FORBIDDEN);
  });

  it("rejects invalid UUID fleetIds cleanly without database errors", async () => {
    for (const badId of ["not-a-uuid", "", "12345", "'; drop table fleets; --"]) {
      expect(await setFleetStatus(db, superAdmin.id, { fleetId: badId, status: "inactive" })).toEqual({
        ok: false,
        code: "not-found",
        message: "That fleet wasn't found.",
      });
    }
  });

  it("blocks an admin whose own fleet is inactive in requireAdmin while allowing an admin with no fleet row", async () => {
    // Super admin pauses support admin's fleet.
    expect(await setFleetStatus(db, superAdmin.id, { fleetId: supportFleetId, status: "inactive" })).toEqual({ ok: true });
    holder.user = supportAdmin;
    await expect(requireAdmin("viewAccounts")).rejects.toMatchObject({
      digest: expect.stringContaining("/account-paused"),
    });

    // An admin who has never created a fleet row is still allowed.
    holder.user = fleetlessAdmin;
    expect(await requireAdmin("viewAccounts")).toEqual({
      userId: fleetlessAdmin.id,
      email: fleetlessAdmin.email,
      role: "super",
    });
  });
});

describe("checkRateLimit", () => {
  it("atomically counts within a window, rejects once exceeded, isolates keys, and resets expired windows", async () => {
    const rule = { bucket: "test-bucket", subject: "subj-1", limit: 3, windowSeconds: 60 };
    expect(await checkRateLimit(db, rule)).toEqual({ ok: true, count: 1, remaining: 2 });
    expect(await checkRateLimit(db, rule)).toEqual({ ok: true, count: 2, remaining: 1 });
    expect(await checkRateLimit(db, rule)).toEqual({ ok: true, count: 3, remaining: 0 });

    const rejected = await checkRateLimit(db, rule);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(rejected.retryAfterSeconds).toBeLessThanOrEqual(60);
    }

    // Separate subject is unaffected.
    expect(await checkRateLimit(db, { ...rule, subject: "subj-2" })).toEqual({ ok: true, count: 1, remaining: 2 });

    // Backdating window_start past windowSeconds resets the counter inline.
    await db.execute(sql`update rate_limits set window_start = now() - interval '65 seconds' where key = 'test-bucket:subj-1'`);
    expect(await checkRateLimit(db, rule)).toEqual({ ok: true, count: 1, remaining: 2 });

    // Stale rows are purged by purgeStaleRateLimits.
    await db.execute(sql`update rate_limits set window_start = now() - interval '25 hours' where key = 'test-bucket:subj-2'`);
    expect(await purgeStaleRateLimits(db, 24)).toBe(1);
  });
});

describe("next.config.ts security headers", () => {
  it("sets global security headers and overrides Referrer-Policy on /auth/reset-password", async () => {
    const headerGroups = await nextConfig.headers?.();
    expect(headerGroups).toBeDefined();

    const globalGroup = headerGroups!.find((g) => g.source === "/(.*)");
    expect(globalGroup).toBeDefined();
    const globalMap = Object.fromEntries(globalGroup!.headers.map((h) => [h.key, h.value]));
    expect(globalMap["X-Content-Type-Options"]).toBe("nosniff");
    expect(globalMap["X-Frame-Options"]).toBe("DENY");
    expect(globalMap["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(globalMap["Permissions-Policy"]).toBe("camera=(self), microphone=(), geolocation=(), payment=()");
    expect(globalMap["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(globalMap["Content-Security-Policy"]).toContain("object-src 'none'");
    expect(globalMap["Content-Security-Policy"]).toContain("https://challenges.cloudflare.com");

    const resetGroup = headerGroups!.find((g) => g.source === "/auth/reset-password");
    expect(resetGroup).toBeDefined();
    expect(resetGroup!.headers).toContainEqual({ key: "Referrer-Policy", value: "no-referrer" });
  });
});
