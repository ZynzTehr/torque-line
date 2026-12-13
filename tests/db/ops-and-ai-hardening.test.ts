import Anthropic from "@anthropic-ai/sdk";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as schema from "@/db/schema";
import { onRequestError } from "@/instrumentation";
import { GET as healthGet } from "@/app/api/health/route";
import { consumeAiRequest, dayInTimezone, refundAiRequest } from "@/server/aiQuota";
import { saveAttachment } from "@/server/attachmentsStore";
import {
  appendTurn,
  createSession,
  getSession,
  listSessions,
  markCause,
  replaceCauses,
  resolveSession,
  saveDiagnosisExchange,
  selectReplayTurns,
} from "@/server/diagnosticsStore";
import { exportFleet, type ExportSummary } from "@/server/exportStore";
import { guarded, UNEXPECTED } from "@/server/guarded";
import { purgeDueAccounts } from "@/server/accountPurge";
import { scheduleAccountDeletion } from "@/server/accountStore";
import { resolveFleetForUser, type FleetUser } from "@/server/fleetStore";
import { memoryObjectStore, type ObjectStore } from "@/server/objectStore";
import { createTestDb, seedFleet, type TestDb } from "../helpers/testDb";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  user: null as FleetUser | null,
  store: null as ObjectStore | null,
  transportOverride: undefined as undefined | null | { parse: (...args: unknown[]) => Promise<unknown> },
}));

vi.mock("@/db", () => ({ getDb: () => holder.db }));
vi.mock("@/lib/auth/server", () => ({ getSessionUser: async () => holder.user, LOGIN_URL: "/auth/sign-in" }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/server/objectStore", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/objectStore")>();
  return { ...mod, neonObjectStore: async () => holder.store! };
});
vi.mock("@/ai/structured", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/ai/structured")>();
  return {
    ...mod,
    anthropicTransport: () =>
      holder.transportOverride !== undefined ? (holder.transportOverride as never) : mod.anthropicTransport(),
  };
});

const { askStructured } = await import("@/ai/structured");
const { GET: cronPurgeGet } = await import("@/app/api/cron/purge-accounts/route");
const { GET: exportGet } = await import("@/app/api/export/route");
const { GET: attachmentGet } = await import("@/app/api/attachments/[id]/route");
const {
  acceptIntervalsAction,
  lookupIntervalsAction,
  markCauseAction,
  refineDiagnosisAction,
  resolveDiagnosisAction,
  startDiagnosisAction,
} = await import("@/app/(app)/ai-actions");

let db: TestDb;
let close: () => Promise<void>;

const rowsOf = <T>(result: unknown) => (result as { rows: T[] }).rows;
const person = (n: number, name: string, extra: Partial<FleetUser> = {}): FleetUser => ({
  id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
  email: `${name.toLowerCase()}@example.com`,
  name,
  emailVerified: true,
  ...extra,
});
const makeCause = (name: string) => ({
  name,
  likelihood: "high" as const,
  why: "Symptom matches",
  how_to_check: "Inspect component",
  cost_tier: "low" as const,
  safety_critical: false,
  needs_shop: false,
  tried: false,
});

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  holder.db = db;
  holder.store = memoryObjectStore();

  // Create minimal neon_auth schema for account purge tests.
  await db.execute(sql`create schema neon_auth`);
  await db.execute(sql`create table neon_auth."user" (id uuid primary key, email text not null, name text)`);
  await db.execute(sql`create table neon_auth.session (id uuid primary key default gen_random_uuid(), token text not null,
    "userId" uuid not null references neon_auth."user"(id) on delete cascade, "expiresAt" timestamptz not null default now() + interval '7 days',
    "impersonatedBy" text)`);
  await db.execute(sql`create table neon_auth.account (id uuid primary key default gen_random_uuid(),
    "userId" uuid not null references neon_auth."user"(id) on delete cascade, password text)`);
  await db.execute(sql`create table neon_auth.verification (id uuid primary key default gen_random_uuid(), identifier text not null,
    value text not null, "expiresAt" timestamptz not null default now() + interval '1 hour')`);
  await db.execute(sql`create table neon_auth.organization (id uuid primary key default gen_random_uuid(), name text not null)`);
  await db.execute(sql`create table neon_auth.invitation (id uuid primary key default gen_random_uuid(),
    "organizationId" uuid not null references neon_auth.organization(id) on delete cascade, email text not null,
    "inviterId" uuid not null references neon_auth."user"(id) on delete cascade)`);
});

afterEach(() => {
  vi.restoreAllMocks();
  holder.transportOverride = undefined;
  delete process.env.AI_MODEL;
  delete process.env.AI_READ_MODEL;
  delete process.env.AI_FALLBACK_BETA;
  delete process.env.AI_GLOBAL_DAILY_LIMIT;
  delete process.env.REQUIRE_VERIFIED_EMAIL_FOR_AI;
  delete process.env.CRON_SECRET;
});

