import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { extractErrorMeta, logError } from "@/server/logger";

/** Default model for every route; effort is tuned per task. */
export const AI_MODEL = "claude-opus-5-5";
/** Fast, low-cost model for photo reads. Opus answers whenever it can't. */
export const READ_MODEL = "claude-haiku-5-5";
export type AiModel = typeof AI_MODEL | typeof READ_MODEL;
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
export type Effort = "low" | "medium" | "high";

const runtimePrimaryModel = () => process.env.AI_MODEL?.trim() || AI_MODEL;
const runtimeReadModel = () => process.env.AI_READ_MODEL?.trim() || READ_MODEL;
const runtimeFallbackBeta = () => process.env.AI_FALLBACK_BETA?.trim() || FALLBACK_BETA;

type Content = Anthropic.Beta.Messages.BetaContentBlockParam[];
type Message = Anthropic.Beta.Messages.BetaMessageParam;

/** Per-request overrides of the client's timeout and retry count, and a signal that ends the request early. */
export type RequestLimits = { timeout?: number; maxRetries?: number; signal?: AbortSignal };

/** The slice of the SDK this module uses, so tests can substitute a fake. */
export interface AiTransport {
  parse(params: Record<string, unknown>, limits?: RequestLimits): Promise<{ stop_reason: string | null; parsed_output: unknown; model: string }>;
}

export type AiFailure = { ok: false; code: "refused" | "unreadable" | "unavailable" | "quota" | "not-configured" };
export type AiResult<T> = { ok: true; data: T; model: string } | AiFailure;

let transport: AiTransport | null = null;

/**
 * Lazily created SDK client; credentials come from ANTHROPIC_API_KEY on the server only. A key that is not
 * scoped to a workspace also needs ANTHROPIC_WORKSPACE_ID, which the SDK does not read on its own.
 */
export function anthropicTransport(): AiTransport | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!transport) {
    const workspace = process.env.ANTHROPIC_WORKSPACE_ID?.trim();
    const client = new Anthropic({
      maxRetries: 2, timeout: 90_000,
      ...(workspace ? { defaultHeaders: { "anthropic-workspace-id": workspace } } : {}),
    });
    transport = { parse: (params, limits) => client.beta.messages.parse(params as never, limits) as never };
  }
  return transport;
}

type AskOptions<S extends z.ZodType> = {
  schema: S; system: string; content?: Content; messages?: Message[]; effort: Effort; maxTokens?: number; model?: AiModel;
  /**
   * Haiku only: false for a valid answer that still means "couldn't read it" (no value, wrong kind of
   * photo), which Opus is then asked too. If Opus fails outright, Haiku's answer stands.
   */
  accept?: (data: z.infer<S>) => boolean;
  /** Ends every attempt, including the SDK's retry waits. Defaults to TOTAL_BUDGET_MS from the call. */
  signal?: AbortSignal;
};

/**
 * Haiku's attempt gets a tight budget and the Opus retry one fewer SDK retry. Per-attempt timeouts
 * don't cover the SDK's wait on a server's retry-after header, so the whole call also runs under one
 * deadline (and Haiku under its own share of it). That keeps it inside the server function's 300s
 * limit, so the user sees "enter it manually" instead of a dead request. Photo reads take Haiku a few seconds.
 */
export const HAIKU_LIMITS: RequestLimits = { timeout: 30_000, maxRetries: 1 };
export const RETRY_LIMITS: RequestLimits = { maxRetries: 1 };
export const TOTAL_BUDGET_MS = 250_000;
export const HAIKU_BUDGET_MS = 75_000;

/**
 * Ask Claude for output that must match `schema`. The model's answer is untrusted: it is parsed,
 * validated again with Zod, and every non-answer (refusal, truncation, invalid JSON, network) becomes
 * a typed failure the UI can turn into "enter it manually". Haiku has no server-side fallback, so any
 * Haiku non-answer, or an answer `accept` rejects, is asked once more on Opus with the same prompt and schema.
 */
export async function askStructured<S extends z.ZodType>(t: AiTransport | null, opts: AskOptions<S>): Promise<AiResult<z.infer<S>>> {
  if (!t) return { ok: false, code: "not-configured" };
  const signal = opts.signal ?? AbortSignal.timeout(TOTAL_BUDGET_MS);
  const requested = opts.model ?? AI_MODEL;
  if (requested === AI_MODEL) return askOnce(t, runtimePrimaryModel(), true, opts, { signal });
  const first = await askOnce(t, runtimeReadModel(), false, opts, {
    ...HAIKU_LIMITS,
    signal: AbortSignal.any([signal, AbortSignal.timeout(HAIKU_BUDGET_MS)]),
  });
  if (first.ok && (opts.accept?.(first.data) ?? true)) return first;
  if (signal.aborted) return first;
  const retry = await askOnce(t, runtimePrimaryModel(), true, opts, { ...RETRY_LIMITS, signal });
  return !retry.ok && first.ok ? first : retry;
}

async function askOnce<S extends z.ZodType>(
  t: AiTransport,
  model: string,
  useFallback: boolean,
  opts: AskOptions<S>,
  limits?: RequestLimits,
): Promise<AiResult<z.infer<S>>> {
  try {
    const response = await t.parse({
      model,
      max_tokens: opts.maxTokens ?? 8000,
      system: opts.system,
      messages: opts.messages ?? [{ role: "user", content: opts.content ?? [] }],
      output_config: { effort: opts.effort, format: betaZodOutputFormat(opts.schema) },
      // Sending fallbacks to Haiku keeps a refusal a refusal, so the beta goes on primary Opus requests only.
      ...(useFallback ? { betas: [runtimeFallbackBeta()], fallbacks: "default" } : {}),
    }, limits);
    if (response.stop_reason === "refusal") return { ok: false, code: "refused" };
    if (response.stop_reason === "max_tokens" || response.parsed_output == null) {
      logError("ai.request.failed", {
        model,
        code: "unreadable",
        stopReason: response.stop_reason ?? "null",
      });
      return { ok: false, code: "unreadable" };
    }
    const checked = opts.schema.safeParse(response.parsed_output);
    if (!checked.success) {
      logError("ai.request.failed", {
        model,
        code: "unreadable",
        stopReason: response.stop_reason ?? "null",
        reason: "schema_mismatch",
      });
      return { ok: false, code: "unreadable" };
    }
    return { ok: true, data: checked.data, model: response.model };
  } catch (error) {
    // The SDK parses structured output locally and throws a plain AnthropicError (not an APIError) when the
    // text is truncated or doesn't match the schema: that's unreadable output, not an outage.
    if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
      logError("ai.request.failed", {
        model,
        code: "unreadable",
        reason: "parse_error",
        ...extractErrorMeta(error),
      });
      return { ok: false, code: "unreadable" };
    }
    // Log structured metadata only; provider messages can echo request details.
    const api = error instanceof Anthropic.APIError ? error : null;
    logError("ai.request.failed", {
      model,
      ...(api?.status !== undefined ? { status: api.status } : {}),
      ...(api?.type ? { type: api.type } : {}),
      ...(api?.requestID ? { requestId: api.requestID } : {}),
      ...extractErrorMeta(error),
    });
    return { ok: false, code: "unavailable" };
  }
}
