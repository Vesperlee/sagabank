/**
 * Biometric challenge-response cryptography for critical transaction verification.
 *
 * Flow:
 *   1. sagabank generates a random **challenge** (nonce) when a critical action
 *      (e.g. transfer) is requested.
 *   2. The user's **Face ID** is scanned. The scan result (success/fail) acts as
 *      the biometric gate: only on success can a **private key** be derived.
 *   3. The private key is combined with the challenge to produce a unique
 *      **signature** via HMAC-SHA-256.
 *   4. The signature, challenge, and public verification key are checked:
 *      if the signature matches, the transfer proceeds; otherwise it is denied.
 *
 * All cryptography uses the Web Crypto API (`crypto.subtle`), available in the
 * Expo / React Native Web runtime. On native platforms a polyfill is loaded via
 * `react-native-get-random-values` (bundled with Expo SDK ≥ 57).
 */

// ── Types ────────────────────────────────────────────────────────────────

export type Challenge = Readonly<{
  /** Unique identifier for this challenge. */
  id: string;
  /** Base64url-encoded 32-byte random nonce. */
  nonce: string;
  /** Unix epoch (ms) when the challenge was created. */
  createdAt: number;
  /** Unix epoch (ms) when the challenge expires. */
  expiresAt: number;
}>;

export type BiometricKeyPair = Readonly<{
  /** Base64url-encoded private key material (derived only after Face ID passes). */
  privateKey: string;
  /** Base64url-encoded public verification key derived from the private key. */
  publicKey: string;
}>;

export type BiometricVerdict = Readonly<{
  /** Whether the signature was valid for the given challenge + key pair. */
  verified: boolean;
  /** Human-readable reason for the outcome. */
  reason: string;
}>;

// ── Constants ────────────────────────────────────────────────────────────

/** Challenges expire after 60 seconds to prevent replay. */
export const CHALLENGE_LIFETIME_MS = 60_000;

/** Seed used for deterministic key derivation from the biometric secret. */
const KEY_DERIVATION_INFO = 'sagabank-biometric-v1';

// ── Encoding helpers ─────────────────────────────────────────────────────

/** Convert an ArrayBuffer to a base64url string (no padding). */
export function bufferToBase64url(buffer: ArrayBuffer | ArrayBufferLike): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Convert a base64url string back to an ArrayBuffer. */
export function base64urlToBuffer(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer as ArrayBuffer;
}

/** Generate cryptographically-secure random bytes. */
function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

// ── Challenge generation ─────────────────────────────────────────────────

let challengeSequence = 0;

/**
 * Generate a fresh challenge for a critical action.
 * The challenge is a random nonce bound to a short expiry window.
 */
export function generateChallenge(now: number = Date.now()): Challenge {
  const nonce = bufferToBase64url(randomBytes(32).buffer as ArrayBuffer);
  const createdAt = now;
  challengeSequence++;
  return Object.freeze({
    id: `CHALLENGE-${createdAt}-${challengeSequence}`,
    nonce,
    createdAt,
    expiresAt: createdAt + CHALLENGE_LIFETIME_MS,
  });
}

/** Check whether a challenge is still within its validity window. */
export function isChallengeValid(challenge: Challenge, now: number = Date.now()): boolean {
  return now >= challenge.createdAt && now < challenge.expiresAt;
}

// ── Key derivation ───────────────────────────────────────────────────────

/**
 * Derive a cryptographic key pair from a biometric secret.
 *
 * The `biometricSecret` is a value that is only available after Face ID
 * successfully verifies the user.  We use HKDF (via PBKDF2 as a fallback
 * when HKDF is not available) to derive a 256-bit private key, then derive
 * a public verification key by hashing the private key.
 *
 * In a production system the private key would live in a hardware-backed
 * Secure Enclave / Keymaster and never leave it; only the signature would
 * be exported.  For this demo we derive both keys in software.
 */
export async function deriveKeyPair(biometricSecret: string): Promise<BiometricKeyPair> {
  // Import the biometric secret as raw key material for PBKDF2.
  const secretBytes = new TextEncoder().encode(biometricSecret);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );

  // Derive 32 bytes (256 bits) of private key material using PBKDF2.
  // The salt is a fixed app-level value; the biometric secret provides
  // the per-user entropy that makes the key unique to the verified user.
  const salt = new TextEncoder().encode(KEY_DERIVATION_INFO);
  const privateKeyBuffer = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: 50_000,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );

  const privateKey = bufferToBase64url(privateKeyBuffer);

  // Derive a public verification key by hashing the private key.
  // This is analogous to how Ed25519 / ECDSA derive public keys, but
  // simplified for the demo: the "public key" is SHA-256(privateKey).
  const publicKeyBuffer = await crypto.subtle.digest('SHA-256', privateKeyBuffer);
  const publicKey = bufferToBase64url(publicKeyBuffer);

  return Object.freeze({ privateKey, publicKey });
}

// ── Signature generation ─────────────────────────────────────────────────

