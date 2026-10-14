/**
 * Creates the Upstash Redis REST client used by the biometric stores.
 *
 * '@upstash/redis/cloudflare.js' is Upstash's entry point for Cloudflare Workers
 * (EAS Hosting's runtime); it only needs fetch, so it also runs in Node 18+.
 * Credentials are passed explicitly from process.env by the caller and are
 * never logged.
 */
import { Redis } from '@upstash/redis/cloudflare.js';
import { DEFAULT_REDIS_TIMEOUT_MS, type RedisLike } from './redisStores';

export function createUpstashClient(url: string, token: string, timeoutMs = DEFAULT_REDIS_TIMEOUT_MS): RedisLike {
  return new Redis({
    url,
    token,
    // Function form: a fresh timeout per request, and the client THROWS when it
    // fires.  (With a plain AbortSignal, @upstash/redis returns "Aborted" as data.)
    signal: () => AbortSignal.timeout(timeoutMs),
    // No automatic retries: one attempt within the timeout, then fail closed.
    retry: false,
    // Values are stored and read as JSON strings by redisStores.ts.
    automaticDeserialization: false,
    // Do not send SDK/platform telemetry headers.
    enableTelemetry: false,
  }) as unknown as RedisLike;
}
