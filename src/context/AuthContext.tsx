/**
 * Authentication context.
 *
 * Manages the user's session state: loading, unauthenticated, or authenticated.
 * Provides login (password + biometric), session verification, and logout.
 *
 * The session userId is exposed so the biometric transaction gateway can bind
 * critical-action challenges to the SAME identity that was verified at login.
 * This ensures a transfer can only be signed under the logged-in user.
 *
 * Session token persistence: stored in localStorage on web.  On native, we
 * use AsyncStorage via a dynamic import to avoid bundling issues on web.
 * A production native app should use expo-secure-store instead.
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  describeAuthFailure, enrollBiometricLogin, getBiometricChallenge, loginWithBiometric, loginWithPassword, logout, verifySession,
} from '../lib/auth/authClient';
import { createWebCryptoMockSigner } from '../lib/biometric/webCryptoMockSigner';
import type { BiometricSigner } from '../lib/biometric/signer';

export type AuthStatus = 'loading' | 'unauthenticated' | 'authenticated';

export type AuthState = {
  status: AuthStatus;
  userId: string | null;
  displayName: string | null;
  token: string | null;
  /** Log in with userId + password. */
  login: (userId: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  /** Log in with fingerprint biometric. */
  loginWithFingerprint: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Enroll the current device's public key for fingerprint login. */
  enrollBiometric: () => Promise<{ ok: boolean; error?: string }>;
  /** Log out and invalidate the session. */
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

const STORAGE_KEY = 'digibank_session_token';
const USERID_KEY = 'digibank_session_userId';

// ── Storage helpers (web localStorage / native AsyncStorage) ──────────────

async function saveSession(token: string, userId: string): Promise<void> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, token);
      window.localStorage.setItem(USERID_KEY, userId);
    } else {
      const AsyncStorage = await import('@react-native-async-storage/async-storage' as string).catch(() => null);
      if (AsyncStorage) {
        await AsyncStorage.setItem(STORAGE_KEY, token);
        await AsyncStorage.setItem(USERID_KEY, userId);
      }
    }
  } catch { /* non-critical */ }
}

async function loadStoredSession(): Promise<{ token: string; userId: string } | null> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const token = window.localStorage.getItem(STORAGE_KEY);
      const userId = window.localStorage.getItem(USERID_KEY);
      if (token && userId) return { token, userId };
    } else {
      const AsyncStorage = await import('@react-native-async-storage/async-storage' as string).catch(() => null);
      if (AsyncStorage) {
        const [token, userId] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEY),
          AsyncStorage.getItem(USERID_KEY),
        ]);
        if (token && userId) return { token, userId };
      }
    }
  } catch { /* non-critical */ }
  return null;
}

async function clearStoredSession(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(USERID_KEY);
    } else {
      const AsyncStorage = await import('@react-native-async-storage/async-storage' as string).catch(() => null);
      if (AsyncStorage) {
        await AsyncStorage.removeItem(STORAGE_KEY);
        await AsyncStorage.removeItem(USERID_KEY);
      }
    }
  } catch { /* non-critical */ }
}

// ── Fingerprint scanner (expo-local-authentication) ────────────────────────

async function scanFingerprint(promptMessage: string): Promise<boolean> {
  try {
    const LocalAuthentication = await import('expo-local-authentication' as string).catch(() => null);
    if (LocalAuthentication && typeof LocalAuthentication.authenticateAsync === 'function') {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage,
        cancelLabel: 'Cancel',
        fallbackLabel: 'Use Password',
        disableDeviceFallback: false,
      });
      return result.success === true;
    }
  } catch { /* not available on web */ }
  // On web, return true — the UI handles the interaction gate.
  return true;
}

