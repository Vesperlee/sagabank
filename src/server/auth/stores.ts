/// <reference types="node" />
/**
 * Storage for the authentication server: user credentials, sessions, and
 * rate-limiting state.
 *
 *  UserStore      registered users (userId, passwordHash, displayName,
 *                 biometricPublicKey if enrolled for fingerprint login).
 *  SessionStore   short-lived session tokens with expiry, bound to userId.
 *  LoginChallengeStore  single-use fingerprint-login challenges.
 *  RateLimitStore per-identifier attempt tracking with exponential backoff.
 *  VerificationCodeStore  codes that unfreeze an account frozen after failed logins.
 *
 * Every store is async.  The in-memory implementations here suit a single
 * server process.  With Upstash configured, all of them use Redis instead
 * (./redisStores.ts), so they are shared by every EAS Hosting instance.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// -- Types -----------------------------------------------------------------

export type UserRecord = {
  userId: string;
  /** SHA-256(salt + password), base64. */
  passwordHash: string;
  /** Per-user random salt. */
  salt: string;
  displayName: string;
  /** X.509 SPKI base64, enrolled during a biometric login for future passkey use. */
  biometricPublicKey: string | null;
  /** Algorithm tag for the stored public key. */
  biometricAlgorithm: string | null;
  /** Phone number for verification (demo: masked display). */
  phone: string;
  /** When true, the account is frozen and login is blocked until verification. */
  frozen: boolean;
  createdAt: number;
};

export type SessionRecord = {
  token: string;
  userId: string;
  issuedAt: number;
  expiresAt: number;
};

export type RateLimitRecord = {
  identifier: string;
  failedAttempts: number;
  lockedUntil: number;
  lastAttempt: number;
};

// -- Password hashing ------------------------------------------------------

