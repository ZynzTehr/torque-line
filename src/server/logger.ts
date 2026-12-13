/**
 * Minimal structured JSON logger for server-side boundaries.
 * Never logs raw payloads, tokens, passwords, or PII; preserves error class and Drizzle/Postgres cause codes.
 */
export interface ErrorMeta {
  errorName: string;
  errorCode?: string;
  causeName?: string;
  causeCode?: string;
}

export function extractErrorMeta(error: unknown): ErrorMeta {
  if (!error || typeof error !== "object") {
    return { errorName: typeof error };
  }
  const e = error as { name?: unknown; code?: unknown; cause?: unknown };
  const meta: ErrorMeta = {
    errorName: typeof e.name === "string" && e.name ? e.name : "Error",
  };
  if (typeof e.code === "string" || typeof e.code === "number") {
    meta.errorCode = String(e.code);
  }
  if (e.cause && typeof e.cause === "object") {
    const c = e.cause as { name?: unknown; code?: unknown };
    if (typeof c.name === "string" && c.name) meta.causeName = c.name;
    if (typeof c.code === "string" || typeof c.code === "number") meta.causeCode = String(c.code);
  }
  return meta;
}

export function logError(event: string, meta: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ level: "error", ts: new Date().toISOString(), event, ...meta }));
}

export function logInfo(event: string, meta: Record<string, unknown> = {}): void {
  console.info(JSON.stringify({ level: "info", ts: new Date().toISOString(), event, ...meta }));
}