afterAll(() => close());

async function signUpAuthUser(who: FleetUser) {
  await db.execute(sql`insert into neon_auth."user" (id, email, name) values (${who.id}::uuid, ${who.email}, ${who.name})`);
  await db.execute(sql`insert into neon_auth.session (token, "userId") values (${`tok-${who.id}`}, ${who.id}::uuid)`);
  await db.execute(sql`insert into neon_auth.account ("userId", password) values (${who.id}::uuid, 'salt:hash')`);
  return resolveFleetForUser(db, who);
}

describe("observability, health, and structured error logging", () => {
  it("GET /api/health returns 200 ok with Cache-Control: no-store and ISO timestamp", async () => {
    const res = await healthGet();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { status: string; ts: string };
    expect(body.status).toBe("ok");
    expect(Number.isNaN(Date.parse(body.ts))).toBe(false);
  });

  it("instrumentation onRequestError logs structured metadata and strips query params/PII", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const cause = Object.assign(new Error("duplicate key secret-value"), { name: "DatabaseError", code: "23505" });
    const err = Object.assign(new Error("Failed query"), { digest: "DIGEST-123", cause });

    onRequestError(
      err,
      { path: "/auth/reset-password?token=super-secret-token", method: "GET", headers: {} },
      {
        routerKind: "App Router",
        routePath: "/auth/reset-password",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      },
    );

    expect(spy).toHaveBeenCalledTimes(1);
    const raw = String(spy.mock.calls[0][0]);
    expect(raw).not.toContain("super-secret-token");
    expect(raw).not.toContain("secret-value");
    const logged = JSON.parse(raw) as Record<string, unknown>;
    expect(logged).toMatchObject({
      level: "error",
      event: "next.request.error",
      path: "/auth/reset-password",
      method: "GET",
      routePath: "/auth/reset-password",
      routeType: "render",
      digest: "DIGEST-123",
      errorName: "Error",
      causeName: "DatabaseError",
      causeCode: "23505",
    });
  });

  it("guarded logs structured action.error preserving Drizzle Postgres causeCode without leaking messages", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const pgErr = Object.assign(new Error("postgres://user:pass@host/db"), { name: "PostgresError", code: "23503" });
    const drizzleErr = Object.assign(new Error("Failed query: insert into secret"), { name: "DrizzleQueryError", cause: pgErr });

    const res = await guarded("logServiceAction", async () => {
      throw drizzleErr;
    });

    expect(res).toEqual(UNEXPECTED);
    expect(spy).toHaveBeenCalledTimes(1);
    const raw = String(spy.mock.calls[0][0]);
    expect(raw).not.toContain("pass@host");
    expect(raw).not.toContain("insert into secret");
    expect(JSON.parse(raw)).toMatchObject({
      level: "error",
      event: "action.error",
      action: "logServiceAction",
      errorName: "DrizzleQueryError",
      causeName: "PostgresError",
      causeCode: "23503",
    });
  });
});

describe("AI structured client env overrides and structured logging", () => {
  it("resolves AI_MODEL, AI_READ_MODEL, and AI_FALLBACK_BETA at runtime and logs API/truncation failures safely", async () => {
    process.env.AI_MODEL = "claude-opus-override";
    process.env.AI_READ_MODEL = "claude-haiku-override";
    process.env.AI_FALLBACK_BETA = "custom-fallback-beta";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const calls: Record<string, unknown>[] = [];
    const headers = new Headers({ "request-id": "req_abc123" });
    const apiError = new Anthropic.APIError(529, { type: "error", message: "SENSITIVE PROMPT ECHO" }, "overloaded", headers, "overloaded_error");
    const t = {
      parse: vi.fn(async (params: Record<string, unknown>) => {
        calls.push(params);
        if (calls.length === 1) {
          return { stop_reason: "max_tokens", parsed_output: null, model: String(params.model) };
        }
        throw apiError;
      }),
    };

    const res = await askStructured(t, {
      schema: z.object({ ok: z.boolean() }),
      model: "claude-haiku-5-5",
      system: "sys",
      content: [{ type: "text", text: "TOP SECRET USER PAYLOAD" }],
      effort: "low",
    });

    expect(res).toEqual({ ok: false, code: "unavailable" });
    expect(calls[0]).toMatchObject({ model: "claude-haiku-override" });
    expect(calls[0]).not.toHaveProperty("betas");
    expect(calls[1]).toMatchObject({ model: "claude-opus-override", betas: ["custom-fallback-beta"], fallbacks: "default" });

    const logs = spy.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ event: "ai.request.failed", model: "claude-haiku-override", code: "unreadable", stopReason: "max_tokens" });
    expect(logs[1]).toMatchObject({
      event: "ai.request.failed",
      model: "claude-opus-override",
      status: 529,
      type: "overloaded_error",
      requestId: "req_abc123",
    });
    const combined = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(combined).not.toContain("SENSITIVE PROMPT ECHO");
    expect(combined).not.toContain("TOP SECRET USER PAYLOAD");
  });
});

