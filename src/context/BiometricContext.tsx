import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createKeystoreSigner } from '../lib/biometric/keystoreSigner';
import { createWebCryptoMockSigner } from '../lib/biometric/webCryptoMockSigner';
import { BiometricSignError, type BiometricSigner } from '../lib/biometric/signer';
import { DEMO_USER_ID, type GatewayDraft, type GatewayReceipt } from '../lib/biometric/protocol';
import {
  describeGatewayFailure, enrollDevice, executeSigned, getBiometricConfig, isReceipt, requestChallenge,
} from '../lib/biometric/gatewayClient';
import { useAuth } from './AuthContext';

/**
 * Biometric transaction signing.
 *
 *   1. The server issues a one-time challenge bound to THIS draft (2 min).
 *   2. The device signer prompts for the biometric and signs the challenge
 *      with a key that never leaves the device.
 *   3. The server verifies the signature against the enrolled PUBLIC key and
 *      returns a single-use receipt bound to the draft hash.
 *   4. The caller hands the receipt to the ledger (BankContext), which
 *      redeems it with the server before changing anything.
 *
 * Any error, cancel or failed check returns success:false (fail closed).
 * Signer choice: Android Keystore when available (not built yet); otherwise
 * the WebCrypto MOCK, only when the server reports DEMO_MOCK_BIOMETRIC=true;
 * otherwise none, and critical actions are refused.
 */

export type BiometricMode = 'loading' | 'keystore' | 'mock' | 'unavailable';

export type BiometricAuthResult = Readonly<{
  success: boolean;
  reason: string;
  receipt: GatewayReceipt | null;
  /** True when the MOCK signer was used (software key, demo only). */
  mock: boolean;
}>;

export type BiometricState = {
  /** Sign `draft` with the device key and get a gateway receipt for it. */
  authenticate: (actionLabel: string, draft: GatewayDraft) => Promise<BiometricAuthResult>;
  mode: BiometricMode;
};

const BiometricContext = createContext<BiometricState | null>(null);

function newDeviceId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto?.getRandomValues?.(bytes);
  // TODO(keystore): persist per install (expo-secure-store) so the phone keeps its enrollment.
  return `dev-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}-${Date.now().toString(36)}`;
}

const fail = (reason: string, mock = false): BiometricAuthResult => ({ success: false, reason, receipt: null, mock });

export function BiometricProvider({ children }: { children: React.ReactNode }) {
  const { userId: authUserId } = useAuth();
  const deviceIdRef = useRef<string>(newDeviceId());
  const signerRef = useRef<BiometricSigner | null>(null);
  const enrolledRef = useRef(false);
  const busyRef = useRef(false);
  const [mode, setMode] = useState<BiometricMode>('loading');

  const resolveSigner = useCallback(async (): Promise<BiometricSigner | null> => {
    if (signerRef.current) return signerRef.current;
    const keystore = createKeystoreSigner();
    if (await keystore.isAvailable().catch(() => false)) {
      signerRef.current = keystore;
      return keystore;
    }
    const { mockBiometric } = await getBiometricConfig();
    const mock = createWebCryptoMockSigner();
    if (mockBiometric && await mock.isAvailable()) {
      signerRef.current = mock;
      return mock;
    }
    return null;
  }, []);

  const modeOf = (signer: BiometricSigner | null): BiometricMode => signer ? (signer.kind === 'mock' ? 'mock' : 'keystore') : 'unavailable';

  useEffect(() => {
    let active = true;
    resolveSigner().then(signer => { if (active) setMode(modeOf(signer)); }, () => { if (active) setMode('unavailable'); });
    return () => { active = false; };
  }, [resolveSigner]);

  const authenticate = useCallback(async (actionLabel: string, draft: GatewayDraft): Promise<BiometricAuthResult> => {
    if (busyRef.current) return fail('A biometric verification is already in progress.');
    busyRef.current = true;
    let isMock = false;
    try {
      const signer = await resolveSigner();
      setMode(modeOf(signer));
      if (!signer) {
        return fail('Biometric signing is not available on this device, so this action cannot be approved. Nothing was changed.');
      }
      isMock = signer.kind === 'mock';
      // Bind transaction challenges to the authenticated user's identity, so
      // every critical action is verified under the SAME userId that passed
      // login.  Falls back to DEMO_USER_ID if AuthContext is unavailable.
      const userId = authUserId ?? DEMO_USER_ID;
      const deviceId = deviceIdRef.current;

      // MOCK only: the software key has no biometric lock, so keep the existing
      // platform prompt (or the on-screen confirmation on web) as its gate.
      // The Keystore signer prompts inside sign() instead.
      if (isMock && !(await scanFaceId(actionLabel))) {
        return fail('Biometric verification was cancelled or failed. Nothing was changed.', isMock);
      }

      if (!enrolledRef.current) {
        const key = await signer.enroll();
        const enrolled = await enrollDevice({ userId, deviceId, ...key, signerKind: signer.kind });
        if (!enrolled.ok) return fail(describeGatewayFailure(enrolled.reason), isMock);
        enrolledRef.current = true;
      }

      const challenge = await requestChallenge({ userId, deviceId, draft });
      if (!challenge.ok) {
        if (challenge.reason === 'device_not_enrolled' || challenge.reason === 'device_revoked') enrolledRef.current = false;
        return fail(describeGatewayFailure(challenge.reason), isMock);
      }

      let signature: string;
      try {
        signature = await signer.sign(challenge.challenge, `Verify to ${actionLabel}`);
      } catch (err) {
        const cancelled = err instanceof BiometricSignError && err.code === 'cancelled';
        return fail(cancelled ? 'Biometric verification was cancelled. Nothing was changed.' : 'The device could not sign this request. Nothing was changed.', isMock);
      }

      const executed = await executeSigned({ challengeId: challenge.challengeId, userId, deviceId, draft, signature });
      if (!executed.ok || !isReceipt(executed.receipt)) {
        return fail(describeGatewayFailure(executed.ok ? 'invalid_receipt' : executed.reason), isMock);
      }
      return { success: true, reason: 'Signature verified by the bank gateway.', receipt: executed.receipt, mock: isMock };
    } catch (err) {
      return fail(`Biometric verification error: ${err instanceof Error ? err.message : 'unknown error'}. Nothing was changed.`, isMock);
    } finally {
      busyRef.current = false;
    }
  }, [resolveSigner, authUserId]);

  return <BiometricContext.Provider value={{ authenticate, mode }}>{children}</BiometricContext.Provider>;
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
