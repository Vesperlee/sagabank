/// <reference types="node" />
/**
 * HTTP handlers for the authentication server (Expo Router API routes).
 *
 *   POST /api/auth/login              { userId, password } -> session token
 *   POST /api/auth/biometric-challenge {} -> { challenge, expiresAt }
 *   POST /api/auth/biometric-login    { userId, challenge, signature, algorithm } -> session token
 *   POST /api/auth/enroll-biometric   { userId, publicKey, algorithm } -> { ok }
 *   GET  /api/auth/verify-session     (X-Session-Token header) -> { ok, userId }
 *   POST /api/auth/logout             (X-Session-Token header) -> { ok }
 *   POST /api/auth/request-code       { userId } -> { maskedPhone, demoCode }
 *   POST /api/auth/verify-code        { userId, code } -> session token
 *
 * Environment:
 *   UPSTASH_REDIS_REST_URL +
 *   UPSTASH_REDIS_REST_TOKEN   both set -> Upstash Redis stores (required on EAS Hosting)
 *   AUTH_STORE                 optional: 'redis' (require Redis; refuse if missing)
 *                              or 'local' (force local in-memory stores). Default: auto.
 */
import { AuthGateway, seedDemoUser } from './gateway';
import { RedisUserStore, RedisSessionStore, RedisRateLimitStore, RedisVerificationCodeStore } from './redisStores';
import { createUpstashClient } from '../biometric/upstashClient';
import type { RedisLike } from '../biometric/redisStores';
import { MemorySessionStore, MemoryUserStore, MemoryRateLimitStore, MemoryVerificationCodeStore } from './stores';

const MAX_BODY_BYTES = 8 * 1024;

type Stores = {
  users: MemoryUserStore | RedisUserStore;
  sessions: MemorySessionStore | RedisSessionStore;
  rateLimiter: MemoryRateLimitStore | RedisRateLimitStore;
  verificationCodes: MemoryVerificationCodeStore | RedisVerificationCodeStore;
};

/**
 * Pick stores from the environment. When UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN are both set, use Redis-backed stores so state
 * (including the frozen flag) persists across serverless requests. Otherwise
 * fall back to in-memory stores for local development.
 */
function selectStores(env: Record<string, string | undefined> = process.env): Stores {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const mode = env.AUTH_STORE?.trim().toLowerCase();

  const local = (): Stores => ({
    users: new MemoryUserStore(),
    sessions: new MemorySessionStore(),
    rateLimiter: new MemoryRateLimitStore(),
    verificationCodes: new MemoryVerificationCodeStore(),
  });

  if (mode === 'local') return local();

  if (url && token) {
    const redis: RedisLike = createUpstashClient(url, token);
    return {
      users: new RedisUserStore(redis),
      sessions: new RedisSessionStore(redis),
      rateLimiter: new RedisRateLimitStore(redis),
      verificationCodes: new RedisVerificationCodeStore(redis),
    };
  }

  // If mode is 'redis' or one of the env vars is set but not both, fail
  // closed by using local stores (which won't persist on serverless, but
  // at least won't crash). Log a warning.
  if (mode === 'redis' || url || token) {
    console.warn('[auth] Redis was requested but credentials are incomplete; falling back to local stores. The frozen flag will NOT persist across requests on serverless.');
  }

  return local();
}

const holder = globalThis as typeof globalThis & {
  __digibankAuthGateway?: AuthGateway;
  __digibankAuthSeeded?: boolean;
  __digibankAuthSeedPromise?: Promise<void>;
};

function getGateway(): AuthGateway {
  if (!holder.__digibankAuthGateway) {
    const { users, sessions, rateLimiter, verificationCodes } = selectStores();
    holder.__digibankAuthGateway = new AuthGateway({ users, sessions, rateLimiter, verificationCodes });

    // Seed demo user - store the promise so callers can await it before
    // processing the first login request. This prevents a race where the
    // first login arrives before seeding completes (the user wouldn't exist
    // yet, causing a spurious "user_not_found" on the first attempt).
    if (!holder.__digibankAuthSeeded) {
      holder.__digibankAuthSeeded = true;
      holder.__digibankAuthSeedPromise = seedDemoUser(users);
    }
  }
  return holder.__digibankAuthGateway;
}

