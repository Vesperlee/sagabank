/**
 * Server signature verification uses Web Crypto (crypto.subtle), because the
 * live site runs on Cloudflare Workers, where node:crypto's one-shot verify()
 * does not work: every Face ID signature failed there while passing on Node.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify, constants } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { derToRawEcdsa, verifySignatureWebCrypto } from '../src/server/signatureVerify';

function ecKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}
const derSign = (privateKey: ReturnType<typeof ecKey>['privateKey'], message: string) =>
  sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'der' }).toString('base64');

test('ECDSA P-256 DER signatures verify, including r/s values with leading zeros', async () => {
  const { privateKey, publicKey } = ecKey();
  // Many signatures, so short (leading-zero) r and s values are exercised too.
  for (let i = 0; i < 60; i++) {
    const message = `challenge-${i}`;
    assert.equal(await verifySignatureWebCrypto(publicKey, 'ecdsa-p256-sha256', message, derSign(privateKey, message)), true, message);
  }
});

test('DER to raw conversion produces a valid raw (IEEE P1363) signature', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  for (let i = 0; i < 40; i++) {
    const message = Buffer.from(`m${i}`);
    const der = sign('sha256', message, { key: privateKey, dsaEncoding: 'der' });
    const raw = derToRawEcdsa(new Uint8Array(der));
    assert.ok(raw && raw.length === 64);
    // Node checks the converted bytes as a raw r||s signature.
    assert.equal(verify('sha256', message, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw), true);
  }
  assert.equal(derToRawEcdsa(new Uint8Array([0x30, 0x02, 0x02, 0x00])), null);
  assert.equal(derToRawEcdsa(new Uint8Array(64)), null, 'a raw signature is not DER');
});

test('tampered messages, raw-format signatures, other keys and malformed input are rejected', async () => {
  const { privateKey, publicKey } = ecKey();
  const other = ecKey();
  const signature = derSign(privateKey, 'pay 10');
  assert.equal(await verifySignatureWebCrypto(publicKey, 'ecdsa-p256-sha256', 'pay 1000', signature), false);
  assert.equal(await verifySignatureWebCrypto(other.publicKey, 'ecdsa-p256-sha256', 'pay 10', signature), false);
  const raw = sign('sha256', Buffer.from('pay 10'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  assert.equal(await verifySignatureWebCrypto(publicKey, 'ecdsa-p256-sha256', 'pay 10', raw), false, 'the protocol is DER only');
  assert.equal(await verifySignatureWebCrypto(publicKey, 'ecdsa-p256-sha256', 'pay 10', ''), false);
  assert.equal(await verifySignatureWebCrypto(publicKey, 'ecdsa-p256-sha256', 'pay 10', 'not base64!!'), false);
  assert.equal(await verifySignatureWebCrypto('AAAA', 'ecdsa-p256-sha256', 'pay 10', signature), false);
});

test('RSA PKCS#1 v1.5 SHA-256 signatures verify, and an EC key cannot pass as RSA', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const signature = sign('sha256', Buffer.from('hello'), { key: privateKey, padding: constants.RSA_PKCS1_PADDING }).toString('base64');
  assert.equal(await verifySignatureWebCrypto(spki, 'rsa-pkcs1-sha256', 'hello', signature), true);
  assert.equal(await verifySignatureWebCrypto(spki, 'rsa-pkcs1-sha256', 'hello!', signature), false);
  assert.equal(await verifySignatureWebCrypto(ecKey().publicKey, 'rsa-pkcs1-sha256', 'hello', signature), false);
});

test('no server code calls node:crypto\'s verify(), which fails on Cloudflare Workers', () => {
  const files: string[] = [];
  (function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name)) files.push(p);
    }
  })('src');
  const offenders = files.filter(f => /import\s*\{[^}]*\bverify\b[^}]*\}\s*from\s*['"]node:crypto['"]/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(offenders, []);
});
