/**
 * Client-side calls to the authentication server.
 * Every failure comes back as { ok: false }: nothing here ever reports a
 * success it did not receive from the server.
 */
import { apiUrl } from '../apiBase';
import { sessionHeaders } from './sessionToken';

type Fail = { ok: false; reason: string; retryAfterMs?: number };

export type LoginResult = { ok: true; token: string; userId: string; displayName: string; expiresAt: number } | Fail;
export type BiometricChallengeResult = { ok: true; challenge: string; expiresAt: number } | Fail;
export type VerifyResult = { ok: true; userId: string; displayName: string } | Fail;
export type EnrollResult = { ok: true } | Fail;
export type RequestCodeResult = { ok: true; maskedPhone: string; demoCode: string } | Fail;
export type VerifyCodeResult = { ok: true; token: string; userId: string; displayName: string; expiresAt: number } | Fail;

async function post<T extends { ok: boolean }>(path: string, body: unknown): Promise<T | Fail> {
  try {
    const res = await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null) as (T | Fail | null);
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') return { ok: false, reason: `http_${res.status}` };
    if (!res.ok && data.ok) return { ok: false, reason: `http_${res.status}` };
    return data;
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

async function getWithToken<T extends { ok: boolean }>(path: string, token: string): Promise<T | Fail> {
  try {
    const res = await fetch(apiUrl(path), {
      method: 'GET',
      headers: { 'X-Session-Token': token },
    });
    const data = await res.json().catch(() => null) as (T | Fail | null);
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') return { ok: false, reason: `http_${res.status}` };
    return data;
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

async function postWithToken<T extends { ok: boolean }>(path: string, token: string): Promise<T | Fail> {
  try {
    const res = await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'X-Session-Token': token },
    });
    const data = await res.json().catch(() => null) as (T | Fail | null);
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') return { ok: false, reason: `http_${res.status}` };
    return data;
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

export const loginWithPassword = (userId: string, password: string) =>
  post<Extract<LoginResult, { ok: true }>>('/api/auth/login', { userId, password });

export const getBiometricChallenge = () =>
  post<Extract<BiometricChallengeResult, { ok: true }>>('/api/auth/biometric-challenge', {});

export const loginWithBiometric = (req: { userId: string; challenge: string; signature: string; algorithm: string }) =>
  post<Extract<LoginResult, { ok: true }>>('/api/auth/biometric-login', req);

/** Enrolls for the signed-in user (the server takes the user from the session token). */
export const enrollBiometricLogin = (req: { publicKey: string; algorithm: string }) =>
  post<Extract<EnrollResult, { ok: true }>>('/api/auth/enroll-biometric', req);

export const verifySession = (token: string) =>
  getWithToken<Extract<VerifyResult, { ok: true }>>('/api/auth/verify-session', token);

export const logout = (token: string) =>
  postWithToken<{ ok: true }>('/api/auth/logout', token);

export const requestVerificationCode = (userId: string) =>
  post<Extract<RequestCodeResult, { ok: true }>>('/api/auth/request-code', { userId });

export const verifyCodeAndLogin = (req: { userId: string; code: string }) =>
  post<Extract<VerifyCodeResult, { ok: true }>>('/api/auth/verify-code', req);

/** Plain-language text for auth failure codes. */
export function describeAuthFailure(reason: string): string {
  const map: Record<string, string> = {
    user_not_found: 'User ID not found. Please check and try again.',
    wrong_password: 'Incorrect password. Please try again.',
    rate_limited: 'Too many failed attempts. Please wait and try again.',
    account_frozen: 'Your account has been frozen due to too many failed login attempts. Please verify your identity with a code sent to your phone.',
    biometric_not_enrolled: 'Fingerprint login is not set up for this account. Please log in with your password first, then enroll biometric.',
    biometric_verification_failed: 'Fingerprint verification failed. Please try again.',
    session_invalid: 'Your session is invalid. Please log in again.',
    session_expired: 'Your session has expired. Please log in again.',
    verification_code_invalid: 'Incorrect verification code. Please try again.',
    verification_code_expired: 'Your verification code has expired. Please request a new one.',
    verification_attempts_exhausted: 'Too many incorrect verification attempts. Please request a new code.',
    network_error: 'The server could not be reached. Please check your connection.',
    unauthenticated: 'Your session has ended. Please log in again.',
    invalid_public_key: 'This device produced an invalid fingerprint key. Please try again.',
    store_unavailable: 'The sign-in service is temporarily unavailable. Please try again shortly.',
  };
  return map[reason] ?? 'Authentication failed. Please try again.';
}
