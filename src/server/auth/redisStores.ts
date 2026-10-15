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
}

export class RedisUserStore extends RedisAuthStore implements UserStore {
  async get(userId: string) {
    return parseJson<UserRecord>(await this.call(() => this.redis.get(`${this.prefix}user:${userId}`)));
  }

  async put(record: UserRecord) {
    await this.call(() => this.redis.set(`${this.prefix}user:${record.userId}`, JSON.stringify(record)));
  }
}

export class RedisSessionStore extends RedisAuthStore implements SessionStore {
  async put(record: SessionRecord) {
    await this.call(() => this.redis.set(`${this.prefix}session:${record.token}`, JSON.stringify(record), { px: this.ttl(record.expiresAt) }));
  }

  async get(token: string) {
    return parseJson<SessionRecord>(await this.call(() => this.redis.get(`${this.prefix}session:${token}`)));
  }

  async delete(token: string) {
    await this.call(() => this.redis.del(`${this.prefix}session:${token}`));
  }
}

export class RedisLoginChallengeStore extends RedisAuthStore implements LoginChallengeStore {
  async put(record: LoginChallengeRecord) {
    await this.call(() => this.redis.set(`${this.prefix}login-ch:${record.challenge}`, JSON.stringify(record), { px: this.ttl(record.expiresAt) }));
  }

  /** GETDEL: atomic, so two concurrent logins cannot both use one challenge. */
  async take(challenge: string) {
    return parseJson<LoginChallengeRecord>(await this.call(() => this.redis.getdel(`${this.prefix}login-ch:${challenge}`)));
  }
}

/**
 * Failed-login counter shared by every instance, with the same backoff rule as
 * MemoryRateLimitStore.  Read-modify-write is not atomic: two simultaneous
 * failures can count once.  The account freeze (user.frozen) is the hard gate.
 */
export class RedisRateLimitStore extends RedisAuthStore implements RateLimitStore {
  private key(identifier: string) { return `${this.prefix}rate:${identifier}`; }

  async checkLock(identifier: string) {
    const r = parseJson<RateLimitRecord>(await this.call(() => this.redis.get(this.key(identifier))));
    return r ? Math.max(0, r.lockedUntil - this.now()) : 0;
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

  async put(record: VerificationCodeRecord) {
    await this.call(() => this.redis.set(this.key(record.userId), JSON.stringify(record), { px: this.ttl(record.expiresAt) }));
  }

  async get(userId: string) {
    const r = parseJson<VerificationCodeRecord>(await this.call(() => this.redis.get(this.key(userId))));
    return r && this.now() < r.expiresAt ? r : null;
  }

  async delete(userId: string) {
    await this.call(() => this.redis.del(this.key(userId)));
  }

  /** Read-modify-write (not atomic); attempts are also capped by the code's short TTL. */
  async incrementAttempt(userId: string) {
    const r = await this.get(userId);
    if (!r) return;
    r.attempts++;
    await this.call(() => this.redis.set(this.key(userId), JSON.stringify(r), { px: this.ttl(r.expiresAt) }));
  }
}