describe("AI quota: global ceiling, rollback, timezone day, and refund", () => {
  it("enforces global ceiling across fleets and rolls back per-fleet increment on global denial", async () => {
    const f1 = await seedFleet(db, { userId: "quota-f1" });
    const f2 = await seedFleet(db, { userId: "quota-f2" });
    await db.update(schema.fleets).set({ aiDailyLimit: 5 }).where(eq(schema.fleets.id, f1.fleetId));
    await db.update(schema.fleets).set({ aiDailyLimit: 5 }).where(eq(schema.fleets.id, f2.fleetId));
    const day = "2026-11-01";

    expect(await consumeAiRequest(db, f1.fleetId, day, { globalLimit: 2 })).toEqual({ ok: true, used: 1 });
    expect(await consumeAiRequest(db, f2.fleetId, day, { globalLimit: 2 })).toEqual({ ok: true, used: 1 });

    // 3rd request hits the global cap (2), NOT f2's fleet cap (5) — and f2's ai_usage must stay at 1.
    expect(await consumeAiRequest(db, f2.fleetId, day, { globalLimit: 2 })).toEqual({
      ok: false,
      code: "quota",
      limit: 2,
      scope: "global",
    });

    const [f2Usage] = await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, f2.fleetId));
    expect(f2Usage.requests).toBe(1);
    const [globalUsage] = await db.select().from(schema.aiGlobalUsage).where(eq(schema.aiGlobalUsage.day, day));
    expect(globalUsage.requests).toBe(2);
  });

  it("computes calendar day in fleet timezone and falls back to UTC on invalid timezone", () => {
    const utcAfterMidnight = new Date("2026-10-27T02:00:00Z"); // 21:00 previous day in Chicago (CDT)
    expect(dayInTimezone("America/Chicago", utcAfterMidnight)).toBe("2026-10-26");
    expect(dayInTimezone("UTC", utcAfterMidnight)).toBe("2026-10-27");
    expect(dayInTimezone("Not/A_Real_Zone", utcAfterMidnight)).toBe("2026-10-27");
  });

  it("refundAiRequest decrements fleet and global counters cleanly without going below zero", async () => {
    const f1 = await seedFleet(db, { userId: "refund-f1" });
    const f2 = await seedFleet(db, { userId: "refund-f2" });
    await db.update(schema.fleets).set({ aiDailyLimit: 1 }).where(eq(schema.fleets.id, f1.fleetId));
    const day = "2026-11-02";

    expect(await consumeAiRequest(db, f1.fleetId, day, { globalLimit: 10 })).toEqual({ ok: true, used: 1 });
    expect(await consumeAiRequest(db, f1.fleetId, day, { globalLimit: 10 })).toEqual({
      ok: false,
      code: "quota",
      limit: 1,
      scope: "fleet",
    });

    // Refunding an unrelated fleet with 0 usage must NOT affect global count.
    await refundAiRequest(db, f2.fleetId, day);
    const [globalBefore] = await db.select().from(schema.aiGlobalUsage).where(eq(schema.aiGlobalUsage.day, day));
    expect(globalBefore.requests).toBe(1);

    // Refunding f1 restores both f1 and global capacity.
    await refundAiRequest(db, f1.fleetId, day);
    const [globalAfter] = await db.select().from(schema.aiGlobalUsage).where(eq(schema.aiGlobalUsage.day, day));
    expect(globalAfter.requests).toBe(0);
    expect(await consumeAiRequest(db, f1.fleetId, day, { globalLimit: 10 })).toEqual({ ok: true, used: 1 });

    // Double refund clamps at 0.
    await refundAiRequest(db, f1.fleetId, day);
    await refundAiRequest(db, f1.fleetId, day);
    const [f1After] = await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, f1.fleetId));
    expect(f1After.requests).toBe(0);
  });
});

