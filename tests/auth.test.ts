/**
 * Authentication: login challenges are single use, fingerprint enrollment and
 * the biometric gateway need a session for the same user, paid routes refuse
 * anonymous callers, and sessions can live in Redis.
 */
// Handlers below share one process-wide gateway: force the in-memory stores.
process.env.BIOMETRIC_STORE = 'local';

import { MemoryConversationAuditStore } from '../src/server/conversationAudit';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthGateway, seedDemoUser } from '../src/server/auth/gateway';
import {
  authenticateRequest, biometricChallengeHandler, biometricLoginHandler, enrollBiometricHandler, loginHandler,
  selectAuthStores, verifySessionHandler,
} from '../src/server/auth/http';
import { RedisLoginChallengeStore, RedisSessionStore } from '../src/server/auth/redisStores';
import {
  MemoryLoginChallengeStore, MemoryRateLimitStore, MemorySessionStore, MemoryUserStore, MemoryVerificationCodeStore,
} from '../src/server/auth/stores';
import type { RedisLike } from '../src/server/biometric/redisStores';
import { createBiometricHandler } from '../src/server/biometric/http';
import { SimulatedSigner } from '../src/server/biometric/simulatedSigner';
import { createChatHandler } from '../src/server/chat';

async function setup() {
  let time = 1_000_000;
  const users = new MemoryUserStore();
  await seedDemoUser(users);
  const gateway = new AuthGateway({
    users, sessions: new MemorySessionStore(() => time), loginChallenges: new MemoryLoginChallengeStore(() => time),
    rateLimiter: new MemoryRateLimitStore(() => time), verificationCodes: new MemoryVerificationCodeStore(() => time), now: () => time,
  });
  return { gateway, advance: (ms: number) => { time += ms; } };
}

// ── Account freeze ───────────────────────────────────────────────────────

test('three wrong passwords freeze the account, end its sessions, and only the code unfreezes it', async () => {
  const { gateway } = await setup();
  const session = await gateway.loginPassword({ userId: 'demo-user', password: 'demo1234' });
  assert.ok(session.ok);
  assert.deepEqual(await gateway.loginPassword({ userId: 'demo-user', password: 'wrong' }), { ok: false, reason: 'wrong_password' });
  assert.deepEqual(await gateway.loginPassword({ userId: 'demo-user', password: 'wrong' }), { ok: false, reason: 'wrong_password' });
  assert.deepEqual(await gateway.loginPassword({ userId: 'demo-user', password: 'wrong' }), { ok: false, reason: 'account_frozen' });
  // Frozen: the right password is refused and the earlier session stops working.
  assert.deepEqual(await gateway.loginPassword({ userId: 'demo-user', password: 'demo1234' }), { ok: false, reason: 'account_frozen' });
  assert.deepEqual(await gateway.verifySession(session.token), { ok: false, reason: 'session_invalid' });

  const issued = await gateway.requestVerificationCode('demo-user');
  assert.ok(issued.ok);
  assert.deepEqual(await gateway.verifyCodeAndLogin({ userId: 'demo-user', code: 'nope00' }), { ok: false, reason: 'verification_code_invalid' });
  const unfrozen = await gateway.verifyCodeAndLogin({ userId: 'demo-user', code: issued.demoCode });
  assert.equal(unfrozen.ok, true);
  assert.equal((await gateway.loginPassword({ userId: 'demo-user', password: 'demo1234' })).ok, true);
});

/** A device key enrolled for demo-user, through a signed-in session. */
async function enrolledDevice(gateway: AuthGateway) {
  const signer = new SimulatedSigner();
  const key = await signer.enroll();
  assert.deepEqual(await gateway.enrollBiometric({ userId: 'demo-user', ...key }), { ok: true });
  return signer;
}

// ── Login challenges ─────────────────────────────────────────────────────

test('a fingerprint login challenge works once and cannot be replayed', async () => {
  const { gateway } = await setup();
  const signer = await enrolledDevice(gateway);
  const { challenge } = await gateway.issueBiometricChallenge();
  const signature = await signer.sign(challenge);
  const login = { userId: 'demo-user', challenge, signature, algorithm: signer.algorithm };
  const first = await gateway.loginBiometric(login);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(await gateway.loginBiometric(login), { ok: false, reason: 'biometric_verification_failed' });
});

