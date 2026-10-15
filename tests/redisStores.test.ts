/// <reference types="node" />
/**
 * Upstash Redis store layer, tested against an in-process fake Redis
 * (no network).  The real database is exercised only by
 * scripts/smoke-upstash.mts, which you run yourself.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBiometricGateway } from '../src/server/biometric/gateway';
import {
  AUDIT_MAX_ENTRIES, RedisAuditLog, RedisDeviceKeyStore, RedisEphemeralStore, type RedisLike,
} from '../src/server/biometric/redisStores';
import { createBiometricHandler, defaultGateway, selectStores } from '../src/server/biometric/http';
import { SimulatedSigner } from '../src/server/biometric/simulatedSigner';
import type { GatewayDraft } from '../src/lib/biometric/protocol';

// ── Fake Redis ──────────────────────────────────────────────────────────

class FakeRedis implements RedisLike {
  strings = new Map<string, { value: string; expiresAt: number | null }>();
  lists = new Map<string, string[]>();
  calls: { cmd: string; key: string; px?: number }[] = [];
  mode: 'ok' | 'error' | 'hang' = 'ok';
  constructor(public now: () => number) {}

  /** Yield like a network round trip, so concurrent calls interleave. */
  private async io(cmd: string, key: string, px?: number) {
    this.calls.push({ cmd, key, px });
    if (this.mode === 'error') throw new Error('ECONNREFUSED https://secret-host.upstash.io token=abc');
    if (this.mode === 'hang') await new Promise(() => {});
    await new Promise(r => setImmediate(r));
  }
  private live(key: string) {
    const e = this.strings.get(key);
    if (e && e.expiresAt !== null && this.now() >= e.expiresAt) { this.strings.delete(key); return undefined; }
    return e;
  }
  async get(key: string) { await this.io('get', key); return this.live(key)?.value ?? null; }
  async set(key: string, value: string, opts?: { px: number }) {
    await this.io('set', key, opts?.px);
    this.strings.set(key, { value, expiresAt: opts?.px ? this.now() + opts.px : null });
    return 'OK';
  }
  async getdel(key: string) {
    await this.io('getdel', key);
    // Read and delete in the same synchronous step: atomic, like Redis GETDEL.
    const e = this.live(key);
    this.strings.delete(key);
    return e?.value ?? null;
  }
  async lpush(key: string, ...values: string[]) {
    await this.io('lpush', key);
    const list = this.lists.get(key) ?? [];
    list.unshift(...values.reverse());
    this.lists.set(key, list);
    return list.length;
  }
  async ltrim(key: string, start: number, stop: number) {
    await this.io('ltrim', key);
    this.lists.set(key, (this.lists.get(key) ?? []).slice(start, stop + 1));
    return 'OK';
  }
  async lrange(key: string, start: number, stop: number) {
    await this.io('lrange', key);
    return (this.lists.get(key) ?? []).slice(start, stop + 1);
  }
  async del(...keys: string[]) {
    await this.io('del', keys[0]);
    let n = 0;
    for (const k of keys) n += Number(this.strings.delete(k)) + Number(this.lists.delete(k));
    return n;
  }
}

const USER = 'demo-user';
// HTTP handlers need a signed-in user; tests stand in for the session check.
const signedIn = async () => ({ userId: USER });
const DEVICE = 'device-a';
const transfer = (amountCents = 1000): GatewayDraft => ({
  type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents, note: '' },
});

function setup(opts: { timeoutMs?: number; maxEntries?: number } = {}) {
  let time = 1_800_000_000_000;
  const now = () => time;
  const redis = new FakeRedis(now);
  const storeOpts = { now, timeoutMs: opts.timeoutMs ?? 200 };
  const keys = new RedisDeviceKeyStore(redis, storeOpts);
  const ephemeral = new RedisEphemeralStore(redis, storeOpts);
  const audit = new RedisAuditLog(redis, { ...storeOpts, maxEntries: opts.maxEntries });
  const gateway = createBiometricGateway({ keys, ephemeral, audit, allowSimulated: true, now });
  const signer = new SimulatedSigner();
  return {
    redis, keys, ephemeral, audit, gateway, signer,
    advance: (ms: number) => { time += ms; },
    async enroll() {
      const key = await signer.enroll();
      const r = await gateway.enroll({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'simulated' });
      assert.ok(r.ok, JSON.stringify(r));
    },
    async signed(draft: GatewayDraft) {
      const c = await gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft });
      assert.ok(c.ok, JSON.stringify(c));
      return { challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft, signature: await signer.sign(c.challenge) };
    },
  };
}

