/// <reference types="node" />
/**
 * Authentication gateway: server-side identity verification, passkey checks,
 * rate limiting and account freezing.
 *
 *   loginPassword            verify userId + password, rate-limit, issue session
 *   loginBiometric           verify enrolled biometric public key signature, issue session
 *   verifySession            check a session token is valid, unexpired and its account not frozen
 *   logout                   invalidate a session
 *   enrollBiometric          store a public key for fingerprint login
 *   requestVerificationCode  issue a code that unfreezes a frozen account
 *   verifyCodeAndLogin       check that code, unfreeze, issue session
 *
 * After DEFAULT_RATE_LIMIT.maxAttempts failed logins the account is frozen:
 * every login is refused, and existing sessions stop working, until the
 * verification code is entered.
 *
 * The session userId flows into the biometric transaction gateway, so every
 * critical action (transfer, card change) is signed under the SAME identity
 * that was verified at login.
 */
import { createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import { SIGNATURE_ALGORITHMS } from '../../lib/biometric/protocol';
import {
  DEFAULT_RATE_LIMIT, generateSalt, generateSessionToken, generateVerificationCode, hashPassword, safeEqual,
  MAX_VERIFICATION_ATTEMPTS, VERIFICATION_CODE_TTL_MS,
  type LoginChallengeStore, type RateLimitConfig, type RateLimitStore, type SessionStore, type UserRecord, type UserStore,
  type VerificationCodeStore,
} from './stores';

export type AuthFailure =
  | 'invalid_request' | 'user_not_found' | 'wrong_password'
  | 'rate_limited' | 'biometric_not_enrolled' | 'biometric_verification_failed'
  | 'session_invalid' | 'session_expired' | 'invalid_public_key' | 'internal_error'
  | 'account_frozen' | 'verification_code_invalid' | 'verification_code_expired' | 'verification_attempts_exhausted';

export type AuthSuccess = { ok: true; token: string; userId: string; displayName: string; expiresAt: number };
export type AuthResult = AuthSuccess | { ok: false; reason: AuthFailure; retryAfterMs?: number };

export type VerifyCodeResult =
  | { ok: true; token: string; userId: string; displayName: string; expiresAt: number }
  | { ok: false; reason: AuthFailure };

export type AuthGatewayOptions = {
  users: UserStore;
  sessions: SessionStore;
  loginChallenges: LoginChallengeStore;
  rateLimiter: RateLimitStore;
  verificationCodes: VerificationCodeStore;
  rateLimitConfig?: RateLimitConfig;
  sessionTtlMs?: number;
  now?: () => number;
};

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const LOGIN_CHALLENGE_TTL_MS = 60_000; // 1 minute

export class AuthGateway {
  private users: UserStore;
  private sessions: SessionStore;
  private loginChallenges: LoginChallengeStore;
  private rateLimiter: RateLimitStore;
  private verificationCodes: VerificationCodeStore;
  private rateLimitConfig: RateLimitConfig;
  private sessionTtlMs: number;
  private now: () => number;

  constructor(opts: AuthGatewayOptions) {
    this.users = opts.users;
    this.sessions = opts.sessions;
    this.loginChallenges = opts.loginChallenges;
    this.rateLimiter = opts.rateLimiter;
    this.verificationCodes = opts.verificationCodes;
    this.rateLimitConfig = opts.rateLimitConfig ?? DEFAULT_RATE_LIMIT;
    this.sessionTtlMs = opts.sessionTtlMs ?? SESSION_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  // -- Password login -------------------------------------------------------

  async loginPassword(req: { userId: string; password: string }): Promise<AuthResult> {
    const { userId, password } = req;
    if (!userId || !password) return { ok: false, reason: 'invalid_request' };

    const user = await this.users.get(userId);

    // If account is frozen, block all login attempts - even with correct
    // credentials. This is the key security gate: once frozen, the account
    // can ONLY be unfrozen via the verification-code flow.
    if (user?.frozen) {
      return { ok: false, reason: 'account_frozen' };
    }

    // Rate limit check (short-term exponential backoff before freeze)
    const lockMs = await this.rateLimiter.checkLock(userId);
    if (lockMs > 0) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: lockMs };
    }

    if (!user) {
      await this.rateLimiter.recordFailure(userId, this.rateLimitConfig);
      return { ok: false, reason: 'user_not_found' };
    }

    const providedHash = hashPassword(password, user.salt);
    if (!safeEqual(providedHash, user.passwordHash)) {
      const lockDuration = this.rateLimiter.recordFailure(userId, this.rateLimitConfig);
      // After maxAttempts (3), freeze the account and issue a verification code.
      if (lockDuration > 0) {
        user.frozen = true;
        await this.users.put(user);
        this.sessions.deleteAllForUser(userId);
        this.issueVerificationCode(user);
        return { ok: false, reason: 'account_frozen' };
      }
      return { ok: false, reason: 'wrong_password' };
    }

    // Success: reset rate limiter, issue session
    await this.rateLimiter.reset(userId);
    return this.issueSession(user.userId, user.displayName);
  }

  // -- Biometric (fingerprint) login ---------------------------------------

  async loginBiometric(req: {
    userId: string;
    /** Challenge that was issued by the server (base64url). */
    challenge: string;
    /** Signature over the challenge bytes (base64). */
    signature: string;
    /** Algorithm used to sign. */
    algorithm: string;
  }): Promise<AuthResult> {
    const { userId, challenge, signature, algorithm } = req;
    if (!userId || !challenge || !signature) return { ok: false, reason: 'invalid_request' };

    const user = await this.users.get(userId);

    // If account is frozen, block all login attempts - even biometric.
    if (user?.frozen) {
      return { ok: false, reason: 'account_frozen' };
    }

    // Rate limit check
    const lockMs = await this.rateLimiter.checkLock(userId);
    if (lockMs > 0) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: lockMs };
    }

    if (!user) {
      await this.rateLimiter.recordFailure(userId, this.rateLimitConfig);
      return { ok: false, reason: 'user_not_found' };
    }

    if (!user.biometricPublicKey || !user.biometricAlgorithm) {
      return { ok: false, reason: 'biometric_not_enrolled' };
    }

    // The challenge must be one this server issued, unexpired and unused.
    // take() removes it, so a captured signature can never be replayed.
    const issued = await this.loginChallenges.take(challenge);
    if (!issued || this.now() >= issued.expiresAt) {
      return this.recordFailure(user, 'biometric_verification_failed');
    }

    // Verify the signature against the enrolled public key
    let verified = false;
    try {
      const spkiDer = Buffer.from(user.biometricPublicKey, 'base64');
      const publicKey = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });

      const challengeBytes = Buffer.from(challenge, 'utf8');
      const sigBytes = Buffer.from(signature, 'base64');

      if (algorithm === 'ecdsa-p256-sha256') {
        verified = verify(null, challengeBytes, publicKey as KeyObject, sigBytes);
      } else if (algorithm === 'rsa-pkcs1-sha256') {
        verified = verify('RSA-SHA256', challengeBytes, publicKey as KeyObject, sigBytes);
      } else {
        return { ok: false, reason: 'biometric_verification_failed' };
      }

      if (!verified) {
        const lockDuration = this.rateLimiter.recordFailure(userId, this.rateLimitConfig);
        if (lockDuration > 0) {
          user.frozen = true;
          await this.users.put(user);
          this.sessions.deleteAllForUser(userId);
          this.issueVerificationCode(user);
          return { ok: false, reason: 'account_frozen' };
        }
        return { ok: false, reason: 'biometric_verification_failed' };
      }
    } catch {
      const lockDuration = this.rateLimiter.recordFailure(userId, this.rateLimitConfig);
      if (lockDuration > 0) {
        user.frozen = true;
        await this.users.put(user);
        this.sessions.deleteAllForUser(userId);
        this.issueVerificationCode(user);
        return { ok: false, reason: 'account_frozen' };
      }
      return { ok: false, reason: 'biometric_verification_failed' };
    }

    // Success: reset rate limiter, issue session
    await this.rateLimiter.reset(userId);
    return this.issueSession(user.userId, user.displayName);
  }

  // -- Biometric challenge for login ----------------------------------------

  /**
   * Issue a fresh challenge for biometric login.
   * The challenge is a random nonce that the device signs with its private key.
   * It is stored so loginBiometric accepts it once, before it expires.
   */
  async issueBiometricChallenge(): Promise<{ challenge: string; expiresAt: number }> {
    const challenge = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + LOGIN_CHALLENGE_TTL_MS;
    await this.loginChallenges.put({ challenge, expiresAt });
    return { challenge, expiresAt };
  }

  // -- Enroll biometric public key for login -------------------------------

  /**
   * `userId` must come from a verified session (see auth/http.ts), never
   * from the request body: otherwise anyone could enroll a key for anyone.
   */
  async enrollBiometric(req: {
    userId: string;
    publicKey: string;
    algorithm: string;
  }): Promise<{ ok: true } | { ok: false; reason: AuthFailure }> {
    const { userId, publicKey, algorithm } = req;
    if (!userId || !publicKey || !algorithm) return { ok: false, reason: 'invalid_request' };
    if (!(SIGNATURE_ALGORITHMS as readonly string[]).includes(algorithm)) return { ok: false, reason: 'invalid_request' };
    try {
      createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    } catch {
      return { ok: false, reason: 'invalid_public_key' };
    }

    const user = await this.users.get(userId);
    if (!user) return { ok: false, reason: 'user_not_found' };

    user.biometricPublicKey = publicKey;
    user.biometricAlgorithm = algorithm;
    await this.users.put(user);
    return { ok: true };
  }

  // -- Session verification ------------------------------------------------

  async verifySession(token: string): Promise<{ ok: true; userId: string; displayName: string } | { ok: false; reason: AuthFailure }> {
    if (!token) return { ok: false, reason: 'session_invalid' };
    const session = await this.sessions.get(token);
    if (!session) return { ok: false, reason: 'session_invalid' };
    if (this.now() >= session.expiresAt) {
      await this.sessions.delete(token);
      return { ok: false, reason: 'session_expired' };
    }
    // Look up the user for the real display name.  A frozen account's
    // sessions stop working at once (this replaces deleting each session,
    // which Redis cannot do cheaply).
    const user = await this.users.get(session.userId);
    if (!user || user.frozen) return { ok: false, reason: 'session_invalid' };
    return { ok: true, userId: session.userId, displayName: user.displayName };
  }

  // -- Logout ---------------------------------------------------------------

  logout(token: string): void {
    this.sessions.delete(token);
  }

  // -- Helpers --------------------------------------------------------------

  private async issueSession(userId: string, displayName: string): Promise<AuthSuccess> {
    const now = this.now();
    const token = generateSessionToken();
    const expiresAt = now + this.sessionTtlMs;
    await this.sessions.put({ token, userId, issuedAt: now, expiresAt });
    return { ok: true, token, userId, displayName, expiresAt };
  }

  /**
   * Count a failed login.  Once the limit is reached the account is frozen
   * and a verification code is issued; otherwise `reason` is returned.
   */
  private async recordFailure(user: UserRecord, reason: AuthFailure): Promise<AuthResult> {
    const lockDuration = await this.rateLimiter.recordFailure(user.userId, this.rateLimitConfig);
    if (lockDuration > 0) {
      user.frozen = true;
      await this.users.put(user);
      await this.issueVerificationCode(user);
      return { ok: false, reason: 'account_frozen' };
    }
    return { ok: false, reason };
  }

  // -- Verification code (account freeze recovery) -------------------------

  /**
   * Issue a 6-digit verification code and "send" it to the user's phone.
   * In the demo the code is returned so the UI can display it (simulating
   * an SMS). In production this would send an actual SMS and return only
   * the masked phone number.
   */
  private async issueVerificationCode(user: { userId: string; phone: string }): Promise<string> {
    const code = generateVerificationCode();
    const now = this.now();
    await this.verificationCodes.put({
      userId: user.userId,
      code,
      issuedAt: now,
      expiresAt: now + VERIFICATION_CODE_TTL_MS,
      attempts: 0,
    });
    return code;
  }

  /**
   * Issue a verification code for a frozen account and return the masked
   * phone number so the UI can show where it was "sent".
   * Returns null if the user doesn't exist or isn't frozen.
   */
  async requestVerificationCode(userId: string): Promise<{ ok: true; maskedPhone: string; demoCode: string } | { ok: false; reason: AuthFailure }> {
    const user = await this.users.get(userId);
    if (!user) return { ok: false, reason: 'user_not_found' };
    if (!user.frozen) return { ok: false, reason: 'invalid_request' };
    const code = await this.issueVerificationCode(user);
    return { ok: true, maskedPhone: maskPhone(user.phone), demoCode: code };
  }

  /**
   * Verify a code submitted by the user. On success, unfreezes the account,
   * resets the rate limiter, and issues a fresh session.
   */
  async verifyCodeAndLogin(req: { userId: string; code: string }): Promise<VerifyCodeResult> {
    const { userId, code } = req;
    if (!userId || !code) return { ok: false, reason: 'invalid_request' };

    const user = await this.users.get(userId);
    if (!user) return { ok: false, reason: 'user_not_found' };
    if (!user.frozen) return { ok: false, reason: 'invalid_request' };

    const record = await this.verificationCodes.get(userId);
    if (!record) return { ok: false, reason: 'verification_code_invalid' };

    if (record.attempts >= MAX_VERIFICATION_ATTEMPTS) {
      await this.verificationCodes.delete(userId);
      return { ok: false, reason: 'verification_attempts_exhausted' };
    }

    if (!safeEqual(code, record.code)) {
      await this.verificationCodes.incrementAttempt(userId);
      const remaining = MAX_VERIFICATION_ATTEMPTS - (record.attempts + 1);
      if (remaining <= 0) {
        await this.verificationCodes.delete(userId);
        return { ok: false, reason: 'verification_attempts_exhausted' };
      }
      return { ok: false, reason: 'verification_code_invalid' };
    }

    // Code correct: unfreeze, clean up, issue session.
    await this.verificationCodes.delete(userId);
    user.frozen = false;
    await this.users.put(user);
    await this.rateLimiter.reset(userId);
    return this.issueSession(user.userId, user.displayName);
  }

  /**
   * Get the masked phone number for a frozen account (for the UI).
   */
  async getMaskedPhone(userId: string): Promise<string | null> {
    const user = await this.users.get(userId);
    if (!user) return null;
    return maskPhone(user.phone);
  }
}

// -- Demo user seeding ------------------------------------------------------

/**
 * Seed the user store with a demo user for testing.
 * In a real system users would register through a proper flow.
 */
export async function seedDemoUser(users: UserStore): Promise<void> {
  const existing = await users.get('demo-user');
  if (existing) return;
  const salt = generateSalt();
  const passwordHash = hashPassword('demo1234', salt);
  await users.put({
    userId: 'demo-user',
    passwordHash,
    salt,
    displayName: 'John Doe',
    biometricPublicKey: null,
    biometricAlgorithm: null,
    phone: '+65 9123 4567',
    frozen: false,
    createdAt: Date.now(),
  });
}

/** Mask a phone number, showing only the last 4 digits. */
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `**** ***${digits.slice(-4)}`;
}
