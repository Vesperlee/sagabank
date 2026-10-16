/**
 * One NanoGPT call with a backup ("hedged") request.
 *
 * NanoGPT's response time is very uneven: in testing, identical small calls
 * took 1-4 s most of the time, 10-15 s about one time in four, and once 46 s.
 * Cutting a slow call off and retrying threw away calls that were about to
 * finish, so instead: if the first request has not answered after
 * HEDGE_AFTER_MS, an identical backup request is sent alongside it.  Whichever
 * answers first is used and the other is cancelled.  A slow call costs about
 * HEDGE_AFTER_MS plus a normal answer, and a stalled one no longer uses up
 * the whole chat budget.
 *
 * At most two requests are ever in flight.  A request that fails outright
 * (network error) sends the backup at once.  HTTP error statuses are returned
 * as results, not retried: a 401 or 429 would not change.  The caller's signal
 * (the overall request budget) always wins; MAX_MS caps a call without one.
 * The body is read inside each request, so a stall while reading it counts as
 * slow too.
 */
export const HEDGE_AFTER_MS = 5_000;
export const MAX_MS = 40_000;

export type ProviderResult = { ok: boolean; status: number; text: string };

export type ProviderFetchOptions = {
  signal?: AbortSignal;
  hedgeAfterMs?: number;
  maxMs?: number;
};

/** Thrown when no request answered within MAX_MS; named AbortError so callers treat it as a timeout. */
export class ProviderTimeoutError extends Error {
  override name = 'AbortError';
  constructor() { super('The AI provider did not answer in time.'); }
}

const abortError = () => Object.assign(new Error('The request was aborted.'), { name: 'AbortError' });

export function callProvider(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  { signal, hedgeAfterMs = HEDGE_AFTER_MS, maxMs = MAX_MS }: ProviderFetchOptions = {},
): Promise<ProviderResult> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let settled = false;
    let failures = 0;

    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      signal?.removeEventListener('abort', onAbort);
      controllers.forEach(c => c.abort()); // cancel the request that lost (the winner has finished)
      settle();
    };
    const onAbort = () => finish(() => reject(abortError()));

    const send = () => {
      if (settled || controllers.length >= 2) return;
      const controller = new AbortController();
      controllers.push(controller);
      (async () => {
        const response = await fetchImpl(url, { ...init, signal: controller.signal });
        const text = await response.text();
        return { ok: response.ok, status: response.status, text };
      })().then(
        result => finish(() => resolve(result)),
        err => {
          if (settled) return;
          failures += 1;
          if (failures >= 2) finish(() => reject(err));
          else send(); // the first request failed outright: send the backup now
        },
      );
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    timers.push(setTimeout(send, hedgeAfterMs));
    timers.push(setTimeout(() => finish(() => reject(new ProviderTimeoutError())), maxMs));
    send();
  });
}
