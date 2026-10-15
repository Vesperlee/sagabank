/**
 * Backend base URL for every app → server call.
 *
 * EXPO_PUBLIC_API_BASE_URL (e.g. https://sagabank-vesperlee-luna.expo.app or
 * http://192.168.1.20:8081, no trailing slash).  Empty = same origin, which
 * works in the browser.  The Android app has no "same origin", so the APK
 * build must set it.  EXPO_PUBLIC_ values are inlined at build time and are
 * public: never put a secret here.
 */
export function apiUrl(path: string): string {
  const base = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}