describe("diagnostics hardening: atomic exchange, locks, resolved guard, pagination, and replay cap", () => {
  it("saveDiagnosisExchange writes turns + causes atomically and serializes concurrent calls", async () => {
    const f = await seedFleet(db, { userId: "diag-hardening" });
    const created = await createSession(db, { fleetId: f.fleetId, userId: "diag-hardening" }, {
      equipmentId: f.equipmentId,
      symptom: "Rough idle",
    });
    if (!created.ok) throw new Error(created.message);

    const [r1, r2] = await Promise.all([
      saveDiagnosisExchange(db, f.fleetId, created.session.id, {
        userContent: [{ type: "text", text: "u1" }],
        assistantContent: [{ type: "text", text: "a1" }],
        causes: [makeCause("Injector")],
      }),
      saveDiagnosisExchange(db, f.fleetId, created.session.id, {
        userContent: [{ type: "text", text: "u2" }],
        assistantContent: [{ type: "text", text: "a2" }],
        causes: [makeCause("Fuel filter")],
      }),
    ]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });

    const view = await getSession(db, f.fleetId, created.session.id);
    expect(view!.turns.map((t) => t.seq)).toEqual([1, 2, 3, 4]);
    expect(view!.causes).toHaveLength(1);
  });

  it("refuses markCause, replaceCauses, appendTurn, and saveDiagnosisExchange after session is resolved", async () => {
    const f = await seedFleet(db, { userId: "diag-resolved" });
    const created = await createSession(db, { fleetId: f.fleetId, userId: "diag-resolved" }, {
      equipmentId: f.equipmentId,
      symptom: "Air leak",
    });
    if (!created.ok) throw new Error(created.message);

    await saveDiagnosisExchange(db, f.fleetId, created.session.id, {
      userContent: [{ type: "text", text: "initial" }],
      assistantContent: [{ type: "text", text: "reply" }],
      causes: [makeCause("Cracked gladhand seal")],
    });
    const before = await getSession(db, f.fleetId, created.session.id);
    const causeId = before!.causes[0].id;

    expect(await resolveSession(db, f.fleetId, created.session.id, "Replaced seal")).toEqual({ ok: true });

    const expected = { ok: false, code: "invalid", message: "This diagnosis is already marked fixed." };
    expect(await markCause(db, f.fleetId, causeId, "tried")).toEqual(expected);
    expect(await replaceCauses(db, f.fleetId, created.session.id, [makeCause("Other")])).toEqual(expected);
    expect(await appendTurn(db, f.fleetId, created.session.id, "user", [{ type: "text", text: "late" }])).toEqual(expected);
    expect(
      await saveDiagnosisExchange(db, f.fleetId, created.session.id, {
        userContent: [{ type: "text", text: "late" }],
        assistantContent: [{ type: "text", text: "late" }],
        causes: [makeCause("Other")],
      }),
    ).toEqual(expected);

    const after = await getSession(db, f.fleetId, created.session.id);
    expect(after!.turns).toHaveLength(2);
    expect(after!.causes[0].tried).toBe(false);
  });

  it("supports offset pagination in listSessions", async () => {
    const f = await seedFleet(db, { userId: "diag-page" });
    for (let i = 1; i <= 5; i++) {
      const s = await createSession(db, { fleetId: f.fleetId, userId: "diag-page" }, {
        equipmentId: f.equipmentId,
        symptom: `Symptom ${i}`,
      });
      if (!s.ok) throw new Error(s.message);
      await db
        .update(schema.diagnosticSessions)
        .set({ createdAt: new Date(Date.UTC(2026, 9, i)) })
        .where(eq(schema.diagnosticSessions.id, s.session.id));
    }

    const page1 = await listSessions(db, f.fleetId, 2, 0);
    const page2 = await listSessions(db, f.fleetId, 2, 2);
    const page3 = await listSessions(db, f.fleetId, 2, 4);
    expect(page1.map((s) => s.symptom)).toEqual(["Symptom 5", "Symptom 4"]);
    expect(page2.map((s) => s.symptom)).toEqual(["Symptom 3", "Symptom 2"]);
    expect(page3.map((s) => s.symptom)).toEqual(["Symptom 1"]);
  });

  it("selectReplayTurns caps replayed history to opening pair + last 10 turns (12 max)", () => {
    const turns = Array.from({ length: 16 }, (_, idx) => ({
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      seq: idx + 1,
    }));
    const capped = selectReplayTurns(turns);
    expect(capped).toHaveLength(12);
    expect(capped.map((t) => t.seq)).toEqual([1, 2, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(capped.map((t) => t.role)).toEqual([
      "user", "assistant", "user", "assistant", "user", "assistant",
      "user", "assistant", "user", "assistant", "user", "assistant",
    ]);

    const short = turns.slice(0, 10);
    expect(selectReplayTurns(short)).toEqual(short);
  });
});

describe("AI actions: verified-email gate, transport-before-spend, zero-quota non-spam, and runtime validation", () => {
  it("gates unverified users when REQUIRE_VERIFIED_EMAIL_FOR_AI=true without consuming quota", async () => {
    process.env.REQUIRE_VERIFIED_EMAIL_FOR_AI = "true";
    const unverified = person(101, "Unverified", { emailVerified: false });
    const fleet = await resolveFleetForUser(db, unverified);
    const [truck] = await db.insert(schema.equipment).values({
      fleetId: fleet.fleetId, unitNumber: "U-1", normalizedUnitNumber: "U-1", type: "tractor",
    }).returning();
    holder.user = unverified;
    holder.transportOverride = { parse: vi.fn() };

    const res = await lookupIntervalsAction(truck.id);
    expect(res).toMatchObject({ ok: false, manual: true });
    expect("message" in res ? res.message : "").toMatch(/verify your email/i);
    expect(await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, fleet.fleetId))).toEqual([]);
  });

  it("checks anthropicTransport before consuming quota and does not create sessions/uploads at 0 quota", async () => {
    const owner = person(102, "ZeroQuota");
    const fleet = await resolveFleetForUser(db, owner);
    const [truck] = await db.insert(schema.equipment).values({
      fleetId: fleet.fleetId, unitNumber: "Z-1", normalizedUnitNumber: "Z-1", type: "tractor",
    }).returning();
    holder.user = owner;
    const store = memoryObjectStore();
    holder.store = store;

    // 1. Missing transport returns not-configured and consumes 0 quota + creates 0 sessions.
    holder.transportOverride = null;
    const form1 = new FormData();
    form1.set("equipmentId", truck.id);
    form1.set("symptom", "Knocking sound");
    form1.append("photos", new File([JPEG_BYTES], "photo.jpg", { type: "image/jpeg" }));
    expect(await startDiagnosisAction(form1)).toMatchObject({ ok: false, manual: true });
    expect(await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, fleet.fleetId))).toEqual([]);
    expect(await db.select().from(schema.diagnosticSessions).where(eq(schema.diagnosticSessions.fleetId, fleet.fleetId))).toEqual([]);
    expect(store.keys()).toEqual([]);

    // 2. Fleet with 0 daily limit creates 0 diagnostic_sessions and uploads 0 photos.
    await db.update(schema.fleets).set({ aiDailyLimit: 0 }).where(eq(schema.fleets.id, fleet.fleetId));
    holder.transportOverride = { parse: vi.fn() };
    const form2 = new FormData();
    form2.set("equipmentId", truck.id);
    form2.set("symptom", "Knocking sound");
    form2.append("photos", new File([JPEG_BYTES], "photo.jpg", { type: "image/jpeg" }));
    expect(await startDiagnosisAction(form2)).toMatchObject({ ok: false, manual: true });
    expect(await db.select().from(schema.diagnosticSessions).where(eq(schema.diagnosticSessions.fleetId, fleet.fleetId))).toEqual([]);
    expect(store.keys()).toEqual([]);

    // 3. Unavailable model call refunds the consumed quota unit.
    await db.update(schema.fleets).set({ aiDailyLimit: 1 }).where(eq(schema.fleets.id, fleet.fleetId));
    vi.spyOn(console, "error").mockImplementation(() => {});
    holder.transportOverride = { parse: async () => { throw new Error("network down"); } };
    expect(await lookupIntervalsAction(truck.id)).toMatchObject({ ok: false, manual: true });
    const [usage] = await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, fleet.fleetId));
    expect(usage.requests).toBe(0);
  });

  it("blocks refineDiagnosisAction on resolved sessions before spending quota and validates action arg types", async () => {
    const owner = person(103, "RefineGuard");
    const fleet = await resolveFleetForUser(db, owner);
    const [truck] = await db.insert(schema.equipment).values({
      fleetId: fleet.fleetId, unitNumber: "R-1", normalizedUnitNumber: "R-1", type: "tractor",
    }).returning();
    const created = await createSession(db, { fleetId: fleet.fleetId, userId: owner.id }, {
      equipmentId: truck.id,
      symptom: "Coolant leak",
    });
    if (!created.ok) throw new Error(created.message);
    await resolveSession(db, fleet.fleetId, created.session.id, "Fixed hose clamp");

    holder.user = owner;
    holder.transportOverride = { parse: vi.fn() };

    expect(await refineDiagnosisAction(created.session.id, "Still checking")).toEqual({
      ok: false,
      message: "This diagnosis is already marked fixed.",
    });
    expect(await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.fleetId, fleet.fleetId))).toEqual([]);

    // Runtime type validation catches malformed client payloads cleanly.
    expect(await refineDiagnosisAction(null as unknown as string, "note")).toMatchObject({ ok: false });
    expect(await markCauseAction("id", "invalid-status" as unknown as "open")).toMatchObject({ ok: false, code: "invalid" });
    expect(await resolveDiagnosisAction("id", 123 as unknown as string)).toMatchObject({ ok: false, code: "invalid" });
    expect(await acceptIntervalsAction("id", "not-an-array" as unknown as [])).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("attachments magic-byte verification and GET /api/attachments/[id]", () => {
  it("rejects spoofed MIME types and normalizes contentType to sniffed image headers", async () => {
    const f = await seedFleet(db, { userId: "magic-bytes" });
    const store = memoryObjectStore();
    const actor = { fleetId: f.fleetId, userId: "magic-bytes" };
    const [rec] = await db.insert(schema.serviceRecords).values({
      fleetId: f.fleetId, equipmentId: f.equipmentId, date: "2026-10-10", serviceType: "PM-A", createdBy: "magic-bytes",
    }).returning();

    // HTML/JS bytes claiming image/jpeg -> rejected, nothing stored.
    const spoofed = await saveAttachment(db, store, actor, {
      kind: "service_receipt",
      parentId: rec.id,
      bytes: new TextEncoder().encode("<script>alert(1)</script>"),
      contentType: "image/jpeg",
    });
    expect(spoofed).toEqual({
      ok: false,
      code: "invalid",
      message: "Only JPEG, PNG, WebP, and GIF images can be attached.",
    });
    expect(store.keys()).toEqual([]);

    // PNG bytes claiming image/jpeg -> accepted and normalized to image/png with .png key.
    const normalized = await saveAttachment(db, store, actor, {
      kind: "service_receipt",
      parentId: rec.id,
      bytes: PNG_BYTES,
      contentType: "image/jpeg",
    });
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(normalized.attachment.contentType).toBe("image/png");
    expect(normalized.attachment.storageKey.endsWith(".png")).toBe(true);

    // GIF and WebP magic bytes are accepted too.
    expect(await saveAttachment(db, store, actor, { kind: "service_receipt", parentId: rec.id, bytes: GIF_BYTES, contentType: "image/gif" })).toMatchObject({ ok: true });
    expect(await saveAttachment(db, store, actor, { kind: "service_receipt", parentId: rec.id, bytes: WEBP_BYTES, contentType: "image/webp" })).toMatchObject({ ok: true });
  });

  it("GET /api/attachments/[id] sets immutable private cache headers and returns 500 on storage failure", async () => {
    const owner = person(104, "AttachRoute");
    const fleet = await resolveFleetForUser(db, owner);
    const [truck] = await db.insert(schema.equipment).values({
      fleetId: fleet.fleetId, unitNumber: "A-1", normalizedUnitNumber: "A-1", type: "tractor",
    }).returning();
    const store = memoryObjectStore();
    const saved = await saveAttachment(db, store, { fleetId: fleet.fleetId, userId: owner.id }, {
      kind: "unit_photo",
      parentId: truck.id,
      bytes: JPEG_BYTES,
      contentType: "image/jpeg",
    });
    if (!saved.ok) throw new Error(saved.message);

    holder.user = owner;
    holder.store = store;
    const okRes = await attachmentGet(new Request("http://localhost/api/attachments/" + saved.attachment.id), {
      params: Promise.resolve({ id: saved.attachment.id }),
    } as never);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, max-age=300, immutable");
    expect(new Uint8Array(await okRes.arrayBuffer())).toEqual(JPEG_BYTES);

    vi.spyOn(console, "error").mockImplementation(() => {});
    holder.store = { ...store, get: async () => { throw new Error("s3 down"); } };
    const errRes = await attachmentGet(new Request("http://localhost/api/attachments/" + saved.attachment.id), {
      params: Promise.resolve({ id: saved.attachment.id }),
    } as never);
    expect(errRes.status).toBe(500);
  });
});

