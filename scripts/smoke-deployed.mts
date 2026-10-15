/**
 * Post-deploy smoke test of the Face ID signing path on a RUNNING server.
 * Run it yourself after a deploy:
 *
 *   SMOKE_PASSWORD=... npx.cmd tsx scripts/smoke-deployed.mts
 *
 * Environment:
 *   SMOKE_BASE_URL  server to test (default https://digibank-vesperlee-luna.expo.app)
 *   SMOKE_USER_ID   user to log in as (default demo-user)
 *   SMOKE_PASSWORD  that user's password (required; never printed)
 *
 * Why: the unit tests run on Node, but EAS Hosting runs on Cloudflare
 * Workers, where crypto behaves differently.  This proves a real signature
 * is accepted by the deployed gateway.
 *
 * What it does: log in → enroll a temporary software key (needs
 * DEMO_MOCK_BIOMETRIC=true on the server) → challenge for a card-freeze
 * draft → sign it → execute (a receipt is issued) → revoke the temporary key
 * → log out.  The receipt is never redeemed, so no balance, history or card
 * state changes.  Exit code 0 on success, 1 on any failure.
 */
import { webcrypto } from 'node:crypto';

const base = (process.env.SMOKE_BASE_URL ?? 'https://digibank-vesperlee-luna.expo.app').replace(/\/+$/, '');
const userId = process.env.SMOKE_USER_ID ?? 'demo-user';
const password = process.env.SMOKE_PASSWORD;
if (!password) {
  console.error('Set SMOKE_PASSWORD (the password for ' + userId + ').');
  process.exit(1);
}

async function call(path: string, body: unknown, token?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Session-Token': token } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
}

/** Raw r||s → ASN.1 DER, the wire format the gateway expects. */
function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if (v[0] & 0x80) v = Uint8Array.of(0, ...v);
    return Uint8Array.of(0x02, v.length, ...v);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32));
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
let failed = false;
const step = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed = true;
  return ok;
};

console.log(`Smoke test against ${base} as ${userId}`);
const login = await call('/api/auth/login', { userId, password });
const token = typeof login.body.token === 'string' ? login.body.token : '';
if (!step('log in', login.status === 200 && !!token, `HTTP ${login.status} ${login.body.reason ?? ''}`.trim())) process.exit(1);

const deviceId = `smoke-${Date.now().toString(36)}`;
const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
const spki = new Uint8Array(await webcrypto.subtle.exportKey('spki', keys.publicKey));
try {
  const enroll = await call('/api/biometric/enroll', { userId, deviceId, publicKey: b64(spki), algorithm: 'ecdsa-p256-sha256', signerKind: 'mock' }, token);
  if (step('enroll temporary key', enroll.status === 200, `HTTP ${enroll.status} ${enroll.body.reason ?? ''}`.trim())) {
    const draft = { type: 'prepare_card_change', frozen: true };
    const challenge = await call('/api/gateway/challenge', { userId, deviceId, draft }, token);
    if (step('issue challenge', challenge.status === 200, `HTTP ${challenge.status} ${challenge.body.reason ?? ''}`.trim())) {
      const raw = new Uint8Array(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(String(challenge.body.challenge))));
      const execute = await call('/api/gateway/execute', { challengeId: challenge.body.challengeId, userId, deviceId, draft, signature: b64(rawToDer(raw)) }, token);
      step('server verifies the signature (receipt issued, not redeemed)', execute.status === 200 && execute.body.ok === true, `HTTP ${execute.status} ${execute.body.reason ?? ''}`.trim());
    }
  }
} finally {
  const revoke = await call('/api/biometric/revoke', { userId, deviceId }, token);
  step('revoke temporary key', revoke.status === 200, `HTTP ${revoke.status} ${revoke.body.reason ?? ''}`.trim());
  await fetch(base + '/api/auth/logout', { method: 'POST', headers: { 'X-Session-Token': token } }).catch(() => undefined);
}
process.exit(failed ? 1 : 0);
