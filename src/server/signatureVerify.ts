/**
 * Signature verification with the Web Crypto API (crypto.subtle).
 *
 * Why not node:crypto's verify(): EAS Hosting runs API routes on Cloudflare
 * Workers, whose node:crypto compatibility layer does not support the
 * one-shot verify() call the gateway used, so every signature failed on the
 * live site while passing under Node in tests.  crypto.subtle behaves the
 * same on Node and on Workers.
 *
 * Wire formats (see src/lib/biometric/protocol.ts):
 *   public key  X.509 SPKI DER, standard base64
 *   ecdsa-p256-sha256  ASN.1 DER signature (r, s), base64 → converted to raw r||s for Web Crypto
 *   rsa-pkcs1-sha256   PKCS#1 v1.5 signature, base64
 * The signed message is the UTF-8 bytes of the challenge string.
 */
import type { SignatureAlgorithm } from '../lib/biometric/protocol';

const P256_COORDINATE_BYTES = 32;

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  const clean = value.replace(/\s+/g, '');
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * ASN.1 DER ECDSA signature → raw r||s (64 bytes for P-256), or null if it
 * is not a well-formed DER signature.
 */
export function derToRawEcdsa(der: Uint8Array, size = P256_COORDINATE_BYTES): Uint8Array<ArrayBuffer> | null {
  // SEQUENCE (short length form; P-256 signatures are at most 72 bytes)
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  let offset = 2;
  const out = new Uint8Array(size * 2);
  for (let part = 0; part < 2; part++) {
    if (der[offset] !== 0x02) return null;
    const length = der[offset + 1];
    const start = offset + 2;
    const end = start + length;
    if (length < 1 || end > der.length) return null;
    let value = der.subarray(start, end);
    // Strip the sign-padding zero; a value may not be longer than the curve size.
    while (value.length > 1 && value[0] === 0x00) value = value.subarray(1);
    if (value.length > size) return null;
    out.set(value, part * size + (size - value.length));
    offset = end;
  }
  return offset === der.length ? out : null;
}

function logVerifyError(err: unknown) {
  // Never logs keys, signatures or challenges: only that verification broke.
  console.warn(JSON.stringify({ level: 'warn', event: 'signature_verify_error', message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) }));
}

/**
 * True only for a valid signature by `publicKey` over `message`.  Malformed
 * input is false; an unexpected runtime error is logged and also false
 * (fail closed).
 */
export async function verifySignatureWebCrypto(publicKey: string, algorithm: SignatureAlgorithm, message: string, signature: string): Promise<boolean> {
  const keyBytes = base64ToBytes(publicKey);
  const sigBytes = base64ToBytes(signature);
  if (!keyBytes || !sigBytes) return false;
  const data = new TextEncoder().encode(message);
  try {
    if (algorithm === 'ecdsa-p256-sha256') {
      const raw = derToRawEcdsa(sigBytes);
      if (!raw) return false;
      const key = await crypto.subtle.importKey('spki', keyBytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, data);
    }
    if (algorithm === 'rsa-pkcs1-sha256') {
      const key = await crypto.subtle.importKey('spki', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sigBytes, data);
    }
    return false;
  } catch (err) {
    // A key that is not on the expected curve/type makes importKey throw:
    // that is a rejection, but log it so a runtime problem is visible.
    logVerifyError(err);
    return false;
  }
}
