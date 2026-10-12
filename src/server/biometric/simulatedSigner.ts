/// <reference types="node" />
/**
 * Simulated device signer for Node and tests.  NEVER bundled into the app.
 *
 * Generates a real key pair and signs challenges exactly as the device is
 * specified to (protocol.ts): the UTF-8 bytes of the challenge string,
 * SHA-256, DER-encoded ECDSA (or PKCS#1 v1.5 RSA), standard base64; the public
 * key is SubjectPublicKeyInfo DER, base64.  If the gateway accepts this
 * signer, it accepts a device that follows the same format.
 */
import { generateKeyPairSync, sign, constants, type KeyObject } from 'node:crypto';
import type { SignatureAlgorithm } from '../../lib/biometric/protocol';
import { BiometricSignError, type BiometricSigner, type EnrolledKey } from '../../lib/biometric/signer';

export class SimulatedSigner implements BiometricSigner {
  readonly kind = 'simulated' as const;
  private privateKey: KeyObject | null = null;
  /** Set to simulate the user cancelling the biometric prompt. */
  cancelNext = false;

  constructor(readonly algorithm: SignatureAlgorithm = 'ecdsa-p256-sha256') {}

  async isAvailable() { return true; }

  async enroll(): Promise<EnrolledKey> {
    const pair = this.algorithm === 'ecdsa-p256-sha256'
      ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      : generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.privateKey = pair.privateKey;
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    return { publicKey, algorithm: this.algorithm };
  }

  async sign(challenge: string, _promptLabel?: string): Promise<string> {
    if (this.cancelNext) {
      this.cancelNext = false;
      throw new BiometricSignError('cancelled', 'Biometric prompt cancelled.');
    }
    if (!this.privateKey) throw new BiometricSignError('not_enrolled', 'No device key.');
    const message = Buffer.from(challenge, 'utf8');
    const signature = this.algorithm === 'ecdsa-p256-sha256'
      ? sign('sha256', message, { key: this.privateKey, dsaEncoding: 'der' })
      : sign('sha256', message, { key: this.privateKey, padding: constants.RSA_PKCS1_PADDING });
    return signature.toString('base64');
  }

  async deleteKey() { this.privateKey = null; }
}
