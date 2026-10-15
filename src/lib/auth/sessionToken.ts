/**
 * The current session token, readable outside React.
 *
 * AuthContext owns the session; it mirrors the token here so plain modules
 * (gateway client, chat and voice requests) can send it as X-Session-Token
 * without threading it through props.  When the server says the session has
 * ended, those modules report it and AuthContext logs out.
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

/**
 * Call with every response from the app's server.  Only a 401 marked
 * `WWW-Authenticate: Session` (the server's "log in again", see
 * unauthenticated() in src/server/auth/http.ts) ends the session; other 401s,
 * such as an expired voice-session token, do not.
 */
export function reportUnauthorized(response: Response): void {
  if (response.status === 401 && response.headers.get('WWW-Authenticate') === 'Session' && token) onUnauthorized?.();
}
