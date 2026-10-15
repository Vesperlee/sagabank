/// <reference types="node" />
/**
 * Biometric signature gateway, tested end-to-end with the simulated signer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryAuditLog } from '../src/server/biometric/audit';
import { createBiometricGateway, draftHash } from '../src/server/biometric/gateway';
import { JsonFileDeviceKeyStore, MemoryDeviceKeyStore, MemoryEphemeralStore } from '../src/server/biometric/stores';
import { SimulatedSigner } from '../src/server/biometric/simulatedSigner';
import { createBiometricHandler } from '../src/server/biometric/http';
import { canonicalJson, type GatewayDraft, type SignatureAlgorithm } from '../src/lib/biometric/protocol';
import { createWebCryptoMockSigner } from '../src/lib/biometric/webCryptoMockSigner';
import type { BiometricSigner } from '../src/lib/biometric/signer';

const USER = 'demo-user';
// HTTP handlers need a signed-in user; tests stand in for the session check.
const signedIn = async () => ({ userId: USER });
const DEVICE = 'device-a';
const transfer = (amountCents = 1000): GatewayDraft => ({
  type: 'prepare_transfer',
  transfer: { recipient: 'Alex Tan', account: '025183746', amountCents, note: 'Lunch' },
});

function setup(opts: { algorithm?: SignatureAlgorithm; allowMock?: boolean; keys?: MemoryDeviceKeyStore } = {}) {
  let time = 1_800_000_000_000;
  const now = () => time;
  const audit = new MemoryAuditLog(now);
  const gateway = createBiometricGateway({
    keys: opts.keys ?? new MemoryDeviceKeyStore(),
    ephemeral: new MemoryEphemeralStore(now),
    audit,
    allowSimulated: true,
    allowMock: opts.allowMock ?? false,
    now,
  });
  const signer = new SimulatedSigner(opts.algorithm);
  return {
    gateway, audit, signer,
    advance: (ms: number) => { time += ms; },
    async enroll(s: BiometricSigner = signer, deviceId = DEVICE) {
      const key = await s.enroll();
      const r = await gateway.enroll({ userId: USER, deviceId, ...key, signerKind: s.kind });
      assert.ok(r.ok, `enroll failed: ${JSON.stringify(r)}`);
      return r;
    },
    async challenge(draft: GatewayDraft, deviceId = DEVICE) {
      const c = await gateway.issueChallenge({ userId: USER, deviceId, draft });
      assert.ok(c.ok, `challenge failed: ${JSON.stringify(c)}`);
      return c;
    },
    async signAndExecute(draft: GatewayDraft, s: BiometricSigner = signer, executeDraft = draft) {
      const c = await this.challenge(draft);
      const signature = await s.sign(c.challenge, 'test');
      return gateway.execute({ challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: executeDraft, signature });
    },
  };
}

// ── Required cases ──────────────────────────────────────────────────────

for (const algorithm of ['ecdsa-p256-sha256', 'rsa-pkcs1-sha256'] as const) {
  test(`[${algorithm}] valid signature passes and yields a receipt bound to the draft hash`, async () => {
    const t = setup({ algorithm });
    await t.enroll();
    const draft = transfer();
    const res = await t.signAndExecute(draft);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(res.receipt.draftHash, draftHash(draft));
    assert.equal(res.receipt.signerKind, 'simulated');
    assert.equal(res.receipt.expiresAt - res.receipt.issuedAt, 60_000);
  });
}

test('tampered draft after signing fails (amount changed)', async () => {
  const t = setup();
  await t.enroll();
  const res = await t.signAndExecute(transfer(1000), t.signer, transfer(100000));
  assert.deepEqual(res, { ok: false, reason: 'draft_mismatch' });
});

test('tampered draft fails for every field, and for card-change direction', async () => {
  const t = setup();
  await t.enroll();
  const base = transfer() as Extract<GatewayDraft, { type: 'prepare_transfer' }>;
  for (const changed of [
    { ...base, transfer: { ...base.transfer, recipient: 'Mallory' } },
    { ...base, transfer: { ...base.transfer, account: '999999999' } },
    { ...base, transfer: { ...base.transfer, note: 'Lunch!' } },
  ] satisfies GatewayDraft[]) {
    assert.deepEqual(await t.signAndExecute(base, t.signer, changed), { ok: false, reason: 'draft_mismatch' });
  }
  assert.deepEqual(
    await t.signAndExecute({ type: 'prepare_card_change', frozen: true }, t.signer, { type: 'prepare_card_change', frozen: false }),
    { ok: false, reason: 'draft_mismatch' },
  );
});

test('signature over a different challenge (forged binding) fails', async () => {
  const t = setup();
  await t.enroll();
  const c1 = await t.challenge(transfer(1000));
  const c2 = await t.challenge(transfer(1000));
  const sigForC1 = await t.signer.sign(c1.challenge, 'x');
  const res = await t.gateway.execute({ challengeId: c2.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(1000), signature: sigForC1 });
  assert.deepEqual(res, { ok: false, reason: 'signature_invalid' });
});

test('expired challenge fails (2-minute lifetime)', async () => {
  const t = setup();
  await t.enroll();
  const c = await t.challenge(transfer());
  assert.equal(c.expiresAt - (1_800_000_000_000), 120_000);
  const signature = await t.signer.sign(c.challenge, 'x');
  t.advance(120_000);
  const res = await t.gateway.execute({ challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature });
  assert.deepEqual(res, { ok: false, reason: 'challenge_expired' });
});

test('reused challenge fails, even after a successful execute', async () => {
  const t = setup();
  await t.enroll();
  const c = await t.challenge(transfer());
  const signature = await t.signer.sign(c.challenge, 'x');
  const req = { challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature };
  assert.ok((await t.gateway.execute(req)).ok);
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'challenge_already_used' });
});

test('a failed attempt also burns the challenge (no retry with a fixed signature)', async () => {
  const t = setup();
  await t.enroll();
  const c = await t.challenge(transfer());
  const good = await t.signer.sign(c.challenge, 'x');
  const base = { challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: transfer() };
  assert.deepEqual(await t.gateway.execute({ ...base, signature: 'AAAA' }), { ok: false, reason: 'signature_invalid' });
  assert.deepEqual(await t.gateway.execute({ ...base, signature: good }), { ok: false, reason: 'challenge_already_used' });
});

test('wrong key fails (another device\'s key signs this challenge)', async () => {
  const t = setup();
  await t.enroll();
  const attacker = new SimulatedSigner();
  await attacker.enroll(); // not enrolled for DEVICE
  assert.deepEqual(await t.signAndExecute(transfer(), attacker), { ok: false, reason: 'signature_invalid' });
});

test('wrong key type fails (RSA signature against an EC-enrolled device)', async () => {
  const t = setup();
  await t.enroll();
  const rsa = new SimulatedSigner('rsa-pkcs1-sha256');
  await rsa.enroll();
  assert.deepEqual(await t.signAndExecute(transfer(), rsa), { ok: false, reason: 'signature_invalid' });
});

// ── Enrollment, re-enrollment, revocation ──────────────────────────────

test('enrollment stores only the public key; malformed or weak keys are rejected', async () => {
  const keys = new MemoryDeviceKeyStore();
  const t = setup({ keys });
  await t.enroll();
  const stored = await keys.get(USER, DEVICE);
  assert.ok(stored);
  assert.deepEqual(Object.keys(stored).sort(), ['algorithm', 'deviceId', 'enrolledAt', 'keyVersion', 'publicKey', 'revokedAt', 'signerKind', 'userId']);
  assert.doesNotMatch(stored.publicKey, /PRIVATE/);
  for (const publicKey of ['', 'not base64!', Buffer.from('short').toString('base64')]) {
    const r = await t.gateway.enroll({ userId: USER, deviceId: 'd2', publicKey, algorithm: 'ecdsa-p256-sha256', signerKind: 'simulated' });
    assert.deepEqual(r, { ok: false, reason: 'invalid_public_key' });
  }
  // An RSA key enrolled under the EC tag is refused.
  const rsa = new SimulatedSigner('rsa-pkcs1-sha256');
  const k = await rsa.enroll();
  assert.deepEqual(await t.gateway.enroll({ userId: USER, deviceId: 'd3', publicKey: k.publicKey, algorithm: 'ecdsa-p256-sha256', signerKind: 'simulated' }), { ok: false, reason: 'invalid_public_key' });
});

test('re-enrollment replaces the key: old key fails, outstanding challenges die, new key works', async () => {
  const t = setup();
  await t.enroll();
  const oldSigner = t.signer;
  const pending = await t.challenge(transfer());
  const newSigner = new SimulatedSigner();
  const r = await t.enroll(newSigner);
  assert.equal(r.keyVersion, 2);
  const oldSig = await oldSigner.sign(pending.challenge, 'x');
  assert.deepEqual(
    await t.gateway.execute({ challengeId: pending.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature: oldSig }),
    { ok: false, reason: 'challenge_already_used' },
  );
  assert.deepEqual(await t.signAndExecute(transfer(), oldSigner), { ok: false, reason: 'signature_invalid' });
  assert.ok((await t.signAndExecute(transfer(), newSigner)).ok);
});

test('revoked device can get no challenge and cannot execute', async () => {
  const t = setup();
  await t.enroll();
  const c = await t.challenge(transfer());
  const sig = await t.signer.sign(c.challenge, 'x');
  assert.ok((await t.gateway.revoke({ userId: USER, deviceId: DEVICE })).ok);
  assert.deepEqual(await t.gateway.execute({ challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature: sig }), { ok: false, reason: 'challenge_already_used' });
  assert.deepEqual(await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'device_revoked' });
});

test('unenrolled device and invalid drafts get no challenge', async () => {
  const t = setup();
  assert.deepEqual(await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'device_not_enrolled' });
  await t.enroll();
  for (const draft of [
    { type: 'open_page', page: 'cards' },
    { type: 'prepare_transfer', transfer: { recipient: 'A', account: '12', amountCents: 1, note: '' } },
    { type: 'prepare_transfer', transfer: { recipient: 'A', account: '025183746', amountCents: -5, note: '' } },
    { type: 'prepare_transfer', transfer: { recipient: 'A', account: '025183746', amountCents: 1, note: '', extra: 1 } },
    { type: 'reset_demo', extra: true },
  ]) {
    assert.deepEqual(await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft }), { ok: false, reason: 'invalid_draft' });
  }
});

test('challenge for one device cannot be executed by another enrolled device', async () => {
  const t = setup();
  await t.enroll();
  const other = new SimulatedSigner();
  await t.enroll(other, 'device-b');
  const c = await t.challenge(transfer());
  const sig = await other.sign(c.challenge, 'x');
  assert.deepEqual(
    await t.gateway.execute({ challengeId: c.challengeId, userId: USER, deviceId: 'device-b', draft: transfer(), signature: sig }),
    { ok: false, reason: 'challenge_device_mismatch' },
  );
});

// ── Receipts (consumed by the app's single ledger function) ────────────

test('receipt redeems once, only for the same draft, and expires', async () => {
  const t = setup();
  await t.enroll();
  const draft = transfer();
  const res = await t.signAndExecute(draft);
  assert.ok(res.ok);
  const base = { receiptId: res.receipt.receiptId, userId: USER, deviceId: DEVICE };
  assert.deepEqual(await t.gateway.redeem({ ...base, draft: transfer(999) }), { ok: false, reason: 'draft_mismatch' });
  // A mismatch attempt burns it too.
  assert.deepEqual(await t.gateway.redeem({ ...base, draft }), { ok: false, reason: 'receipt_already_used' });

  const res2 = await t.signAndExecute(draft);
  assert.ok(res2.ok);
  const base2 = { receiptId: res2.receipt.receiptId, userId: USER, deviceId: DEVICE, draft };
  assert.deepEqual(await t.gateway.redeem(base2), { ok: true });
  assert.deepEqual(await t.gateway.redeem(base2), { ok: false, reason: 'receipt_already_used' });

  const res3 = await t.signAndExecute(draft);
  assert.ok(res3.ok);
  t.advance(60_000);
  assert.deepEqual(await t.gateway.redeem({ receiptId: res3.receipt.receiptId, userId: USER, deviceId: DEVICE, draft }), { ok: false, reason: 'receipt_expired' });
  assert.deepEqual(await t.gateway.redeem({ receiptId: 'rc_forged', userId: USER, deviceId: DEVICE, draft }), { ok: false, reason: 'unknown_receipt' });
});

test('reset_demo goes through the same signature + receipt path', async () => {
  const t = setup();
  await t.enroll();
  const res = await t.signAndExecute({ type: 'reset_demo' });
  assert.ok(res.ok);
  assert.deepEqual(await t.gateway.redeem({ receiptId: res.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: { type: 'reset_demo' } }), { ok: true });
});

// ── Fail closed / mock mode ────────────────────────────────────────────

test('cancelled biometric prompt produces no signature, so nothing executes', async () => {
  const t = setup();
  await t.enroll();
  const c = await t.challenge(transfer());
  t.signer.cancelNext = true;
  await assert.rejects(t.signer.sign(c.challenge, 'x'), { code: 'cancelled' });
});

test('mock (browser) keys are refused unless DEMO_MOCK_BIOMETRIC is on, including keys enrolled while it was on', async () => {
  const keys = new MemoryDeviceKeyStore();
  const mockSigner = createWebCryptoMockSigner();
  const off = setup({ keys, allowMock: false });
  const key = await mockSigner.enroll();
  assert.deepEqual(await off.gateway.enroll({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'mock' }), { ok: false, reason: 'signer_kind_not_allowed' });

  const on = setup({ keys, allowMock: true });
  assert.ok((await on.gateway.enroll({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'mock' })).ok);
  // The WebCrypto mock produces the same wire format as the device: it verifies.
  const res = await on.signAndExecute(transfer(), mockSigner);
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.receipt.signerKind, 'mock');

  // Flag switched off: the stored mock key is dead.
  const offAgain = setup({ keys, allowMock: false });
  assert.deepEqual(await offAgain.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'mock_signer_disabled' });
});

test('HTTP routes never accept simulated keys and fail closed on bad input', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bio-http-'));
  process.env.BIOMETRIC_KEYSTORE_PATH = path.join(dir, 'keys.json');
  process.env.BIOMETRIC_AUDIT_PATH = path.join(dir, 'audit.jsonl');
  const enroll = createBiometricHandler('enroll', undefined, signedIn);
  const s = new SimulatedSigner();
  const key = await s.enroll();
  const post = (h: typeof enroll, body: string) => h(new Request('http://localhost/api/x', { method: 'POST', body }));
  let res = await post(enroll, JSON.stringify({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'simulated' }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { ok: false, reason: 'signer_kind_not_allowed' });
  res = await post(createBiometricHandler('execute', undefined, signedIn), '{not json');
  assert.equal(res.status, 400);
  res = await post(createBiometricHandler('execute', undefined, signedIn), JSON.stringify({ challengeId: 'nope', userId: USER, deviceId: DEVICE, draft: transfer(), signature: 'AA' }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { ok: false, reason: 'unknown_challenge' });
  rmSync(dir, { recursive: true, force: true });
});

// ── Audit log ──────────────────────────────────────────────────────────

test('audit log records user, device, draft hash, result and reason, and no secrets or account numbers', async () => {
  const t = setup();
  await t.enroll();
  const good = await t.signAndExecute(transfer());
  assert.ok(good.ok);
  await t.signAndExecute(transfer(1000), t.signer, transfer(5000));
  const dump = JSON.stringify(t.audit.entries);
  for (const e of t.audit.entries) {
    assert.deepEqual(Object.keys(e).sort(), ['deviceId', 'draftHash', 'event', 'failureReason', 'result', 'timestamp', 'userId']);
  }
  const executes = t.audit.entries.filter(e => e.event === 'execute');
  assert.deepEqual(executes.map(e => [e.result, e.failureReason]), [['success', null], ['failure', 'draft_mismatch']]);
  assert.equal(executes[0].draftHash, draftHash(transfer()));
  assert.doesNotMatch(dump, /025183746|Alex Tan|Lunch/, 'no draft content');
  assert.doesNotMatch(dump, /ch_|rc_/, 'no challenge or receipt ids');
  const key = (await t.signer.enroll()).publicKey;
  assert.ok(!dump.includes(key.slice(20, 60)), 'no public key material');
});

// ── Persistence ────────────────────────────────────────────────────────

test('JSON file key store survives a restart; nothing but public keys is written', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bio-'));
  try {
    const file = path.join(dir, 'keys.json');
    const first = setup({ keys: new JsonFileDeviceKeyStore(file) });
    await first.enroll();
    const onDisk = readFileSync(file, 'utf8');
    assert.doesNotMatch(onDisk, /PRIVATE|signature|nonce/i);

    // "Restart": new store instance on the same file, new gateway, same signer.
    const second = setup({ keys: new JsonFileDeviceKeyStore(file) });
    const res = await second.signAndExecute(transfer(), first.signer);
    assert.ok(res.ok, 'no re-enrollment needed after restart');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical JSON is key-order independent and rejects undefined / non-finite numbers', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, 'x'], c: true } }), '{"a":{"c":true,"d":[1,"x"]},"b":1}');
  assert.equal(
    draftHash({ type: 'prepare_transfer', transfer: { recipient: 'A', account: '123456', amountCents: 5, note: '' } }),
    draftHash(JSON.parse('{"transfer":{"note":"","amountCents":5,"account":"123456","recipient":"A"},"type":"prepare_transfer"}')),
  );
  assert.throws(() => canonicalJson({ a: undefined }));
  assert.throws(() => canonicalJson({ a: Number.NaN }));
});

// ── End-to-end: app-side client → HTTP routes → gateway (web MOCK path) ──

test('e2e: app gateway client + WebCrypto mock signer + HTTP routes, then single-use redeem', async () => {
  const { enrollDevice, requestChallenge, executeSigned, redeemReceipt } = await import('../src/lib/biometric/gatewayClient');
  const t = setup({ allowMock: true });
  const routes: Record<string, (r: Request) => Promise<Response>> = {};
  for (const [route, action] of [
    ['/api/biometric/enroll', 'enroll'], ['/api/gateway/challenge', 'challenge'], ['/api/gateway/execute', 'execute'], ['/api/gateway/redeem', 'redeem'],
  ] as const) routes[route] = createBiometricHandler(action, () => t.gateway, signedIn);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    return routes[url.pathname](new Request(url, init));
  }) as typeof fetch;
  try {
    const signer = createWebCryptoMockSigner();
    const key = await signer.enroll();
    assert.ok((await enrollDevice({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'mock' })).ok);
    const draft = transfer(2500);
    const c = await requestChallenge({ userId: USER, deviceId: DEVICE, draft });
    assert.ok(c.ok);
    const signature = await signer.sign(c.challenge, 'x');
    const ex = await executeSigned({ challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft, signature });
    assert.ok(ex.ok, JSON.stringify(ex));
    const redeem = { receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft };
    assert.deepEqual(await redeemReceipt(redeem), { ok: true });
    assert.deepEqual(await redeemReceipt(redeem), { ok: false, reason: 'receipt_already_used' });
  } finally {
    globalThis.fetch = realFetch;
  }
});