test('a fingerprint login with a challenge the server never issued is rejected', async () => {
  const { gateway } = await setup();
  const signer = await enrolledDevice(gateway);
  const challenge = 'self-made-challenge';
  const result = await gateway.loginBiometric({ userId: 'demo-user', challenge, signature: await signer.sign(challenge), algorithm: signer.algorithm });
  assert.deepEqual(result, { ok: false, reason: 'biometric_verification_failed' });
});

test('an expired fingerprint login challenge is rejected', async () => {
  const { gateway, advance } = await setup();
  const signer = await enrolledDevice(gateway);
  const { challenge } = await gateway.issueBiometricChallenge();
  advance(60_001);
  const result = await gateway.loginBiometric({ userId: 'demo-user', challenge, signature: await signer.sign(challenge), algorithm: signer.algorithm });
  assert.deepEqual(result, { ok: false, reason: 'biometric_verification_failed' });
});

test('enrollment rejects unknown algorithms and keys that are not SPKI public keys', async () => {
  const { gateway } = await setup();
  const { publicKey } = await new SimulatedSigner().enroll();
  assert.deepEqual(await gateway.enrollBiometric({ userId: 'demo-user', publicKey, algorithm: 'none' }), { ok: false, reason: 'invalid_request' });
  assert.deepEqual(await gateway.enrollBiometric({ userId: 'demo-user', publicKey: 'bm90IGEga2V5', algorithm: 'ecdsa-p256-sha256' }), { ok: false, reason: 'invalid_public_key' });
});

test('a session reports the user’s display name and ends at logout', async () => {
  const { gateway } = await setup();
  const login = await gateway.loginPassword({ userId: 'demo-user', password: 'demo1234' });
  assert.ok(login.ok);
  assert.deepEqual(await gateway.verifySession(login.token), { ok: true, userId: 'demo-user', displayName: 'John Doe' });
  await gateway.logout(login.token);
  assert.deepEqual(await gateway.verifySession(login.token), { ok: false, reason: 'session_invalid' });
});

// ── HTTP: enrollment and the shared session check ────────────────────────

