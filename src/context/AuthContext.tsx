/**
 * Authentication context.
 *
 * Manages the user's session state: unauthenticated, authenticated, or
 * frozen (too many failed logins).  Provides login (password + biometric),
 * verification code recovery, and logout.
 *
 * The session userId is exposed so the biometric transaction gateway can bind
 * critical-action challenges to the SAME identity that was verified at login.
 * This ensures a transfer can only be signed under the logged-in user.
 *
 * Security: the session token lives only in React state (in-memory).  It is
 * NOT persisted to localStorage or AsyncStorage.  This means that every page
 * reload clears the token, forcing the user to log in again.  This is an
 * intentional security feature: a page refresh or accidental closure always
 * returns to the login screen, preventing stale session reuse.
 */
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  describeAuthFailure, enrollBiometricLogin, getBiometricChallenge, loginWithBiometric, loginWithPassword, logout, requestVerificationCode, verifyCodeAndLogin,
} from '../lib/auth/authClient';
import { setSessionToken, setUnauthorizedHandler } from '../lib/auth/sessionToken';
import { createWebCryptoMockSigner } from '../lib/biometric/webCryptoMockSigner';
import { promptDeviceBiometric } from '../lib/biometric/localPrompt';

export type AuthStatus = 'loading' | 'unauthenticated' | 'authenticated' | 'frozen';

export type AuthState = {
  status: AuthStatus;
  userId: string | null;
  displayName: string | null;
  token: string | null;
  /** The masked phone number for the frozen account (for display). */
  maskedPhone: string | null;
  /** Demo verification code (shown only in demo mode). */
  demoCode: string | null;
  /** Log in with userId + password. */
  login: (userId: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  /** Log in with fingerprint biometric. */
  loginWithFingerprint: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Enroll the current device's public key for fingerprint login. */
  enrollBiometric: () => Promise<{ ok: boolean; error?: string }>;
  /** Log out and invalidate the session. */
  logout: () => Promise<void>;
  /** Request a verification code for a frozen account. */
  requestCode: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Verify a code and log in (unfreezes the account). */
  verifyCode: (userId: string, code: string) => Promise<{ ok: boolean; error?: string }>;
  /** Reset back to the login screen from the frozen state. */
  resetFrozen: () => void;
};

const AuthContext = createContext<AuthState | null>(null);

const STORAGE_KEY = 'sagabank_session_token';
const USERID_KEY = 'sagabank_session_userId';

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

/** Native: the system fingerprint prompt, failing closed.  Web: the user's tap on the button is the gate. */
function scanFingerprint(promptMessage: string): Promise<boolean> {
  return promptDeviceBiometric(promptMessage, 'Use Password');
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('unauthenticated');
  const [userId, setUserId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [maskedPhone, setMaskedPhone] = useState<string | null>(null);
  const [demoCode, setDemoCode] = useState<string | null>(null);

  // Security feature: do NOT persist the session across page reloads.
  // When the page is reloaded, the user must log in again.  The token
  // lives only in React state (in-memory), so it is lost on refresh.
  // This ensures a reload always returns to the login screen.

  const login = useCallback(async (uid: string, password: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await loginWithPassword(uid, password);
    if (result.ok) {
      setSessionToken(result.token);
      setToken(result.token);
      setUserId(result.userId);
      setDisplayName(result.displayName);
      setStatus('authenticated');
      return { ok: true };
    }
    // If the account is frozen, transition to the frozen state.
    if (result.reason === 'account_frozen') {
      setUserId(uid);
      setMaskedPhone(null);
      setDemoCode(null);
      setStatus('frozen');
      // Auto-request a verification code so the UI can display it immediately.
      const codeResult = await requestVerificationCode(uid);
      if (codeResult.ok) {
        setMaskedPhone(codeResult.maskedPhone);
        setDemoCode(codeResult.demoCode);
      }
      return { ok: false, error: describeAuthFailure('account_frozen') };
    }
    return { ok: false, error: describeAuthFailure(result.reason) };
  }, []);

  const enrollBiometric = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!token || !userId) {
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
  }, [userId, token]);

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
      signature = await signer.sign(challengeResult.challenge, 'Sign in to sagabank');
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
      setSessionToken(loginResult.token);
      setToken(loginResult.token);
      setUserId(loginResult.userId);
      setDisplayName(loginResult.displayName);
      setStatus('authenticated');
      return { ok: true };
    }
    // If the account is frozen, transition to the frozen state.
    if (loginResult.reason === 'account_frozen') {
      setUserId(uid);
      setMaskedPhone(null);
      setDemoCode(null);
      setStatus('frozen');
      const codeResult = await requestVerificationCode(uid);
      if (codeResult.ok) {
        setMaskedPhone(codeResult.maskedPhone);
        setDemoCode(codeResult.demoCode);
      }
      return { ok: false, error: describeAuthFailure('account_frozen') };
    }
    return { ok: false, error: describeAuthFailure(loginResult.reason) };
  }, []);

  /** Forget the session locally (the server side is already gone or being deleted). */
  const endSession = useCallback(async (): Promise<void> => {
    setSessionToken(null);
    setToken(null);
    setUserId(null);
    setDisplayName(null);
    setMaskedPhone(null);
    setDemoCode(null);
    setStatus('unauthenticated');
  }, []);

  const logoutFn = useCallback(async (): Promise<void> => {
    if (token) {
      await logout(token);
    }
    await endSession();
  }, [token, endSession]);

  // The server says the session ended (expired, or the account was frozen).
  useEffect(() => {
    setUnauthorizedHandler(() => { void endSession(); });
    return () => setUnauthorizedHandler(null);
  }, [endSession]);

  const requestCode = useCallback(async (uid: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await requestVerificationCode(uid);
    if (result.ok) {
      setMaskedPhone(result.maskedPhone);
      setDemoCode(result.demoCode);
      return { ok: true };
    }
    return { ok: false, error: describeAuthFailure(result.reason) };
  }, []);

  const verifyCode = useCallback(async (uid: string, code: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await verifyCodeAndLogin({ userId: uid, code });
    if (result.ok) {
      setSessionToken(result.token);
      setToken(result.token);
      setUserId(result.userId);
      setDisplayName(result.displayName);
      setMaskedPhone(null);
      setDemoCode(null);
      setStatus('authenticated');
      return { ok: true };
    }
    return { ok: false, error: describeAuthFailure(result.reason) };
  }, []);

  const resetFrozen = useCallback(() => {
    setUserId(null);
    setMaskedPhone(null);
    setDemoCode(null);
    setStatus('unauthenticated');
  }, []);

  return (
    <AuthContext.Provider value={{ status, userId, displayName, token, maskedPhone, demoCode, login, loginWithFingerprint, enrollBiometric, logout: logoutFn, requestCode, verifyCode, resetFrozen }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
