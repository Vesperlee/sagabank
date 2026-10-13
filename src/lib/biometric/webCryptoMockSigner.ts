/**
 * MOCK signer for the browser demo (DEMO_MOCK_BIOMETRIC=true only).
 *
 * A real ECDSA P-256 key pair made with WebCrypto, so the mock goes through
 * exactly the same gateway checks as the phone: enrollment of the public
 * key, a draft-bound challenge, signature verification and a single-use
 * receipt.  The difference from the real signer: the private key is a
 * software key in browser memory (non-extractable, lost on reload), not a
 * hardware key, and no biometric unlocks it.  The server marks it
 * signerKind 'mock' and refuses it whenever DEMO_MOCK_BIOMETRIC is off.
 */
import type { SignatureAlgorithm } from './protocol';
import { BiometricSignError, type BiometricSigner, type EnrolledKey } from './signer';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** WebCrypto returns ECDSA signatures as raw r||s; the server expects ASN.1 DER. */
export function p1363ToDer(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error('Unexpected P-256 signature length');
  const integer = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if (v[0] & 0x80) v = Uint8Array.of(0, ...v);
    return Uint8Array.of(0x02, v.length, ...v);
  };
  const r = integer(raw.slice(0, 32));
  const s = integer(raw.slice(32));
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
}

export function createWebCryptoMockSigner(): BiometricSigner {
  let keyPair: CryptoKeyPair | null = null;
  const algorithm: SignatureAlgorithm = 'ecdsa-p256-sha256';
  const subtle = () => {
    const s = globalThis.crypto?.subtle;
    if (!s) throw new BiometricSignError('unavailable', 'WebCrypto is not available on this platform.');
    return s;
  };

  return {
    kind: 'mock',
    algorithm,
    async isAvailable() {
      return !!globalThis.crypto?.subtle;
    },
    async enroll(): Promise<EnrolledKey> {
      keyPair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
      const spki = await subtle().exportKey('spki', keyPair.publicKey);
      return { publicKey: toBase64(new Uint8Array(spki)), algorithm };
    },
    async sign(challenge: string): Promise<string> {
      if (!keyPair) throw new BiometricSignError('not_enrolled', 'No mock device key.');
      try {
        const raw = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, new TextEncoder().encode(challenge));
        return toBase64(p1363ToDer(new Uint8Array(raw)));
      } catch (err) {
        throw new BiometricSignError('failed', err instanceof Error ? err.message : 'Signing failed.');
      }
    },
    async deleteKey() {
      keyPair = null;
    },
  };
}