// ── Required cases ──────────────────────────────────────────────────────

test('full flow on Redis stores: enroll, challenge, execute, redeem', async () => {
  const t = setup();
  await t.enroll();
  const ex = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex.ok, JSON.stringify(ex));
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: true });
});

test('challenge expiry: stored with a 2-minute Redis TTL and gone after it', async () => {
  const t = setup();
  await t.enroll();
  const req = await t.signed(transfer());
  const set = t.redis.calls.find(c => c.cmd === 'set' && c.key === `dcta:ch:${req.challengeId}`);
  assert.equal(set?.px, 120_000, 'TTL = 2 minutes');
  t.advance(120_000);
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'unknown_challenge' });
});

test('challenge single use: second consume is rejected as already used', async () => {
  const t = setup();
  await t.enroll();
  const req = await t.signed(transfer());
  assert.ok((await t.gateway.execute(req)).ok);
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'challenge_already_used' });
  assert.equal(await t.redis.get(`dcta:ch:${req.challengeId}`), null, 'deleted on consume');
});

test('concurrent consume: two simultaneous executes of one challenge, exactly one succeeds', async () => {
  for (let round = 0; round < 20; round++) {
    const t = setup();
    await t.enroll();
    const req = await t.signed(transfer());
    const results = await Promise.all([t.gateway.execute(req), t.gateway.execute(req)]);
    assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
  }
});

test('concurrent consume at the store level: one GETDEL wins for challenges and receipts', async () => {
  const t = setup();
  const exp = 1_800_000_000_000 + 60_000;
  await t.ephemeral.putChallenge({ challengeId: 'c1', challenge: 'x', userId: USER, deviceId: DEVICE, keyVersion: 1, draftHash: 'h', nonce: 'n', expiresAt: exp, used: false });
  await t.ephemeral.putReceipt({ receiptId: 'r1', userId: USER, deviceId: DEVICE, draftHash: 'h', expiresAt: exp, redeemed: false });
  const [a, b] = await Promise.all([t.ephemeral.takeChallenge('c1'), t.ephemeral.takeChallenge('c1')]);
  assert.equal([a, b].filter(r => r && r.used === false).length, 1);
  const [c, d] = await Promise.all([t.ephemeral.takeReceipt('r1'), t.ephemeral.takeReceipt('r1')]);
  assert.equal([c, d].filter(r => r && r.redeemed === false).length, 1);
  // Concurrent redeems through the gateway as well.
  await t.enroll();
  const ex = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex.ok);
  const redeem = { receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() };
  const both = await Promise.all([t.gateway.redeem(redeem), t.gateway.redeem(redeem)]);
  assert.equal(both.filter(r => r.ok).length, 1, JSON.stringify(both));
});

test('receipt: 60-second TTL, bound to the draft hash, single use', async () => {
  const t = setup();
  await t.enroll();
  const ex = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex.ok);
  const set = t.redis.calls.find(c => c.cmd === 'set' && c.key === `dcta:rc:${ex.receipt.receiptId}`);
  assert.equal(set?.px, 60_000);
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer(999999) }), { ok: false, reason: 'draft_mismatch' });
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'receipt_already_used' });

  const ex2 = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex2.ok);
  t.advance(60_000);
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex2.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'unknown_receipt' });
});

