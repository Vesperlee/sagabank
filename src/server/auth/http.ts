/// <reference types="node" />
/**
 * HTTP handlers for the authentication server (Expo Router API routes).
 *
 *   POST /api/auth/login              { userId, password } -> session token
 *   POST /api/auth/biometric-challenge {} -> { challenge, expiresAt }
 *   POST /api/auth/biometric-login    { userId, challenge, signature, algorithm } -> session token
 *   POST /api/auth/enroll-biometric   (X-Session-Token) { publicKey, algorithm } -> { ok }
 *   GET  /api/auth/verify-session     (X-Session-Token header) -> { ok, userId, displayName }
 *   POST /api/auth/logout             (X-Session-Token header) -> { ok }
 *   POST /api/auth/request-code       { userId } -> { maskedPhone, demoCode }   (frozen accounts only)
 *   POST /api/auth/verify-code        { userId, code } -> session token, unfreezes the account
 *
 * Every other server route that needs a signed-in user calls
 * authenticateRequest() from here.
 *
 * Storage: with UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN set (as on
 * EAS Hosting), users, sessions and login challenges live in Redis, so every
 * server instance sees the same sessions.  Otherwise they are in memory.  The
 * same BIOMETRIC_STORE setting as the biometric gateway applies: 'local'
 * forces memory, and 'redis' or a half-set config fails closed.
 * The demo user is seeded on first use.
 */
import { createUpstashClient } from '../biometric/upstashClient';
import type { RedisLike } from '../biometric/redisStores';
import { StoreUnavailableError } from '../biometric/stores';
import { AuthGateway, seedDemoUser } from './gateway';
import {
  RedisLoginChallengeStore, RedisRateLimitStore, RedisSessionStore, RedisUserStore, RedisVerificationCodeStore,
} from './redisStores';
import {
  MemoryLoginChallengeStore, MemoryRateLimitStore, MemorySessionStore, MemoryUserStore, MemoryVerificationCodeStore,
  type LoginChallengeStore, type RateLimitStore, type SessionStore, type UserStore, type VerificationCodeStore,
} from './stores';

const MAX_BODY_BYTES = 8 * 1024;

type AuthStores = {
  kind: 'redis' | 'local' | 'unavailable';
  users: UserStore;
  sessions: SessionStore;
  loginChallenges: LoginChallengeStore;
  rateLimiter: RateLimitStore;
  verificationCodes: VerificationCodeStore;
};

const unavailable = (): never => { throw new StoreUnavailableError('Auth store is not configured.'); };

/** Same selection rules as the biometric gateway's selectStores(). */
export function selectAuthStores(env: Record<string, string | undefined> = process.env, makeRedis?: (url: string, token: string) => RedisLike): AuthStores {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const mode = env.BIOMETRIC_STORE?.trim().toLowerCase();
  const local = (): AuthStores => ({
    kind: 'local', users: new MemoryUserStore(), sessions: new MemorySessionStore(), loginChallenges: new MemoryLoginChallengeStore(),
    rateLimiter: new MemoryRateLimitStore(), verificationCodes: new MemoryVerificationCodeStore(),
  });
  if (mode === 'local') return local();
  if (url && token) {
    const redis = (makeRedis ?? createUpstashClient)(url, token);
    return {
      kind: 'redis', users: new RedisUserStore(redis), sessions: new RedisSessionStore(redis), loginChallenges: new RedisLoginChallengeStore(redis),
      rateLimiter: new RedisRateLimitStore(redis), verificationCodes: new RedisVerificationCodeStore(redis),
    };
  }
  if (mode === 'redis' || url || token) {
    return {
      kind: 'unavailable',
      users: { get: async () => unavailable(), put: async () => unavailable() },
      sessions: { get: async () => unavailable(), put: async () => unavailable(), delete: async () => unavailable() },
      loginChallenges: { put: async () => unavailable(), take: async () => unavailable() },
      rateLimiter: { checkLock: async () => unavailable(), recordFailure: async () => unavailable(), reset: async () => unavailable() },
      verificationCodes: { put: async () => unavailable(), get: async () => unavailable(), delete: async () => unavailable(), incrementAttempt: async () => unavailable() },
    };
  }
  return local();
}

const holder = globalThis as typeof globalThis & { __sagabankAuthGateway?: { gateway: AuthGateway; seeded: Promise<void> } };

/**
 * Process-wide gateway (each API route is bundled separately, so share it via
 * globalThis).  Every caller awaits the demo-user seed, so the first login
 * never races it.
 */
async function getGateway(): Promise<AuthGateway> {
  if (!holder.__sagabankAuthGateway) {
    const { users, sessions, loginChallenges, rateLimiter, verificationCodes } = selectAuthStores();
    const gateway = new AuthGateway({ users, sessions, loginChallenges, rateLimiter, verificationCodes });
    // Seeding retries on the next request if the store was unavailable.
    const seeded = seedDemoUser(users).catch((err) => {
      holder.__sagabankAuthGateway = undefined;
      throw err;
    });
    holder.__sagabankAuthGateway = { gateway, seeded };
  }
  await holder.__sagabankAuthGateway.seeded;
  return holder.__sagabankAuthGateway.gateway;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

/** Store errors become 503; anything else unexpected is a 500.  Never a pass. */
function failure(err: unknown): Response {
  return err instanceof StoreUnavailableError
    ? json({ ok: false, reason: 'store_unavailable' }, 503)
    : json({ ok: false, reason: 'internal_error' }, 500);
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method !== 'POST') throw new RangeError('method');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new RangeError('size');
  return JSON.parse(text);
}

