/**
 * Android Keystore signer (local Expo module).  NOT IMPLEMENTED YET.
 *
 * Planned: ECDSA P-256 key generated in the Android Keystore with
 * setUserAuthenticationRequired(true), used through BiometricPrompt with a
 * CryptoObject, signing the UTF-8 challenge with SHA256withECDSA and
 * returning DER signatures and an SPKI public key in base64 (see protocol.ts).
 *
 * Until then it reports itself unavailable, so the app either uses the
 * DEMO_MOCK_BIOMETRIC mock or refuses critical actions.  It never pretends
 * to sign.
 */
import { BiometricSignError, type BiometricSigner } from './signer';

export function createKeystoreSigner(): BiometricSigner {
  const unavailable = () => Promise.reject(new BiometricSignError('unavailable', 'Hardware biometric signing is not available in this build.'));
  return {
    kind: 'keystore',
    algorithm: 'ecdsa-p256-sha256',
    isAvailable: async () => false,
    enroll: unavailable,
    sign: unavailable,
    deleteKey: async () => {},
  };
}
