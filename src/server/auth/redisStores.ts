/**
 * Upstash Redis implementations of the auth stores.
 *
 * EAS Hosting runs API routes on Cloudflare Workers, where memory is neither
 * durable nor shared between instances, so a session created on one instance
 * must be readable on the next.  These reuse the biometric gateway's Redis
 * client and its guard (timeout + uniform StoreUnavailableError).
 *
 * Keys (under the shared "dcta:" prefix):
 *   dcta:auth:user:<userId>           user record             no expiry
 *   dcta:auth:session:<token>         session                 TTL = session expiry
 *   dcta:auth:login-ch:<challenge>    login challenge         TTL = 60 s, GETDEL on use
 */
import { DEFAULT_KEY_PREFIX, DEFAULT_REDIS_TIMEOUT_MS, guard, parseJson, type RedisLike, type RedisStoreOptions } from '../biometric/redisStores';
import { StoreUnavailableError } from '../biometric/stores';
import type {
  LoginChallengeRecord, LoginChallengeStore, SessionRecord, SessionStore, UserRecord, UserStore,
} from './stores';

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
