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
 *
 * Environment: none required.  Demo user is seeded on first request.
 */
import { AuthGateway } from './gateway';
import { seedDemoUser } from './gateway';
import { MemorySessionStore, MemoryUserStore, MemoryRateLimitStore } from './stores';

const MAX_BODY_BYTES = 8 * 1024;

const holder = globalThis as typeof globalThis & { __digibankAuthGateway?: AuthGateway; __digibankAuthSeeded?: boolean };

function getGateway(): AuthGateway {
  if (!holder.__digibankAuthGateway) {
    const users = new MemoryUserStore();
    const sessions = new MemorySessionStore();
    const rateLimiter = new MemoryRateLimitStore();
    holder.__digibankAuthGateway = new AuthGateway({ users, sessions, rateLimiter });

    // Seed demo user if not already done
    if (!holder.__digibankAuthSeeded) {
      holder.__digibankAuthSeeded = true;
      void seedDemoUser(users);
    }
  }
  return holder.__digibankAuthGateway;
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

  const gateway = getGateway();
  const result = await gateway.loginPassword({ userId, password });
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'rate_limited' ? 429
    : result.reason === 'user_not_found' || result.reason === 'wrong_password' ? 401
      : 400;
  return json(result, status);
}

// ── Biometric challenge for login ─────────────────────────────────────────

export async function biometricChallengeHandler(_request: Request): Promise<Response> {
  const gateway = getGateway();
  const { challenge, expiresAt } = gateway.issueBiometricChallenge();
  return json({ ok: true, challenge, expiresAt });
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

  const gateway = getGateway();
  const result = await gateway.loginBiometric({ userId, challenge, signature, algorithm });
  if (result.ok) {
    return json(result);
  }
  const status = result.reason === 'rate_limited' ? 429
    : result.reason === 'biometric_not_enrolled' ? 404
      : 401;
  return json(result, status);
}

// ── Enroll biometric public key ───────────────────────────────────────────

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

// ── Verify session ─────────────────────────────────────────────────────────

export async function verifySessionHandler(request: Request): Promise<Response> {
  if (request.method !== 'GET') return json({ ok: false, reason: 'invalid_request' }, 405);
  const token = getSessionToken(request);
  const gateway = getGateway();
  const result = gateway.verifySession(token);
  return json(result, result.ok ? 200 : 401);
}

// ── Logout ─────────────────────────────────────────────────────────────────

export async function logoutHandler(request: Request): Promise<Response> {
  const token = getSessionToken(request);
  const gateway = getGateway();
  gateway.logout(token);
  return json({ ok: true });
}
