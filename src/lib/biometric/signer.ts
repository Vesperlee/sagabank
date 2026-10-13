/**
 * Device-side signing, behind one interface.  The server never knows which
 * implementation produced a signature: it only sees the public key, the
 * algorithm tag and the signature bytes (format in ./protocol.ts).
 *
 * Implementations:
 *   keystore  Android Keystore via a local Expo module.  NOT WRITTEN YET:
 *             ./keystoreSigner.ts reports itself unavailable.
 *   mock      WebCrypto software key (./webCryptoMockSigner.ts), for the browser
 *             demo only.  The server rejects it unless DEMO_MOCK_BIOMETRIC=true.
 *   simulated Node key pair for tests (src/server/biometric/simulatedSigner.ts).
 *
 * No biometric data passes through this interface.  The biometric check
 * happens inside the platform (BiometricPrompt) and only unlocks the private
 * key; only the public key and signatures leave the device.
 */
import type { SignatureAlgorithm, SignerKind } from './protocol';

export type EnrolledKey = { publicKey: string; algorithm: SignatureAlgorithm };

export interface BiometricSigner {
  readonly kind: SignerKind;
  readonly algorithm: SignatureAlgorithm;
  /** True only when this device can create and use a signing key right now. */
  isAvailable(): Promise<boolean>;
  /** Create (or replace) the device key pair; returns the PUBLIC key only. */
  enroll(): Promise<EnrolledKey>;
  /**
   * Prompt for the biometric and sign the UTF-8 bytes of `challenge`.
   * Returns a standard-base64 signature.  Rejects with BiometricSignError
   * on cancel, lockout or any failure; never resolves with a partial result.
   */
  sign(challenge: string, promptLabel: string): Promise<string>;
  /** Delete the device key (revocation on the device side). */
  deleteKey(): Promise<void>;
}

export type BiometricSignFailure = 'cancelled' | 'unavailable' | 'not_enrolled' | 'failed';

export class BiometricSignError extends Error {
  constructor(readonly code: BiometricSignFailure, message: string) {
    super(message);
    this.name = 'BiometricSignError';
  }
}
