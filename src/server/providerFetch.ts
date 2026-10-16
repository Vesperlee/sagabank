/**
 * One NanoGPT call with a per-attempt time limit and one retry.
 *
 * NanoGPT occasionally stalls: in testing, a trivial request that normally
 * returns in about 1 s sometimes took 46 s.  Without a per-attempt limit one
 * stall used up the whole 45 s chat budget.  Each attempt now gets
 * ATTEMPT_MS; a stalled or failed attempt is retried once.  The caller's
 * signal (the overall request budget) still wins: when it aborts, no retry.
 *
 * The body is read inside the attempt, so a stall while streaming the body
 * is caught too.  HTTP error statuses are returned, not retried: a 401 or 429
 * will not change on a retry.
 */
export const ATTEMPT_MS = 15_000;
export const ATTEMPTS = 2;

export type ProviderResult = { ok: boolean; status: number; text: string };

export type ProviderFetchOptions = {
  signal?: AbortSignal;
  attemptMs?: number;
  attempts?: number;
};

/** Thrown when every attempt stalled; named AbortError so callers treat it as a timeout. */
export class ProviderTimeoutError extends Error {
  override name = 'AbortError';
  constructor() { super('The AI provider did not answer in time.'); }
}

export async function callProvider(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  { signal, attemptMs = ATTEMPT_MS, attempts = ATTEMPTS }: ProviderFetchOptions = {},
): Promise<ProviderResult> {
  let lastError: unknown = new ProviderTimeoutError();
  for (let attempt = 0; attempt < attempts; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, attemptMs);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      const text = await response.text();
      return { ok: response.ok, status: response.status, text };
    } catch (err) {
      // The overall budget ran out (or the client went away): stop.
      if (signal?.aborted) throw err;
      lastError = timedOut ? new ProviderTimeoutError() : err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastError;
}
