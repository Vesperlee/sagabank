import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateChallenge,
  isChallengeValid,
  deriveKeyPair,
  generateSignature,
  verifySignature,
  executeBiometricAuth,
  generateBiometricSecret,
  bufferToBase64url,
  base64urlToBuffer,
  CHALLENGE_LIFETIME_MS,
} from '../src/lib/biometricCrypto';

describe('biometricCrypto', () => {
  describe('challenge generation', () => {
    it('generates a challenge with a unique id and nonce', () => {
      const c1 = generateChallenge(1000);
      const c2 = generateChallenge(1000);
      assert.notEqual(c1.id, c2.id, 'challenge ids should be unique');
      assert.notEqual(c1.nonce, c2.nonce, 'nonces should differ');
      assert.ok(c1.nonce.length > 0, 'nonce should not be empty');
      assert.equal(c1.createdAt, 1000);
      assert.equal(c1.expiresAt, 1000 + CHALLENGE_LIFETIME_MS);
    });

    it('is valid within the time window', () => {
      const c = generateChallenge(1000);
      assert.ok(isChallengeValid(c, 1000), 'should be valid at creation time');
      assert.ok(isChallengeValid(c, 1000 + CHALLENGE_LIFETIME_MS - 1), 'should be valid just before expiry');
      assert.ok(!isChallengeValid(c, 1000 + CHALLENGE_LIFETIME_MS), 'should be invalid at expiry');
      assert.ok(!isChallengeValid(c, 999), 'should be invalid before creation');
    });
  });

  describe('key derivation', () => {
    it('derives a stable key pair from the same secret', async () => {
      const secret = generateBiometricSecret();
      const kp1 = await deriveKeyPair(secret);
      const kp2 = await deriveKeyPair(secret);
      assert.equal(kp1.privateKey, kp2.privateKey, 'same secret should produce same private key');
      assert.equal(kp1.publicKey, kp2.publicKey, 'same secret should produce same public key');
    });

    it('derives different keys from different secrets', async () => {
      const kp1 = await deriveKeyPair(generateBiometricSecret());
      const kp2 = await deriveKeyPair(generateBiometricSecret());
      assert.notEqual(kp1.privateKey, kp2.privateKey, 'different secrets should produce different keys');
    });

    it('produces a 256-bit private key (43 base64url chars)', async () => {
      const kp = await deriveKeyPair('test-secret');
      // 32 bytes = 256 bits, base64url encoded = 43 chars (no padding)
      assert.equal(kp.privateKey.length, 43, 'private key should be 43 base64url chars');
    });
  });

  describe('signature generation and verification', () => {
    it('generates and verifies a valid signature', async () => {
      const secret = generateBiometricSecret();
      const kp = await deriveKeyPair(secret);
      const challenge = generateChallenge(1000);
      const signature = await generateSignature(kp, challenge);
      assert.ok(signature.length > 0, 'signature should not be empty');

      const verdict = await verifySignature(kp, challenge, signature, 1000);
      assert.ok(verdict.verified, 'signature should be valid');
    });

    it('rejects a tampered signature', async () => {
      const secret = generateBiometricSecret();
      const kp = await deriveKeyPair(secret);
      const challenge = generateChallenge(1000);
      const signature = await generateSignature(kp, challenge);

      // Tamper with the signature by flipping the first character
      const tampered = signature[0] === 'A' ? 'B' + signature.slice(1) : 'A' + signature.slice(1);
      const verdict = await verifySignature(kp, challenge, tampered, 1000);
      assert.ok(!verdict.verified, 'tampered signature should be rejected');
    });

    it('rejects a signature for a different challenge', async () => {
      const secret = generateBiometricSecret();
      const kp = await deriveKeyPair(secret);
      const challenge1 = generateChallenge(1000);
      const challenge2 = generateChallenge(1000);
      const signature1 = await generateSignature(kp, challenge1);

      const verdict = await verifySignature(kp, challenge2, signature1, 1000);
      assert.ok(!verdict.verified, 'signature for wrong challenge should be rejected');
    });

    it('rejects an expired challenge', async () => {
      const secret = generateBiometricSecret();
      const kp = await deriveKeyPair(secret);
      const challenge = generateChallenge(1000);
      const signature = await generateSignature(kp, challenge);

      const verdict = await verifySignature(kp, challenge, signature, 1000 + CHALLENGE_LIFETIME_MS + 1);
      assert.ok(!verdict.verified, 'expired challenge should be rejected');
    });
  });

  describe('full biometric auth cycle', () => {
    it('succeeds when Face ID passes', async () => {
      const secret = generateBiometricSecret();
      const result = await executeBiometricAuth(true, secret, 1000);
      assert.ok(result.success, 'auth should succeed when Face ID passes');
      assert.ok(result.signature, 'should produce a signature');
      assert.ok(result.publicKey, 'should produce a public key');
      assert.ok(result.challenge.nonce.length > 0, 'should have a challenge nonce');
    });

    it('fails when Face ID fails', async () => {
      const secret = generateBiometricSecret();
      const result = await executeBiometricAuth(false, secret, 1000);
      assert.ok(!result.success, 'auth should fail when Face ID fails');
      assert.equal(result.signature, null, 'no signature should be produced');
      assert.equal(result.publicKey, null, 'no public key should be produced');
      assert.ok(result.reason.includes('Face ID'), 'reason should mention Face ID');
    });
  });

  describe('encoding helpers', () => {
    it('round-trips base64url encoding', () => {
      const data = new Uint8Array([0, 1, 2, 3, 255, 254, 253]).buffer;
      const encoded = bufferToBase64url(data);
      const decoded = base64urlToBuffer(encoded);
      assert.deepEqual(new Uint8Array(decoded), new Uint8Array(data), 'round-trip should preserve data');
    });
  });
});