const post = (path: string, body: unknown, token?: string) => new Request(`http://localhost${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Session-Token': token } : {}) },
  body: JSON.stringify(body),
});

async function signIn(): Promise<string> {
  const res = await loginHandler(post('/api/auth/login', { userId: 'demo-user', password: 'demo1234' }));
  assert.equal(res.status, 200);
  return (await res.json() as { token: string }).token;
}

test('fingerprint enrollment needs a session and always enrolls the session’s own user', async () => {
  const signer = new SimulatedSigner();
  const key = await signer.enroll();
  const anonymous = await enrollBiometricHandler(post('/api/auth/enroll-biometric', { userId: 'demo-user', ...key }));
  assert.equal(anonymous.status, 401);

  const token = await signIn();
  // A userId in the body is ignored: the key goes to the signed-in user.
  const enrolled = await enrollBiometricHandler(post('/api/auth/enroll-biometric', { userId: 'someone-else', ...key }, token));
  assert.equal(enrolled.status, 200);

  const { challenge } = await (await biometricChallengeHandler(post('/api/auth/biometric-challenge', {}))).json() as { challenge: string };
  const login = await biometricLoginHandler(post('/api/auth/biometric-login', { userId: 'demo-user', challenge, signature: await signer.sign(challenge), algorithm: signer.algorithm }));
  assert.equal(login.status, 200);
});

test('authenticateRequest accepts only a live session token', async () => {
  const token = await signIn();
  assert.deepEqual(await authenticateRequest(post('/x', {}, token)), { userId: 'demo-user' });
  assert.equal(await authenticateRequest(post('/x', {})), null);
  assert.equal(await authenticateRequest(post('/x', {}, 'forged-token')), null);
  const verify = await verifySessionHandler(new Request('http://localhost/api/auth/verify-session', { headers: { 'X-Session-Token': token } }));
  assert.deepEqual(await verify.json(), { ok: true, userId: 'demo-user', displayName: 'John Doe' });
});

test('biometric gateway routes refuse anonymous callers and requests for another user', async () => {
  const token = await signIn();
  const { publicKey, algorithm } = await new SimulatedSigner().enroll();
  const handler = createBiometricHandler('revoke');
  const anonymous = await handler(post('/api/biometric/revoke', { userId: 'demo-user', deviceId: 'dev-1' }));
  assert.equal(anonymous.status, 401);
  const otherUser = await handler(post('/api/biometric/revoke', { userId: 'victim', deviceId: 'dev-1' }, token));
  assert.equal(otherUser.status, 403);
  assert.deepEqual(await otherUser.json(), { ok: false, reason: 'session_user_mismatch' });
  const enroll = await createBiometricHandler('enroll')(post('/api/biometric/enroll', { userId: 'victim', deviceId: 'dev-1', publicKey, algorithm, signerKind: 'keystore' }, token));
  assert.equal(enroll.status, 403);
});

test('chat refuses anonymous callers before calling the AI provider', async () => {
  let calls = 0;
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', appOrigin: () => undefined, fetch: async () => { calls += 1; return new Response('{}'); } });
  const res = await handler(post('/api/chat', { messages: [{ role: 'user', content: 'What is my balance?' }], balanceCents: 100 }));
  assert.equal(res.status, 401);
  assert.equal(calls, 0);
});

// ── Redis-backed auth stores ─────────────────────────────────────────────

class FakeRedis implements RedisLike {
  values = new Map<string, { value: string; expiresAt: number | null }>();
  constructor(private readonly now: () => number) {}
  private live(key: string) {
    const e = this.values.get(key);
    if (e && e.expiresAt !== null && this.now() >= e.expiresAt) { this.values.delete(key); return undefined; }
    return e;
  }
  async get(key: string) { return this.live(key)?.value ?? null; }
  async set(key: string, value: string, opts?: { px: number }) { this.values.set(key, { value, expiresAt: opts?.px ? this.now() + opts.px : null }); return 'OK'; }
  async getdel(key: string) { const e = this.live(key); this.values.delete(key); return e?.value ?? null; }
  async del(...keys: string[]) { keys.forEach(k => this.values.delete(k)); return keys.length; }
  async lpush() { return 0; }
  async ltrim() { return 'OK'; }
  async lrange() { return []; }
}

test('Redis sessions expire with the session and login challenges are taken once', async () => {
  let time = 1_000;
  const redis = new FakeRedis(() => time);
  const sessions = new RedisSessionStore(redis, { now: () => time });
  await sessions.put({ token: 't1', userId: 'demo-user', issuedAt: time, expiresAt: time + 30_000 });
  assert.equal((await sessions.get('t1'))?.userId, 'demo-user');
  assert.ok([...redis.values.keys()].every(k => k.startsWith('dcta:auth:')));
  time += 30_000;
  assert.equal(await sessions.get('t1'), null);

  const challenges = new RedisLoginChallengeStore(redis, { now: () => time });
  await challenges.put({ challenge: 'c1', expiresAt: time + 60_000 });
  assert.deepEqual(await challenges.take('c1'), { challenge: 'c1', expiresAt: time + 60_000 });
  assert.equal(await challenges.take('c1'), null);
});

test('auth store selection follows the biometric rules and fails closed on half config', async () => {
  assert.equal(selectAuthStores({}).kind, 'local');
  assert.equal(selectAuthStores({ BIOMETRIC_STORE: 'local', UPSTASH_REDIS_REST_URL: 'u', UPSTASH_REDIS_REST_TOKEN: 't' }).kind, 'local');
  assert.equal(selectAuthStores({ UPSTASH_REDIS_REST_URL: 'u', UPSTASH_REDIS_REST_TOKEN: 't' }, () => new FakeRedis(Date.now)).kind, 'redis');
  const half = selectAuthStores({ UPSTASH_REDIS_REST_URL: 'u' });
  assert.equal(half.kind, 'unavailable');
  await assert.rejects(half.sessions.get('t'));
});