async function hasBiometricHardware(): Promise<boolean> {
  try {
    const LocalAuthentication = await import('expo-local-authentication' as string).catch(() => null);
    if (LocalAuthentication && typeof LocalAuthentication.hasHardwareAsync === 'function') {
      const types = await LocalAuthentication.supportedAuthenticationTypesAsync?.().catch(() => []);
      // type 1 = fingerprint
      return Array.isArray(types) && types.length > 0;
    }
  } catch { /* not available */ }
  // On web, report false (no native fingerprint hardware).
  return false;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [userId, setUserId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const initRef = useRef(false);

  // On mount: check for a stored session token and verify it with the server.
  useEffect(() => {
    let active = true;
    (async () => {
      const stored = await loadStoredSession();
      if (!active) return;
      if (!stored) {
        setStatus('unauthenticated');
        return;
      }
      const result = await verifySession(stored.token);
      if (!active) return;
      if (result.ok) {
        tokenRef.current = stored.token;
        setUserId(stored.userId);
        setDisplayName(result.userId === stored.userId ? stored.userId : null);
        setStatus('authenticated');
      } else {
        await clearStoredSession();
        setStatus('unauthenticated');
      }
    })();
    return () => { active = false; };
  }, []);

  const login = useCallback(async (uid: string, password: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await loginWithPassword(uid, password);
    if (result.ok) {
      tokenRef.current = result.token;
      setUserId(result.userId);
      setDisplayName(result.displayName);
      setStatus('authenticated');
      await saveSession(result.token, result.userId);
      return { ok: true };
    }
    return { ok: false, error: describeAuthFailure(result.reason) };
  }, []);

  const enrollBiometric = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!tokenRef.current || !userId) {
      return { ok: false, error: 'You must be logged in to enroll biometric login.' };
    }

    // Prompt for fingerprint to confirm the user's identity before enrolling.
    const scanned = await scanFingerprint('Verify your fingerprint to enable fingerprint login');
    if (!scanned) {
      return { ok: false, error: 'Fingerprint verification was cancelled or failed.' };
    }

    // Generate a key pair and enroll the public key with the server.
    const signer = createWebCryptoMockSigner();
    if (!(await signer.isAvailable())) {
      return { ok: false, error: 'Biometric signing is not available on this device.' };
    }
    try {
      const key = await signer.enroll();
      const result = await enrollBiometricLogin({
        userId,
        publicKey: key.publicKey,
        algorithm: key.algorithm,
      });
      if (!result.ok) {
        return { ok: false, error: describeAuthFailure(result.reason) };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Enrollment failed.' };
    }
  }, [userId]);

  const loginWithFingerprint = useCallback(async (uid: string): Promise<{ ok: boolean; error?: string }> => {
    // 1. Get a challenge from the server.
    const challengeResult = await getBiometricChallenge();
    if (!challengeResult.ok) {
      return { ok: false, error: describeAuthFailure(challengeResult.reason) };
    }

    // 2. Prompt the user for fingerprint.
    const scanned = await scanFingerprint('Scan your fingerprint to log in');
    if (!scanned) {
      return { ok: false, error: 'Fingerprint verification was cancelled or failed.' };
    }

    // 3. Sign the challenge with the device's key pair.
    //    For the demo, we use the WebCrypto mock signer.  On a real device,
    //    this would use the Android Keystore / iOS Secure Enclave signer.
    const signer = createWebCryptoMockSigner();
    if (!(await signer.isAvailable())) {
      return { ok: false, error: 'Biometric signing is not available on this device. Please use password login.' };
    }
    let signature: string;
    try {
      await signer.enroll(); // Generate a key pair (in a real system this would be persistent)
      signature = await signer.sign(challengeResult.challenge);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Signing failed.' };
    }

    // 4. Send the signature to the server for verification.
    const loginResult = await loginWithBiometric({
      userId: uid,
      challenge: challengeResult.challenge,
      signature,
      algorithm: signer.algorithm,
    });
    if (loginResult.ok) {
      tokenRef.current = loginResult.token;
      setUserId(loginResult.userId);
      setDisplayName(loginResult.displayName);
      setStatus('authenticated');
      await saveSession(loginResult.token, loginResult.userId);
      return { ok: true };
    }
    return { ok: false, error: describeAuthFailure(loginResult.reason) };
  }, []);

  const logoutFn = useCallback(async (): Promise<void> => {
    const token = tokenRef.current;
    if (token) {
      await logout(token);
    }
    tokenRef.current = null;
    setUserId(null);
    setDisplayName(null);
    setStatus('unauthenticated');
    await clearStoredSession();
  }, []);

  return (
    <AuthContext.Provider value={{ status, userId, displayName, token: tokenRef.current, login, loginWithFingerprint, enrollBiometric, logout: logoutFn }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
