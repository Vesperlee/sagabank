/**
 * Layer 4 — Fail Closed.
 *
 * If any security layer throws, times out, or returns something unparseable,
 * the request is treated as rejected with a fixed safe message.  Never
 * defaults to letting the request through.
 *
 * This module provides:
 *   - `SAFE_REFUSAL` — the fixed safe message (from config).
 *   - `failClosed()` — wraps an async operation, catching any error and
 *     returning a fixed refusal instead.
 *   - `reject()` — builds a standard rejection result.
 */

import { SAFE_REFUSAL_MESSAGE } from './config';

/** The fixed rejection result — used everywhere a layer fails. */
export type SecurityRejection = {
  rejected: true;
  message: string;
};

/** Create a standard security rejection. */
export function reject(message: string = SAFE_REFUSAL_MESSAGE): SecurityRejection {
  return { rejected: true, message };
}

/**
 * Wrap an async operation with fail-closed semantics.
 *
 * If the operation throws, returns a rejection with the safe message.
 * If the operation returns null or undefined, returns a rejection.
 * Otherwise returns the operation's result.
 *
 * @param fn - async function to wrap
 * @returns the result of fn, or a SecurityRejection if it failed
 */
export async function failClosed<T>(
  fn: () => Promise<T | null | undefined>,
): Promise<T | SecurityRejection> {
  try {
    const result = await fn();
    if (result === null || result === undefined) {
      return reject();
    }
    return result;
  } catch {
    // Log the error for server-side debugging, but never expose details
    // to the client.  The safe message is always returned.
    // (Stage 2 will add structured logging here.)
    return reject();
  }
}

/**
 * Type guard — check if a result is a security rejection.
 */
export function isRejection(value: unknown): value is SecurityRejection {
  return value !== null &&
    typeof value === 'object' &&
    'rejected' in value &&
    (value as SecurityRejection).rejected === true;
}
