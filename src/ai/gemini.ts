import { ApiError, GoogleGenAI } from "@google/genai";

/** A Gemini call that failed for good: not retryable, out of retries, or out of time. */
export class GeminiCallError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "GeminiCallError";
  }
}

let client: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  if (client) return client;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new GeminiCallError("GEMINI_API_KEY is not set");
  // Pinned: @google/genai v3 defaults to "v1", which lacks the "-latest"
  // model aliases and is not what our eval results were measured on.
  client = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRetryable = (err: unknown) => err instanceof ApiError && (err.status === 429 || err.status >= 500);

export interface CallLimits {
  /** Extra attempts on rate limit (429) / overload (5xx) / call timeout. */
  apiRetries: number;
  /** Limit for a single attempt. The SDK itself has none, so a stalled call would block for minutes. */
  callTimeoutMs: number;
  /** Limit for all attempts and the waits between them. */
  totalTimeoutMs: number;
}

/** Runs one Gemini request with a timeout, and backoff on rate limit, overload and timeout. */
export async function callGemini<T>(
  call: (ai: GoogleGenAI, abortSignal: AbortSignal) => Promise<T>,
  { apiRetries, callTimeoutMs, totalTimeoutMs }: CallLimits,
): Promise<T> {
  const deadline = Date.now() + totalTimeoutMs;
  for (let attempt = 0; ; attempt++) {
    const timeoutMs = Math.min(callTimeoutMs, deadline - Date.now());
    if (timeoutMs <= 0) throw new GeminiCallError(`no time left after ${totalTimeoutMs} ms`);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await call(getClient(), signal);
    } catch (err) {
      if (err instanceof GeminiCallError) throw err;
      const timedOut = signal.aborted;
      const backoffMs = 2 ** attempt * 2000; // 2s, 4s, 8s
      if (attempt < apiRetries && (timedOut || isRetryable(err)) && Date.now() + backoffMs < deadline) {
        await sleep(backoffMs);
        continue;
      }
      throw new GeminiCallError(
        timedOut ? `no response within ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
        err,
      );
    }
  }
}