/**
 * Generate a signature by combining the private key with the challenge nonce.
 *
 * Uses HMAC-SHA-256:  signature = HMAC(privateKey, nonce)
 *
 * This signature proves that the holder of the private key (which can only
 * be derived after Face ID passes) has authorised this specific challenge.
 */
export async function generateSignature(
  keyPair: BiometricKeyPair,
  challenge: Challenge,
): Promise<string> {
  // Import the private key as HMAC key material.
  const keyData = base64urlToBuffer(keyPair.privateKey);
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  // Sign the challenge nonce.
  const nonceData = new TextEncoder().encode(challenge.nonce);
  const signatureBuffer = await crypto.subtle.sign('HMAC', hmacKey, nonceData);

  return bufferToBase64url(signatureBuffer);
}

// ── Signature verification ───────────────────────────────────────────────

/**
 * Verify that a signature is valid for the given challenge and key pair.
 *
 * This re-derives the expected HMAC and compares it in constant time to the
 * provided signature.  It also checks that the challenge is still valid and
 * that the public key matches the private key.
 */
export async function verifySignature(
  keyPair: BiometricKeyPair,
  challenge: Challenge,
  signature: string,
  now: number = Date.now(),
): Promise<BiometricVerdict> {
  // 1. Check challenge validity.
  if (!isChallengeValid(challenge, now)) {
    return { verified: false, reason: 'The biometric challenge has expired. Please verify your Face ID again.' };
  }

  // 2. Verify the public key matches the private key.
  const expectedPublicKeyBuffer = await crypto.subtle.digest('SHA-256', base64urlToBuffer(keyPair.privateKey));
  const expectedPublicKey = bufferToBase64url(expectedPublicKeyBuffer);
  if (expectedPublicKey !== keyPair.publicKey) {
    return { verified: false, reason: 'Key pair mismatch. The private key does not correspond to the public key.' };
  }

  // 3. Re-generate the expected signature.
  const expectedSignature = await generateSignature(keyPair, challenge);

  // 4. Constant-time comparison.
  if (!constantTimeEqual(expectedSignature, signature)) {
    return { verified: false, reason: 'Signature verification failed. The biometric verification did not match.' };
  }

  return { verified: true, reason: 'Biometric verification passed. Transfer authorised.' };
}

// ── Full challenge-response cycle ────────────────────────────────────────

/**
 * Result of a complete biometric challenge-response cycle.
 */
export type BiometricAuthResult = Readonly<{
  success: boolean;
  challenge: Challenge;
  signature: string | null;
  publicKey: string | null;
  reason: string;
}>;

/**
 * Execute the full biometric challenge-response cycle.
 *
 * Steps:
 *   1. Generate a fresh challenge.
 *   2. Derive the private key (only if `faceIdPassed` is true).
 *   3. Generate the signature by combining the private key with the challenge.
 *   4. Verify the signature against the challenge and key pair.
 *
 * If Face ID fails, no private key is derived and the cycle fails immediately.
 */
export async function executeBiometricAuth(
  faceIdPassed: boolean,
  biometricSecret: string,
  now: number = Date.now(),
): Promise<BiometricAuthResult> {
  const challenge = generateChallenge(now);

  // ── Face ID gate: if Face ID fails, the private key cannot be generated ──
  if (!faceIdPassed) {
    return Object.freeze({
      success: false,
      challenge,
      signature: null,
      publicKey: null,
      reason: 'Face ID verification failed. Your private key could not be generated and the transfer was denied.',
    });
  }

  // ── Derive the key pair from the biometric secret ──
  let keyPair: BiometricKeyPair;
  try {
    keyPair = await deriveKeyPair(biometricSecret);
  } catch (err) {
    return Object.freeze({
      success: false,
      challenge,
      signature: null,
      publicKey: null,
      reason: `Key derivation failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    });
  }

  // ── Generate the signature: signature = HMAC(privateKey, challenge.nonce) ──
  let signature: string;
  try {
    signature = await generateSignature(keyPair, challenge);
  } catch (err) {
    return Object.freeze({
      success: false,
      challenge,
      signature: null,
      publicKey: keyPair.publicKey,
      reason: `Signature generation failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    });
  }

  // ── Verify the signature against the challenge + key pair ──
  const verdict = await verifySignature(keyPair, challenge, signature, now);

  return Object.freeze({
    success: verdict.verified,
    challenge,
    signature: verdict.verified ? signature : null,
    publicKey: keyPair.publicKey,
    reason: verdict.reason,
  });
}

// ── Utilities ────────────────────────────────────────────────────────────

/** Constant-time string comparison to prevent timing attacks. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/**
 * Generate a stable biometric secret for the demo user.
 *
 * In a real system this would be stored in a hardware-backed key store and
 * only released after biometric verification.  For the demo we generate a
 * stable per-session secret at app launch and use it as the input to key
 * derivation — meaning the private key can only be derived when Face ID
 * gates the call to `deriveKeyPair`.
 */
export function generateBiometricSecret(): string {
  return bufferToBase64url(randomBytes(32).buffer as ArrayBuffer);
}
