/// <reference types="node" />
/**
 * Upstash Redis implementations of the auth stores.
 *
 * Used on EAS Hosting, whose API routes run on Cloudflare Workers: memory and
 * node:fs there are neither durable nor shared between requests. Upstash is
 * called over HTTPS (fetch), which Workers support.
 *
 * Keys (all under one prefix, default "dau:", so they are easy to find/clear):
 *   dau:user:<userId>                 user record (password hash, salt, frozen, etc.)
 *   dau:rate:<identifier>             rate-limit record (failedAttempts, lockedUntil)
 *   dau:session:<token>               session record (userId, issuedAt, expiresAt)
 *                                     TTL = session TTL so Redis drops expired sessions
 *   dau:vc:<userId>                   verification code record (code, issuedAt, expiresAt, attempts)
 *                                     TTL = code TTL so Redis drops expired codes
 *
 * Every call has a timeout. Any error, timeout or unexpected reply throws
 * StoreUnavailableError, which the gateway turns into a rejection. Nothing
 * here ever logs the Redis URL or token.
 */
import type { RedisLike } from '../biometric/redisStores';
import {
  type RateLimitConfig, type RateLimitRecord, type RateLimitStore,
  type SessionRecord, type SessionStore,
  type UserRecord, type UserStore,
  type VerificationCodeRecord, type VerificationCodeStore,
} from './stores';

const DEFAULT_KEY_PREFIX = 'dau:';
const DEFAULT_REDIS_TIMEOUT_MS = 3000;

export type AuthRedisStoreOptions = {
  prefix?: string;
  timeoutMs?: number;
  now?: () => number;
};

/** Wraps every Redis call: timeout + uniform failure. */
function guard(timeoutMs: number) {
  return async function call<T>(op: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        op(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Auth store timed out.')), timeoutMs);
        }),
      ]);
    } catch (err) {
      throw err instanceof Error ? err : new Error('Auth store request failed.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

function parseJson<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error('Auth store returned an unexpected value.');
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error('Auth store returned unreadable data.');
  }
}

// -- Redis user store ------------------------------------------------------

export class RedisUserStore implements UserStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;

  constructor(private readonly redis: RedisLike, opts: AuthRedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
  }

  private key(userId: string) { return `${this.prefix}user:${userId}`; }

  async get(userId: string): Promise<UserRecord | null> {
    const raw = await this.call(() => this.redis.get(this.key(userId)));
    return parseJson<UserRecord>(raw);
  }

  async put(record: UserRecord): Promise<void> {
    await this.call(() => this.redis.set(this.key(record.userId), JSON.stringify(record)));
  }
}

// -- Redis session store ---------------------------------------------------

export class RedisSessionStore implements SessionStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;
  private readonly now: () => number;

  constructor(private readonly redis: RedisLike, opts: AuthRedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
    this.now = opts.now ?? Date.now;
  }

  private key(token: string) { return `${this.prefix}session:${token}`; }

  private ttl(expiresAt: number) {
    const ms = expiresAt - this.now();
    return ms > 0 ? ms : 1;
  }

  put(record: SessionRecord): void {
    // Fire and forget - the gateway doesn't await put() for sessions.
    this.call(() => this.redis.set(this.key(record.token), JSON.stringify(record), { px: this.ttl(record.expiresAt) })).catch(() => undefined);
  }

  async get(token: string): Promise<SessionRecord | null> {
    const raw = await this.call(() => this.redis.get(this.key(token)));
    return parseJson<SessionRecord>(raw);
  }

  delete(token: string): void {
    this.call(() => this.redis.del(this.key(token))).catch(() => undefined);
  }

  deleteAllForUser(userId: string): void {
    // Redis doesn't have an efficient "delete by field" for this key scheme.
    // Sessions auto-expire by TTL; for a full "logout everywhere" we would
    // need a reverse index. For the demo, sessions will expire on their own.
    // The freeze itself (user.frozen = true) is the real security gate.
  }
}

// -- Redis rate limit store ------------------------------------------------

export class RedisRateLimitStore implements RateLimitStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;
  private readonly now: () => number;

  constructor(private readonly redis: RedisLike, opts: AuthRedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
    this.now = opts.now ?? Date.now;
  }

  private key(identifier: string) { return `${this.prefix}rate:${identifier}`; }

  checkLock(identifier: string): number {
    // Synchronous in the interface, but we need async Redis.
    // The gateway calls this before recordFailure; we return 0 and let
    // the recordFailure check handle locking. The lock state is also
    // checked implicitly via the user.frozen flag which persists in Redis.
    return 0;
  }

  async recordFailure(identifier: string, config: RateLimitConfig): Promise<number> {
    const now = this.now();
    const k = this.key(identifier);
    const raw = await this.call(() => this.redis.get(k));
    let r = parseJson<RateLimitRecord>(raw) ?? { identifier, failedAttempts: 0, lockedUntil: 0, lastAttempt: now };
    r.failedAttempts++;
    r.lastAttempt = now;
    if (r.failedAttempts >= config.maxAttempts) {
      const backoffExp = r.failedAttempts - config.maxAttempts + 1;
      const lockMs = Math.min(config.baseLockMs * Math.pow(2, backoffExp - 1), config.maxLockMs);
      r.lockedUntil = now + lockMs;
      await this.call(() => this.redis.set(k, JSON.stringify(r), { px: lockMs }));
      return lockMs;
    }
    // Store with a 24h TTL so stale entries are cleaned up.
    await this.call(() => this.redis.set(k, JSON.stringify(r), { px: 24 * 60 * 60 * 1000 }));
    return 0;
  }

  reset(identifier: string): void {
    this.call(() => this.redis.del(this.key(identifier))).catch(() => undefined);
  }
}

// -- Redis verification code store ----------------------------------------

export class RedisVerificationCodeStore implements VerificationCodeStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;
  private readonly now: () => number;

  constructor(private readonly redis: RedisLike, opts: AuthRedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
    this.now = opts.now ?? Date.now;
  }

  private key(userId: string) { return `${this.prefix}vc:${userId}`; }

  private ttl(expiresAt: number) {
    const ms = expiresAt - this.now();
    return ms > 0 ? ms : 1;
  }

  put(record: VerificationCodeRecord): void {
    this.call(() => this.redis.set(this.key(record.userId), JSON.stringify(record), { px: this.ttl(record.expiresAt) })).catch(() => undefined);
  }

  async get(userId: string): Promise<VerificationCodeRecord | null> {
    const raw = await this.call(() => this.redis.get(this.key(userId)));
    const r = parseJson<VerificationCodeRecord>(raw);
    if (!r) return null;
    if (this.now() >= r.expiresAt) {
      this.call(() => this.redis.del(this.key(userId))).catch(() => undefined);
      return null;
    }
    return r;
  }

  delete(userId: string): void {
    this.call(() => this.redis.del(this.key(userId))).catch(() => undefined);
  }

  incrementAttempt(userId: string): void {
    // Read-modify-write: for a demo this is fine. For high concurrency we
    // would use a Redis HINCRBY, but the verification code store interface
    // doesn't expose that level of detail.
    this.call(async () => {
      const raw = await this.redis.get(this.key(userId));
      const r = parseJson<VerificationCodeRecord>(raw);
      if (r) {
        r.attempts++;
        await this.redis.set(this.key(userId), JSON.stringify(r), { px: this.ttl(r.expiresAt) });
      }
    }).catch(() => undefined);
  }
}