/** Hash a password with a salt using SHA-256 (demo; production should use Argon2/bcrypt). */
export function hashPassword(password: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${password}`, 'utf8').digest('base64');
}

/** Generate a random salt (base64, 16 bytes). */
export function generateSalt(): string {
  return randomBytes(16).toString('base64');
}

/** Generate a random session token (base64url, 32 bytes). */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Generate a 6-digit numeric verification code. */
export function generateVerificationCode(): string {
  return randomBytes(3).toString('hex').slice(0, 6).padStart(6, '0');
}

/** Constant-time string comparison to prevent timing attacks. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab as Uint8Array, bb as Uint8Array);
}

// -- User store ------------------------------------------------------------

export interface UserStore {
  get(userId: string): Promise<UserRecord | null>;
  put(record: UserRecord): Promise<void>;
}

export class MemoryUserStore implements UserStore {
  protected records = new Map<string, UserRecord>();

  async get(userId: string) {
    const r = this.records.get(userId);
    return r ? { ...r } : null;
  }

  async put(record: UserRecord) {
    this.records.set(record.userId, { ...record });
  }
}

// -- Session store ---------------------------------------------------------

export interface SessionStore {
  put(record: SessionRecord): Promise<void>;
  get(token: string): Promise<SessionRecord | null>;
  delete(token: string): Promise<void>;
}

export class MemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>();
  constructor(private readonly now: () => number = Date.now) {}

  private sweep() {
    const t = this.now();
    for (const [token, s] of this.sessions) {
      if (s.expiresAt + 5 * 60_000 < t) this.sessions.delete(token);
    }
  }

  async put(record: SessionRecord) {
    this.sweep();
    this.sessions.set(record.token, { ...record });
  }

  async get(token: string) {
    this.sweep();
    const s = this.sessions.get(token);
    return s ? { ...s } : null;
  }

  async delete(token: string) {
    this.sessions.delete(token);
  }
}

// ── Login challenge store ────────────────────────────────────────────────

/** A fingerprint-login challenge issued by the server. */
export type LoginChallengeRecord = { challenge: string; expiresAt: number };

/**
 * Issued fingerprint-login challenges.  `take` is single use: it returns the
 * record and removes it in one step, so a signed challenge can never be
 * replayed.
 */
export interface LoginChallengeStore {
  put(record: LoginChallengeRecord): Promise<void>;
  take(challenge: string): Promise<LoginChallengeRecord | null>;
}

export class MemoryLoginChallengeStore implements LoginChallengeStore {
  private challenges = new Map<string, LoginChallengeRecord>();
  constructor(private readonly now: () => number = Date.now) {}

  async put(record: LoginChallengeRecord) {
    const t = this.now();
    for (const [key, c] of this.challenges) {
      if (c.expiresAt < t) this.challenges.delete(key);
    }
    this.challenges.set(record.challenge, { ...record });
  }

  async take(challenge: string) {
    const record = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    return record ? { ...record } : null;
  }
}

// -- Rate limit store ------------------------------------------------------

export type RateLimitConfig = {
  maxAttempts: number;
  /** Base lock duration in ms (doubled per failed attempt beyond maxAttempts). */
  baseLockMs: number;
  /** Maximum lock duration (ms). */
  maxLockMs: number;
};

export const DEFAULT_RATE_LIMIT: RateLimitConfig = {
  maxAttempts: 3,
  baseLockMs: 30_000,
  maxLockMs: 15 * 60_000,
};

export interface RateLimitStore {
  /** Check if the identifier is currently locked. Returns remaining lock ms, 0 if not locked. */
  checkLock(identifier: string): Promise<number>;
  /** Record a failed attempt; returns the new lock duration in ms (0 if no lock yet). */
  recordFailure(identifier: string, config: RateLimitConfig): Promise<number>;
  /** Reset the counter after a successful login. */
  reset(identifier: string): Promise<void>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private records = new Map<string, RateLimitRecord>();
  constructor(private readonly now: () => number = Date.now) {}

  async checkLock(identifier: string): Promise<number> {
    const r = this.records.get(identifier);
    if (!r) return 0;
    const remaining = r.lockedUntil - this.now();
    return remaining > 0 ? remaining : 0;
  }

  async recordFailure(identifier: string, config: RateLimitConfig): Promise<number> {
    const now = this.now();
    let r = this.records.get(identifier);
    if (!r) {
      r = { identifier, failedAttempts: 0, lockedUntil: 0, lastAttempt: now };
      this.records.set(identifier, r);
    }
    r.failedAttempts++;
    r.lastAttempt = now;
    // Freeze/lock when failedAttempts REACHES maxAttempts (not after exceeding it).
    // With maxAttempts=3, the 3rd failure triggers the lock and the gateway
    // freezes the account.  Using >= instead of > fixes the off-by-one that
    // allowed login to succeed on the 4th attempt.
    if (r.failedAttempts >= config.maxAttempts) {
      const backoffExp = r.failedAttempts - config.maxAttempts + 1;
      const lockMs = Math.min(config.baseLockMs * Math.pow(2, backoffExp - 1), config.maxLockMs);
      r.lockedUntil = now + lockMs;
      return lockMs;
    }
    return 0;
  }

  async reset(identifier: string): Promise<void> {
    this.records.delete(identifier);
  }
}

// -- Verification code store -----------------------------------------------

export type VerificationCodeRecord = {
  userId: string;
  code: string;
  issuedAt: number;
  expiresAt: number;
  attempts: number;
};

export const VERIFICATION_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_VERIFICATION_ATTEMPTS = 3;

export interface VerificationCodeStore {
  put(record: VerificationCodeRecord): Promise<void>;
  /** The unexpired code for this user, or null. */
  get(userId: string): Promise<VerificationCodeRecord | null>;
  delete(userId: string): Promise<void>;
  incrementAttempt(userId: string): Promise<void>;
}

export class MemoryVerificationCodeStore implements VerificationCodeStore {
  private codes = new Map<string, VerificationCodeRecord>();
  constructor(private readonly now: () => number = Date.now) {}

  async put(record: VerificationCodeRecord) {
    this.codes.set(record.userId, { ...record });
  }

  async get(userId: string) {
    const r = this.codes.get(userId);
    if (!r) return null;
    if (this.now() >= r.expiresAt) {
      this.codes.delete(userId);
      return null;
    }
    return { ...r };
  }

  async delete(userId: string) {
    this.codes.delete(userId);
  }

  async incrementAttempt(userId: string) {
    const r = this.codes.get(userId);
    if (r) {
      r.attempts++;
    }
  }
}