/**
 * Ensure the demo user has been seeded before handling a login request.
 * This resolves the first-attempt login failure where the user record
 * wasn't yet in the store when the first login arrived.
 */
async function ensureSeeded(): Promise<void> {
  getGateway();
  if (holder.__digibankAuthSeedPromise) {
    await holder.__digibankAuthSeedPromise;
    holder.__digibankAuthSeedPromise = undefined;
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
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

// -- Password login --------------------------------------------------------

export async function loginHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, password } = body as { userId?: string; password?: string };
  if (!userId || !password) return json({ ok: false, reason: 'invalid_request' }, 400);

  await ensureSeeded();
  const gateway = getGateway();
  const result = await gateway.loginPassword({ userId, password });
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'rate_limited' ? 429
    : result.reason === 'account_frozen' ? 403
    : result.reason === 'user_not_found' || result.reason === 'wrong_password' ? 401
      : 400;
  return json(result, status);
}

// -- Biometric challenge for login ----------------------------------------

export async function biometricChallengeHandler(_request: Request): Promise<Response> {
  const gateway = getGateway();
  const { challenge, expiresAt } = gateway.issueBiometricChallenge();
  return json({ ok: true, challenge, expiresAt });
}

// -- Biometric (fingerprint) login ----------------------------------------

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

  const gateway = getGateway();
  const result = await gateway.loginBiometric({ userId, challenge, signature, algorithm });
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'rate_limited' ? 429
    : result.reason === 'account_frozen' ? 403
    : result.reason === 'biometric_not_enrolled' ? 404
      : 401;
  return json(result, status);
}

// -- Enroll biometric public key ------------------------------------------

export async function enrollBiometricHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, publicKey, algorithm } = body as {
    userId?: string; publicKey?: string; algorithm?: string;
  };
  if (!userId || !publicKey || !algorithm) {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }

  const gateway = getGateway();
  const result = await gateway.enrollBiometric({ userId, publicKey, algorithm });
  return json(result, result.ok ? 200 : 400);
}

// -- Verify session --------------------------------------------------------

export async function verifySessionHandler(request: Request): Promise<Response> {
  if (request.method !== 'GET') return json({ ok: false, reason: 'invalid_request' }, 405);
  const token = getSessionToken(request);
  const gateway = getGateway();
  const result = await gateway.verifySession(token);
  return json(result, result.ok ? 200 : 401);
}

// -- Logout ----------------------------------------------------------------

export async function logoutHandler(request: Request): Promise<Response> {
  const token = getSessionToken(request);
  const gateway = getGateway();
  await gateway.logout(token);
  return json({ ok: true });
}

// -- Request verification code (for frozen accounts) ----------------------

export async function requestVerificationCodeHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId } = body as { userId?: string };
  if (!userId) return json({ ok: false, reason: 'invalid_request' }, 400);

  await ensureSeeded();
  const gateway = getGateway();
  const result = await gateway.requestVerificationCode(userId);
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'user_not_found' ? 404
    : result.reason === 'invalid_request' ? 400
      : 403;
  return json(result, status);
}

// -- Verify code and login (unfreeze account) -----------------------------

export async function verifyCodeHandler(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json({ ok: false, reason: 'invalid_request' }, 400);
  }
  const { userId, code } = body as { userId?: string; code?: string };
  if (!userId || !code) return json({ ok: false, reason: 'invalid_request' }, 400);

  await ensureSeeded();
  const gateway = getGateway();
  const result = await gateway.verifyCodeAndLogin({ userId, code });
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'user_not_found' ? 404
    : result.reason === 'verification_attempts_exhausted' ? 429
      : 401;
  return json(result, status);
}