function getSessionToken(request: Request): string {
  return request.headers.get('X-Session-Token') ?? '';
}

// ── Session check for other routes ────────────────────────────────────────

export type Authenticated = { userId: string };

/**
 * The signed-in user for this request (from its X-Session-Token header), or
 * null when the token is missing, unknown or expired.  Throws
 * StoreUnavailableError when the session store cannot be reached, so callers
 * fail closed.
 */
export async function authenticateRequest(request: Request): Promise<Authenticated | null> {
  const token = getSessionToken(request);
  if (!token) return null;
  const result = await (await getGateway()).verifySession(token);
  return result.ok ? { userId: result.userId } : null;
}

/**
 * Standard 401 for a request without a valid session.  The WWW-Authenticate
 * header tells the app this 401 means "log in again" (other 401s, such as an
 * expired voice-session token, do not end the login).
 */
export function unauthenticated(): Response {
  return json({ ok: false, reason: 'unauthenticated', error: 'Please log in again.' }, 401, { 'WWW-Authenticate': 'Session' });
}

/** 503 when the session store cannot be reached: fail closed, never a pass. */
export function sessionCheckUnavailable(): Response {
  return json({ ok: false, reason: 'store_unavailable', error: 'Your sign-in could not be checked. Please try again shortly.' }, 503);
}

// ── Password login ───────────────────────────────────────────────────────

export async function loginHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, password } = body as { userId?: string; password?: string };
  if (!userId || !password) return json({ ok: false, reason: 'invalid_request' }, 400);

  try {
    const result = await (await getGateway()).loginPassword({ userId, password });
    if (result.ok) return json(result);
    const status = result.reason === 'rate_limited' ? 429
      : result.reason === 'account_frozen' ? 403
      : result.reason === 'user_not_found' || result.reason === 'wrong_password' ? 401
        : 400;
    return json(result, status);
  } catch (err) {
    return failure(err);
  }
}

// ── Biometric challenge for login ─────────────────────────────────────────

export async function biometricChallengeHandler(_request: Request): Promise<Response> {
  try {
    const { challenge, expiresAt } = await (await getGateway()).issueBiometricChallenge();
    return json({ ok: true, challenge, expiresAt });
  } catch (err) {
    return failure(err);
  }
}

// ── Biometric (fingerprint) login ─────────────────────────────────────────

export async function biometricLoginHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, challenge, signature, algorithm } = body as {
    userId?: string; challenge?: string; signature?: string; algorithm?: string;
  };
  if (!userId || !challenge || !signature || !algorithm) {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }

  try {
    const result = await (await getGateway()).loginBiometric({ userId, challenge, signature, algorithm });
    if (result.ok) return json(result);
    const status = result.reason === 'rate_limited' ? 429
      : result.reason === 'account_frozen' ? 403
      : result.reason === 'biometric_not_enrolled' ? 404
        : 401;
    return json(result, status);
  } catch (err) {
    return failure(err);
  }
}

// ── Enroll biometric public key ───────────────────────────────────────────

/** Requires a session: the key is enrolled for the session's user only. */
export async function enrollBiometricHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { publicKey, algorithm } = body as { publicKey?: string; algorithm?: string };
  if (!publicKey || !algorithm) return json({ ok: false, reason: 'invalid_request' }, 400);

  try {
    const auth = await authenticateRequest(request);
    if (!auth) return unauthenticated();
    const result = await (await getGateway()).enrollBiometric({ userId: auth.userId, publicKey, algorithm });
    return json(result, result.ok ? 200 : 400);
  } catch (err) {
    return failure(err);
  }
}

// ── Verify session ─────────────────────────────────────────────────────────

export async function verifySessionHandler(request: Request): Promise<Response> {
  if (request.method !== 'GET') return json({ ok: false, reason: 'invalid_request' }, 405);
  try {
    const result = await (await getGateway()).verifySession(getSessionToken(request));
    return json(result, result.ok ? 200 : 401);
  } catch (err) {
    return failure(err);
  }
}

// ── Logout ─────────────────────────────────────────────────────────────────

export async function logoutHandler(request: Request): Promise<Response> {
  try {
    await (await getGateway()).logout(getSessionToken(request));
    return json({ ok: true });
  } catch (err) {
    return failure(err);
  }
}

// ── Request verification code (for frozen accounts) ──────────────────────

export async function requestVerificationCodeHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId } = body as { userId?: string };
  if (!userId) return json({ ok: false, reason: 'invalid_request' }, 400);

  try {
    const result = await (await getGateway()).requestVerificationCode(userId);
    if (result.ok) return json(result);
    const status = result.reason === 'user_not_found' ? 404
      : result.reason === 'invalid_request' ? 400
        : 403;
    return json(result, status);
  } catch (err) {
    return failure(err);
  }
}

// ── Verify code and login (unfreeze account) ─────────────────────────────

export async function verifyCodeHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, code } = body as { userId?: string; code?: string };
  if (!userId || !code) return json({ ok: false, reason: 'invalid_request' }, 400);

  try {
    const result = await (await getGateway()).verifyCodeAndLogin({ userId, code });
    if (result.ok) return json(result);
    const status = result.reason === 'user_not_found' ? 404
      : result.reason === 'verification_attempts_exhausted' ? 429
        : 401;
    return json(result, status);
  } catch (err) {
    return failure(err);
  }
}
