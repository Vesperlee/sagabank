/**
 * The current session token, readable outside React.
 *
 * AuthContext owns the session; it mirrors the token here so plain modules
 * (gateway client, chat and voice requests) can send it as X-Session-Token
 * without threading it through props.  A 401 from any of those routes means
 * the session has ended, so they report it and AuthContext logs out.
 */
let token: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setSessionToken(value: string | null): void {
  token = value;
}

/** Headers to add to every request to the app's own server. */
export function sessionHeaders(): Record<string, string> {
  return token ? { 'X-Session-Token': token } : {};
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

/** Call with a response status; a 401 while signed in ends the session. */
export function reportUnauthorized(status: number): void {
  if (status === 401 && token) onUnauthorized?.();
}
