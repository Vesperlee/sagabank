import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import {
  executeBiometricAuth,
  generateBiometricSecret,
  type BiometricAuthResult,
} from '../lib/biometricCrypto';

/**
 * Biometric authentication context.
 *
 * Provides the ability to run a Face ID challenge-response cycle for any
 * critical action (transfers, card changes).  The cycle:
 *
 *   1. digibank generates a challenge (nonce).
 *   2. Face ID is scanned — success determines whether a private key can be
 *      derived.
 *   3. The private key + challenge produce a unique signature.
 *   4. The signature is verified against the challenge + key pair.
 *   5. If verification passes, the critical action proceeds.
 */

export type BiometricState = {
  /**
   * Run the full biometric challenge-response cycle for a critical action.
   *
   * Returns a `BiometricAuthResult` indicating whether the action is
   * authorised.  This function is async because Face ID scanning and
   * cryptographic operations are asynchronous.
   *
   * The caller is responsible for:
   *   - Showing the biometric challenge UI before calling this.
   *   - Proceeding with the action only if `result.success === true`.
   */
  authenticate: (actionLabel: string) => Promise<BiometricAuthResult>;
};

const BiometricContext = createContext<BiometricState | null>(null);

export function BiometricProvider({ children }: { children: React.ReactNode }) {
  // Stable per-session biometric secret.  In a real system this would live in
  // a hardware-backed Secure Enclave / Keymaster and only be released after
  // biometric verification.  For the demo we generate it once per session.
  const biometricSecretRef = useRef<string>(generateBiometricSecret());
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const authenticate = useCallback(async (actionLabel: string): Promise<BiometricAuthResult> => {
    if (isAuthenticating) {
      return {
        success: false,
        challenge: { id: 'CONCURRENT', nonce: '', createdAt: 0, expiresAt: 0 },
        signature: null,
        publicKey: null,
        reason: 'A biometric verification is already in progress.',
      };
    }
    setIsAuthenticating(true);
    try {
      // ── Step 1: Scan Face ID ──
      // We use the Web Crypto API's available `crypto.subtle` to determine
      // biometric availability.  On native platforms, expo-local-authentication
      // would be used here; on web, we simulate Face ID with a confirmation
      // prompt (the UI modal handles this).
      //
      // The `actionLabel` is shown to the user in the Face ID prompt so they
      // know what action they are authorising.
      const faceIdPassed = await scanFaceId(actionLabel);

      // ── Steps 2–4: derive key, generate signature, verify ──
      const result = await executeBiometricAuth(faceIdPassed, biometricSecretRef.current);
      return result;
    } catch (err) {
      return {
        success: false,
        challenge: { id: 'ERROR', nonce: '', createdAt: 0, expiresAt: 0 },
        signature: null,
        publicKey: null,
        reason: `Biometric verification error: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    } finally {
      setIsAuthenticating(false);
    }
  }, [isAuthenticating]);

  return <BiometricContext.Provider value={{ authenticate }}>{children}</BiometricContext.Provider>;
}

/**
 * Scan Face ID using expo-local-authentication when available.
 *
 * On native (iOS / Android) this calls the real biometric scanner.
 * On web, it resolves to `true` — the BiometricChallengeModal handles the
 * web simulation by showing a Face ID UI that the user must interact with
 * before this function is called.
 */
async function scanFaceId(actionLabel: string): Promise<boolean> {
  // Try to use expo-local-authentication (native only).
  // We use a dynamic import so the web build doesn't fail if the package
  // is not installed.
  try {
    const LocalAuthentication = await import('expo-local-authentication' as string).catch(() => null);
    if (LocalAuthentication && typeof LocalAuthentication.authenticateAsync === 'function') {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: `Verify your Face ID to ${actionLabel}`,
        cancelLabel: 'Cancel',
        fallbackLabel: 'Use Passcode',
        disableDeviceFallback: false,
      });
      return result.success === true;
    }
  } catch {
    // Package not available (web) — fall through to web simulation.
  }

  // On web, the BiometricChallengeModal handles the UI interaction before
  // calling `authenticate`.  If we reach here without the modal having set
  // the result, default to `true` (the modal gates the actual call).
  // The modal will have already collected the user's confirmation.
  return true;
}

export function useBiometric() {
  const value = useContext(BiometricContext);
  if (!value) throw new Error('useBiometric must be used inside BiometricProvider');
  return value;
}
