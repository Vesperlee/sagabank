/**
 * Upstash Redis implementations of the biometric stores.
 *
 * Used on EAS Hosting, whose API routes run on Cloudflare Workers: memory and
 * node:fs there are neither durable nor shared between requests.  Upstash is
 * called over HTTPS (fetch), which Workers support.
 *
 * Keys (all under one prefix, default "dcta:", so they are easy to find/clear):
 *   dcta:device:<userId>:<deviceId>   device public-key record   no expiry
 *   dcta:ch:<challengeId>             challenge                  TTL = 2 min
 *   dcta:ch-used:<challengeId>        "consumed" marker          TTL = 10 min
 *   dcta:rc:<receiptId>               receipt                    TTL = 60 s
 *   dcta:rc-used:<receiptId>          "consumed" marker          TTL = 10 min
 *   dcta:audit                        audit list, newest first   capped (1000)
 *   dcta:conversation-audit           chat audit trail (conversationAudit.ts), newest first, capped (1000)
 *
 * Single use is atomic: consuming uses GETDEL, a single Redis command that
 * returns the value and deletes it, so two concurrent requests cannot both
 * receive the same challenge or receipt.
 *
 * Every call has a timeout.  Any error, timeout or unexpected reply throws
 * StoreUnavailableError, which the gateway turns into a rejection.  Nothing
 * here ever logs the Redis URL or token.
 */
import type { AuditEntry, AuditLog } from './audit';
import {
  StoreUnavailableError,
  type ChallengeRecord, type DeviceKeyRecord, type DeviceKeyStore, type EphemeralStore, type ReceiptRecord,
} from './stores';

/** The few Redis commands used here (a subset of @upstash/redis's client). */
export interface RedisLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts?: { px: number }): Promise<unknown>;
  getdel(key: string): Promise<unknown>;
  lpush(key: string, ...values: string[]): Promise<unknown>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export const DEFAULT_KEY_PREFIX = 'dcta:';
export const DEFAULT_REDIS_TIMEOUT_MS = 3000;
export const AUDIT_MAX_ENTRIES = 1000;
const USED_MARKER_TTL_MS = 10 * 60 * 1000;

export type RedisStoreOptions = {
  prefix?: string;
  timeoutMs?: number;
  now?: () => number;
};

/** Wraps every Redis call: timeout + uniform failure. */
export function guard(timeoutMs: number) {
  return async function call<T>(op: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        op(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new StoreUnavailableError('Biometric store timed out.')), timeoutMs);
        }),
      ]);
    } catch (err) {
      // Never include the provider's error text: it can contain the URL.
      throw err instanceof StoreUnavailableError ? err : new StoreUnavailableError('Biometric store request failed.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

export function parseJson<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new StoreUnavailableError('Biometric store returned an unexpected value.');
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new StoreUnavailableError('Biometric store returned unreadable data.');
  }
}

export class RedisDeviceKeyStore implements DeviceKeyStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;
  constructor(private readonly redis: RedisLike, opts: RedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
  }
  private key(userId: string, deviceId: string) { return `${this.prefix}device:${userId}:${deviceId}`; }

  async get(userId: string, deviceId: string) {
    const raw = await this.call(() => this.redis.get(this.key(userId, deviceId)));
    return parseJson<DeviceKeyRecord>(raw);
  }

  /** No expiry: device keys persist until re-enrolled or revoked. */
  async put(record: DeviceKeyRecord) {
    await this.call(() => this.redis.set(this.key(record.userId, record.deviceId), JSON.stringify(record)));
  }
}

export class RedisEphemeralStore implements EphemeralStore {
  private readonly call: ReturnType<typeof guard>;
  private readonly prefix: string;
  private readonly now: () => number;
  constructor(private readonly redis: RedisLike, opts: RedisStoreOptions = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.prefix = opts.prefix ?? DEFAULT_KEY_PREFIX;
    this.now = opts.now ?? Date.now;
  }

  /** TTL from the record's own expiry, so Redis drops it exactly when it lapses. */
  private ttl(expiresAt: number) {
    const ms = expiresAt - this.now();
    if (ms <= 0) throw new StoreUnavailableError('Refusing to store an already-expired record.');
    return ms;
  }

  private async put(kind: 'ch' | 'rc', id: string, record: object, expiresAt: number) {
    await this.call(() => this.redis.set(`${this.prefix}${kind}:${id}`, JSON.stringify(record), { px: this.ttl(expiresAt) }));
  }

  private async take<T extends object>(kind: 'ch' | 'rc', id: string, usedField: 'used' | 'redeemed'): Promise<T | null> {
    const raw = await this.call(() => this.redis.getdel(`${this.prefix}${kind}:${id}`));
    const record = parseJson<T>(raw);
    if (record) {
      // Remember it was consumed so a replay reports "already used", not "unknown".
      // Best effort: the consume above is what enforces single use.
      // The marker holds only the draft hash (for the audit log), nothing secret.
      const hash = (record as { draftHash?: unknown }).draftHash;
      await this.call(() => this.redis.set(`${this.prefix}${kind}-used:${id}`, typeof hash === 'string' ? hash : '-', { px: USED_MARKER_TTL_MS })).catch(() => undefined);
      return { ...record, [usedField]: false };
    }
    const marker = await this.call(() => this.redis.get(`${this.prefix}${kind}-used:${id}`));
    if (marker === null || marker === undefined) return null;
    return { [usedField]: true, expiresAt: 0, draftHash: typeof marker === 'string' && marker !== '-' ? marker : '' } as unknown as T;
  }

  putChallenge(record: ChallengeRecord) { return this.put('ch', record.challengeId, record, record.expiresAt); }
  takeChallenge(challengeId: string) { return this.take<ChallengeRecord>('ch', challengeId, 'used'); }
  putReceipt(record: ReceiptRecord) { return this.put('rc', record.receiptId, record, record.expiresAt); }
  takeReceipt(receiptId: string) { return this.take<ReceiptRecord>('rc', receiptId, 'redeemed'); }

  /**
   * No-op: Redis cannot cheaply list a device's challenges.  Outstanding
   * challenges still fail after re-enrollment (keyVersion mismatch) or
   * revocation (device_revoked), checked by the gateway.
   */
  async invalidateDevice() {}
}

/** Append-only audit list, newest first, capped to the latest AUDIT_MAX_ENTRIES. */
export class RedisAuditLog implements AuditLog {
  private readonly call: ReturnType<typeof guard>;
  private readonly key: string;
  constructor(private readonly redis: RedisLike, private readonly opts: RedisStoreOptions & { maxEntries?: number } = {}) {
    this.call = guard(opts.timeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS);
    this.key = `${opts.prefix ?? DEFAULT_KEY_PREFIX}audit`;
  }

  async record(entry: Omit<AuditEntry, 'timestamp'>) {
    const line = JSON.stringify({ timestamp: new Date((this.opts.now ?? Date.now)()).toISOString(), ...entry });
    const max = this.opts.maxEntries ?? AUDIT_MAX_ENTRIES;
    await this.call(() => this.redis.lpush(this.key, line));
    await this.call(() => this.redis.ltrim(this.key, 0, max - 1));
  }

  async latest(count = 50): Promise<AuditEntry[]> {
    const raw = await this.call(() => this.redis.lrange(this.key, 0, count - 1));
    if (!Array.isArray(raw)) throw new StoreUnavailableError('Biometric store returned an unexpected value.');
    return raw.map(v => parseJson<AuditEntry>(v)!).filter(Boolean);
  }
}