test('Redis errors make every step fail closed with store_unavailable (HTTP 503), never a pass', async () => {
  const t = setup();
  await t.enroll();
  const req = await t.signed(transfer());
  t.redis.mode = 'error';
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'store_unavailable' });
  assert.deepEqual(await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'store_unavailable' });
  const key = await new SimulatedSigner().enroll();
  assert.deepEqual(await t.gateway.enroll({ userId: USER, deviceId: 'd2', ...key, signerKind: 'simulated' }), { ok: false, reason: 'store_unavailable' });
  assert.deepEqual(await t.gateway.redeem({ receiptId: 'rc_x', userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'store_unavailable' });

  const res = await createBiometricHandler('challenge', () => t.gateway, signedIn)(new Request('http://localhost/api/gateway/challenge', {
    method: 'POST', body: JSON.stringify({ userId: USER, deviceId: DEVICE, draft: transfer() }),
  }));
  assert.equal(res.status, 503);
  const body = await res.text();
  assert.equal(body, JSON.stringify({ ok: false, reason: 'store_unavailable' }));
  assert.doesNotMatch(body, /upstash|token|ECONNREFUSED/i, 'provider error text never leaks');
});

test('Redis timeout fails closed within the timeout', async () => {
  const t = setup({ timeoutMs: 50 });
  await t.enroll();
  const req = await t.signed(transfer());
  t.redis.mode = 'hang';
  const started = Date.now();
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'store_unavailable' });
  assert.ok(Date.now() - started < 1000);
});

test('Redis fails after the receipt is consumed: redeem is rejected, so the ledger never applies it', async () => {
  const t = setup();
  await t.enroll();
  const ex = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex.ok);
  // Audit write (after GETDEL) fails.
  const realLpush = t.redis.lpush.bind(t.redis);
  t.redis.lpush = async () => { throw new Error('down'); };
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'store_unavailable' });
  t.redis.lpush = realLpush;
  assert.deepEqual(await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() }), { ok: false, reason: 'receipt_already_used' });
});

test('device keys persist (no TTL) across store instances; re-enroll and revoke work', async () => {
  const t = setup();
  await t.enroll();
  const set = t.redis.calls.find(c => c.cmd === 'set' && c.key === `dcta:device:${USER}:${DEVICE}`);
  assert.equal(set?.px, undefined, 'no expiry on device keys');

  // "Restart": new store + gateway on the same Redis; same phone key still works.
  const keys2 = new RedisDeviceKeyStore(t.redis);
  const gw2 = createBiometricGateway({ keys: keys2, ephemeral: new RedisEphemeralStore(t.redis, { now: () => 1_800_000_000_000 }), audit: new RedisAuditLog(t.redis), allowSimulated: true, now: () => 1_800_000_000_000 });
  const c = await gw2.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() });
  assert.ok(c.ok);
  assert.ok((await gw2.execute({ challengeId: c.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature: await t.signer.sign(c.challenge) })).ok);

  // Re-enroll: version bumps, old key stops working.
  const old = t.signer;
  const fresh = new SimulatedSigner();
  const r = await t.gateway.enroll({ userId: USER, deviceId: DEVICE, ...(await fresh.enroll()), signerKind: 'simulated' });
  assert.deepEqual(r, { ok: true, keyVersion: 2 });
  assert.equal((await t.keys.get(USER, DEVICE))?.keyVersion, 2);
  const c2 = await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() });
  assert.ok(c2.ok);
  assert.deepEqual(await t.gateway.execute({ challengeId: c2.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature: await old.sign(c2.challenge) }), { ok: false, reason: 'signature_invalid' });

  // Revoke: persisted, and challenges issued before it die.
  const c3 = await t.gateway.issueChallenge({ userId: USER, deviceId: DEVICE, draft: transfer() });
  assert.ok(c3.ok);
  assert.ok((await t.gateway.revoke({ userId: USER, deviceId: DEVICE })).ok);
  assert.ok((await t.keys.get(USER, DEVICE))?.revokedAt);
  assert.deepEqual(await t.gateway.execute({ challengeId: c3.challengeId, userId: USER, deviceId: DEVICE, draft: transfer(), signature: await fresh.sign(c3.challenge) }), { ok: false, reason: 'device_revoked' });
});