describe("account purge dead-letter queue, retry, verification matching, and cron route", () => {
  it("records failed deletes in purge_failed_objects, returns 500 from cron on filesLeft > 0, and retries cleanly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    process.env.CRON_SECRET = "super-secret-cron-token";

    // Unauthorized and wrong-length tokens both return 401.
    expect((await cronPurgeGet(new Request("http://localhost/api/cron/purge-accounts"))).status).toBe(401);
    expect(
      (await cronPurgeGet(new Request("http://localhost/api/cron/purge-accounts", { headers: { authorization: "Bearer short" } }))).status,
    ).toBe(401);

    const doomed = person(201, "Deedee");
    const bystander = person(202, "MyDeedee");
    const { fleetId } = await signUpAuthUser(doomed);
    await signUpAuthUser(bystander);

    // Verification rows: exact + OTP patterns for doomed, plus suffix-collision email for bystander.
    await db.execute(sql`insert into neon_auth.verification (identifier, value) values
      (${`email-verification-otp-${doomed.email}`}, 'h1'),
      (${`change-email-otp-${doomed.email}-new@example.org`}, 'h2'),
      (${doomed.email.toUpperCase()}, 'h3'),
      (${`email-verification-otp-${bystander.email}`}, 'keep-me')`);

    // Seed an expired rate_limits row so cron also verifies stale rate-limit cleanup.
    await db.execute(sql`insert into rate_limits (key, window_start, count) values ('stale:key', now() - interval '48 hours', 5)`);

    const backing = memoryObjectStore();
    const okKey = `fleets/${fleetId}/unit_photo/ok.jpg`;
    const stuckKey = `fleets/${fleetId}/unit_photo/stuck.jpg`;
    await backing.put(okKey, JPEG_BYTES, "image/jpeg");
    await backing.put(stuckKey, JPEG_BYTES, "image/jpeg");

    await scheduleAccountDeletion(db, doomed.id);
    await db.update(schema.accountStates).set({ purgeAfter: sql`now() - interval '1 minute'` }).where(eq(schema.accountStates.userId, doomed.id));

    // Run 1: stuckKey fails to delete -> cron returns HTTP 500 and queues stuckKey in purge_failed_objects.
    let failStuck = true;
    holder.store = {
      ...backing,
      async delete(key) {
        if (failStuck && key === stuckKey) throw new Error("transient S3 503");
        await backing.delete(key);
      },
    };
    const run1 = await cronPurgeGet(
      new Request("http://localhost/api/cron/purge-accounts", {
        headers: { authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(run1.status).toBe(500);
    expect(await run1.json()).toEqual({ purged: 1, failed: 0, filesDeleted: 1, filesLeft: 1 });

    // Bystander's verification row survived; doomed's rows were deleted; stale rate_limit was purged.
    const remainingVerifications = rowsOf<{ identifier: string }>(
      await db.execute(sql`select identifier from neon_auth.verification order by identifier`),
    );
    expect(remainingVerifications).toEqual([{ identifier: `email-verification-otp-${bystander.email}` }]);
    expect(await db.select().from(schema.rateLimits).where(eq(schema.rateLimits.key, "stale:key"))).toEqual([]);

    const deadLetters = await db.select().from(schema.purgeFailedObjects);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({ storageKey: stuckKey, attempts: 1 });

    // Run 2 (still failing): attempts increments to 2 and cron still returns 500.
    const run2 = await cronPurgeGet(
      new Request("http://localhost/api/cron/purge-accounts", {
        headers: { authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(run2.status).toBe(500);
    const deadLettersAfterFail = await db.select().from(schema.purgeFailedObjects);
    expect(deadLettersAfterFail[0].attempts).toBe(2);

    // Run 3 (storage recovers): cron deletes stuckKey, clears purge_failed_objects, returns 200.
    failStuck = false;
    const run3 = await cronPurgeGet(
      new Request("http://localhost/api/cron/purge-accounts", {
        headers: { authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(run3.status).toBe(200);
    expect(await run3.json()).toEqual({ purged: 0, failed: 0, filesDeleted: 1, filesLeft: 0 });
    expect(await db.select().from(schema.purgeFailedObjects)).toEqual([]);
    expect(backing.keys()).toEqual([]);
  });

  it("queues a prefix marker when deletePrefix throws during listing and retries it on the next run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const doomed = person(205, "PrefixFail");
    const { fleetId } = await signUpAuthUser(doomed);
    const backing = memoryObjectStore();
    const key = `fleets/${fleetId}/unit_photo/p1.jpg`;
    await backing.put(key, JPEG_BYTES, "image/jpeg");
    await scheduleAccountDeletion(db, doomed.id);
    await db.update(schema.accountStates).set({ purgeAfter: sql`now() - interval '1 minute'` }).where(eq(schema.accountStates.userId, doomed.id));

    let listShouldThrow = true;
    const store: ObjectStore = {
      ...backing,
      async deletePrefix(prefix) {
        if (listShouldThrow) throw new Error("listObjects timed out");
        return backing.deletePrefix(prefix);
      },
    };

    const run1 = await purgeDueAccounts(db, store);
    expect(run1).toEqual({ purged: 1, failed: 0, filesDeleted: 0, filesLeft: 1 });
    const queued = await db.select().from(schema.purgeFailedObjects);
    expect(queued).toHaveLength(1);
    expect(queued[0].storageKey).toBe(`prefix:fleets/${fleetId}/`);

    listShouldThrow = false;
    const run2 = await purgeDueAccounts(db, store);
    expect(run2).toEqual({ purged: 0, failed: 0, filesDeleted: 1, filesLeft: 0 });
    expect(await db.select().from(schema.purgeFailedObjects)).toEqual([]);
    expect(backing.keys()).toEqual([]);
  });

  it("enforces batchLimit in purgeDueAccounts", async () => {
    const u1 = person(210, "BatchOne");
    const u2 = person(211, "BatchTwo");
    await signUpAuthUser(u1);
    await signUpAuthUser(u2);
    for (const u of [u1, u2]) {
      await scheduleAccountDeletion(db, u.id);
      await db.update(schema.accountStates).set({ purgeAfter: sql`now() - interval '1 minute'` }).where(eq(schema.accountStates.userId, u.id));
    }

    const firstBatch = await purgeDueAccounts(db, memoryObjectStore(), 1);
    expect(firstBatch.purged).toBe(1);
    const secondBatch = await purgeDueAccounts(db, memoryObjectStore(), 1);
    expect(secondBatch.purged).toBe(1);
  });
});

describe("export cancellation abort and rate limiting", () => {
  it("aborts in-flight prefetched photo requests when the client cancels the export stream", async () => {
    const f = await seedFleet(db, { userId: "export-cancel" });
    const store = memoryObjectStore();
    const actor = { fleetId: f.fleetId, userId: "export-cancel" };
    for (let i = 1; i <= 5; i++) {
      const [rec] = await db.insert(schema.serviceRecords).values({
        fleetId: f.fleetId, equipmentId: f.equipmentId, date: `2026-10-0${i}`, serviceType: `Job ${i}`, createdBy: "export-cancel",
      }).returning();
      await saveAttachment(db, store, actor, { kind: "service_receipt", parentId: rec.id, bytes: JPEG_BYTES, contentType: "image/jpeg" });
    }

    const signals: AbortSignal[] = [];
    let startedCount = 0;
    let notifyPrefetchReady!: () => void;
    const prefetchReady = new Promise<void>((r) => { notifyPrefetchReady = r; });

    const stallingStore: ObjectStore = {
      ...store,
      get(_key, options) {
        if (options?.signal) signals.push(options.signal);
        startedCount++;
        if (startedCount >= 4) notifyPrefetchReady();
        return new Promise(() => {}); // never resolves unless aborted
      },
    };

    let summary: ExportSummary | undefined;
    const stream = await exportFleet(db, stallingStore, f.fleetId, {
      photoTimeoutMs: 60_000,
      onDone: (s) => { summary = s; },
    });

    const reader = stream.getReader();
    const readPromise = reader.read();
    await prefetchReady;
    expect(signals).toHaveLength(4);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    await reader.cancel();
    await readPromise;

    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(summary?.cancelled).toBe(true);
  });

  it("aborts prefetched ahead requests when photoBudgetMs expires mid-export", async () => {
    const f = await seedFleet(db, { userId: "export-budget-abort" });
    const store = memoryObjectStore();
    const actor = { fleetId: f.fleetId, userId: "export-budget-abort" };
    for (let i = 1; i <= 5; i++) {
      const [rec] = await db.insert(schema.serviceRecords).values({
        fleetId: f.fleetId, equipmentId: f.equipmentId, date: `2026-10-0${i}`, serviceType: `Budget ${i}`, createdBy: "export-budget-abort",
      }).returning();
      await saveAttachment(db, store, actor, { kind: "service_receipt", parentId: rec.id, bytes: JPEG_BYTES, contentType: "image/jpeg" });
    }

    const aheadSignals: AbortSignal[] = [];
    let calls = 0;
    let fakeNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const slowStore: ObjectStore = {
      ...store,
      async get(key, options) {
        calls++;
        if (calls === 1) {
          // Advance virtual clock past photoBudgetMs so pull #2 triggers skipRest() while photos 2..5 are in `ahead`.
          fakeNow += 50;
          return store.get(key);
        }
        if (options?.signal) aheadSignals.push(options.signal);
        return new Promise(() => {});
      },
    };

    let summary: ExportSummary | undefined;
    try {
      const stream = await exportFleet(db, slowStore, f.fleetId, {
        photoBudgetMs: 15,
        photoTimeoutMs: 60_000,
        onDone: (s) => { summary = s; },
      });
      const reader = stream.getReader();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        // drain zip to completion
      }
    } finally {
      nowSpy.mockRestore();
    }

    expect(aheadSignals.length).toBeGreaterThanOrEqual(3);
    expect(aheadSignals.every((s) => s.aborted)).toBe(true);
    expect(summary).toMatchObject({ photos: 1, skipped: 4, cancelled: false });
  });

  it("GET /api/export rate-limits per fleet to 5 requests per hour with 429 and Retry-After", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const owner = person(301, "ExportRate");
    await resolveFleetForUser(db, owner);
    holder.user = owner;
    holder.store = memoryObjectStore();

    for (let i = 0; i < 5; i++) {
      const res = await exportGet();
      expect(res.status).toBe(200);
      await res.body?.cancel();
    }
    const blocked = await exportGet();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
