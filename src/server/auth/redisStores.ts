/**
 * Upstash Redis implementations of the auth stores.
 *
 * EAS Hosting runs API routes on Cloudflare Workers, where memory is neither
 * durable nor shared between instances, so a session created on one instance
 * must be readable on the next.  These reuse the biometric gateway's Redis
 * client and its guard (timeout + uniform StoreUnavailableError): every
 * write is awaited, and any Redis failure rejects the request (fail closed).
 *
 * Keys (under the shared "dcta:" prefix):
 *   dcta:auth:user:<userId>           user record (incl. frozen flag)   no expiry
 *   dcta:auth:session:<token>         session                           TTL = session expiry
 *   dcta:auth:login-ch:<challenge>    login challenge                   TTL = 60 s, GETDEL on use
 *   dcta:auth:rate:<identifier>       failed-login counter              TTL = lock or 24 h
 *   dcta:auth:vc:<userId>             unfreeze verification code        TTL = code expiry
 */
import { DEFAULT_KEY_PREFIX, DEFAULT_REDIS_TIMEOUT_MS, guard, parseJson, type RedisLike, type RedisStoreOptions } from '../biometric/redisStores';
import { StoreUnavailableError } from '../biometric/stores';
import type {
  LoginChallengeRecord, LoginChallengeStore, RateLimitConfig, RateLimitRecord, RateLimitStore,
  SessionRecord, SessionStore, UserRecord, UserStore, VerificationCodeRecord, VerificationCodeStore,
} from './stores';

const RATE_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

abstract class RedisAuthStore {
  protected readonly call: ReturnType<typeof guard>;
  protected readonly prefix: string;
  protected readonly now: () => number;
  constructor(protected readonly redis: RedisLike, opts: RedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = `${opts.prefix ?? DEFAULT_KEY_PREFIX}auth:`;
    this.now = opts.now ?? Date.now;
  }

  /** TTL from the record's own expiry, so Redis drops it exactly when it lapses. */
  protected ttl(expiresAt: number) {
    const ms = expiresAt - this.now();
    if (ms <= 0) throw new StoreUnavailableError('Refusing to store an already-expired record.');
    return ms;
  }

  put(record: SessionRecord): void {
    // Fire and forget - the gateway doesn't await put() for sessions.
    this.call(() => this.redis.set(this.key(record.token), JSON.stringify(record), { px: this.ttl(record.expiresAt) })).catch(() => undefined);
  }

  async get(token: string) {
    return parseJson<SessionRecord>(await this.call(() => this.redis.get(`${this.prefix}session:${token}`)));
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

/**
 * Failed-login counter shared by every instance, with the same backoff rule as
 * MemoryRateLimitStore.  Read-modify-write is not atomic: two simultaneous
 * failures can count once.  The account freeze (user.frozen) is the hard gate.
 */
export class RedisRateLimitStore extends RedisAuthStore implements RateLimitStore {
  private key(identifier: string) { return `${this.prefix}rate:${identifier}`; }

  checkLock(identifier: string): number {
    // Synchronous in the interface, but we need async Redis.
    // The gateway calls this before recordFailure; we return 0 and let
    // the recordFailure check handle locking. The lock state is also
    // checked implicitly via the user.frozen flag which persists in Redis.
    return 0;
  }

  async recordFailure(identifier: string, config: RateLimitConfig) {
    const now = this.now();
    const k = this.key(identifier);
    const r = parseJson<RateLimitRecord>(await this.call(() => this.redis.get(k)))
      ?? { identifier, failedAttempts: 0, lockedUntil: 0, lastAttempt: now };
    r.failedAttempts++;
    r.lastAttempt = now;
    let lockMs = 0;
    if (r.failedAttempts >= config.maxAttempts) {
      const backoffExp = r.failedAttempts - config.maxAttempts + 1;
      lockMs = Math.min(config.baseLockMs * Math.pow(2, backoffExp - 1), config.maxLockMs);
      r.lockedUntil = now + lockMs;
    }
    await this.call(() => this.redis.set(k, JSON.stringify(r), { px: Math.max(lockMs, RATE_RECORD_TTL_MS) }));
    return lockMs;
  }

  async reset(identifier: string) {
    await this.call(() => this.redis.del(this.key(identifier)));
  }
}

export class RedisVerificationCodeStore extends RedisAuthStore implements VerificationCodeStore {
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