test('outstanding challenge from before a re-enrollment is rejected (key_rotated)', async () => {
  const t = setup();
  await t.enroll();
  const req = await t.signed(transfer());
  const fresh = new SimulatedSigner();
  assert.ok((await t.gateway.enroll({ userId: USER, deviceId: DEVICE, ...(await fresh.enroll()), signerKind: 'simulated' })).ok);
  assert.deepEqual(await t.gateway.execute(req), { ok: false, reason: 'key_rotated' });
});

test('audit log: append-only, newest first, capped, no secrets or draft content', async () => {
  const t = setup({ maxEntries: 5 });
  await t.enroll();
  for (let i = 0; i < 4; i++) await t.gateway.execute(await t.signed(transfer(1000 + i)));
  const list = t.redis.lists.get('dcta:audit')!;
  assert.equal(list.length, 5, 'capped');
  const entries = await t.audit.latest(10);
  assert.equal(entries[0].event, 'execute', 'newest first');
  for (const e of entries) {
    assert.deepEqual(Object.keys(e).sort(), ['deviceId', 'draftHash', 'event', 'failureReason', 'result', 'timestamp', 'userId']);
  }
  assert.doesNotMatch(list.join('\n'), /025183746|Alex Tan|ch_|rc_|MFkw/);
  assert.equal(AUDIT_MAX_ENTRIES, 1000);
});

test('every key is namespaced under "dcta:"', async () => {
  const t = setup();
  await t.enroll();
  const ex = await t.gateway.execute(await t.signed(transfer()));
  assert.ok(ex.ok);
  await t.gateway.redeem({ receiptId: ex.receipt.receiptId, userId: USER, deviceId: DEVICE, draft: transfer() });
  assert.ok(t.redis.calls.length > 5);
  for (const c of t.redis.calls) assert.match(c.key, /^dcta:/, c.key);
});

// ── Selection ───────────────────────────────────────────────────────────

test('store selection: Redis only with both variables; half-config or forced-Redis fails closed; otherwise local', async () => {
  const fake = () => new FakeRedis(Date.now);
  assert.equal(selectStores({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }, fake).kind, 'redis');
  assert.equal(selectStores({}, fake).kind, 'local');
  assert.equal(selectStores({ UPSTASH_REDIS_REST_URL: 'https://x' }, fake).kind, 'unavailable');
  assert.equal(selectStores({ UPSTASH_REDIS_REST_TOKEN: 't' }, fake).kind, 'unavailable');
  assert.equal(selectStores({ BIOMETRIC_STORE: 'redis' }, fake).kind, 'unavailable');
  assert.equal(selectStores({ BIOMETRIC_STORE: 'local', UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }, fake).kind, 'local');

  const broken = selectStores({ BIOMETRIC_STORE: 'redis' }, fake);
  const gw = createBiometricGateway({ ...broken, allowSimulated: true });
  const key = await new SimulatedSigner().enroll();
  assert.deepEqual(await gw.enroll({ userId: USER, deviceId: DEVICE, ...key, signerKind: 'simulated' }), { ok: false, reason: 'store_unavailable' });
});

test('startup log names the store type only, never the URL or token', () => {
  const saved = { ...process.env };
  const holder = globalThis as { __sagabankBiometricGateway?: unknown };
  const lines: string[] = [];
  const orig = console.info;
  console.info = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try {
    delete holder.__sagabankBiometricGateway;
    process.env.UPSTASH_REDIS_REST_URL = 'https://very-secret-host.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'super-secret-token-value';
    defaultGateway();
    const line = lines.find(l => l.includes('biometric_store_selected'));
    assert.ok(line);
    assert.equal(JSON.parse(line).store, 'redis');
    assert.doesNotMatch(lines.join('\n'), /very-secret-host|super-secret-token-value/);
  } finally {
    console.info = orig;
    delete holder.__sagabankBiometricGateway;
    for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});
