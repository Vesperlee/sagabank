/**
 * Smoke test against the REAL Upstash database.  Run it yourself:
 *
 *   npx.cmd tsx scripts/smoke-upstash.mts
 *
 * Reads UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN from the
 * environment, or from .env.local if they are not set.  It never prints
 * either value.
 *
 * Uses only its own keys under "dcta:smoke:<random>:" (never real app data),
 * checks write/read, TTL expiry, single-use consume (including two at once)
 * and audit capping, then deletes every key it created.  About 25 small
 * Redis commands in total.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { RedisAuditLog, RedisDeviceKeyStore, RedisEphemeralStore } from '../src/server/biometric/redisStores';
import { createUpstashClient } from '../src/server/biometric/upstashClient';

function loadCredentials() {
  let url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  let token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if ((!url || !token) && existsSync('.env.local')) {
    for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(UPSTASH_REDIS_REST_URL|UPSTASH_REDIS_REST_TOKEN)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const value = m[2].replace(/^["']|["']$/g, '');
      if (m[1] === 'UPSTASH_REDIS_REST_URL') url ||= value; else token ||= value;
    }
  }
  return { url, token };
}

const { url, token } = loadCredentials();
if (!url || !token) {
  console.error('UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not found in the environment or .env.local.');
  process.exit(1);
}

const redis = createUpstashClient(url, token, 5000);
const prefix = `dcta:smoke:${randomBytes(4).toString('hex')}:`;
const created = new Set<string>();
const track = (key: string) => { created.add(prefix + key); };
let failures = 0;

async function step(name: string, fn: () => Promise<void>) {
  const started = Date.now();
  try {
    await fn();
    console.log(`PASS  ${name}  (${Date.now() - started} ms)`);
  } catch (err) {
    failures++;
    // Error name/message from our own checks only; provider errors are already
    // replaced by StoreUnavailableError, which carries no URL or token.
    console.log(`FAIL  ${name}  (${Date.now() - started} ms): ${err instanceof Error ? `${err.name}: ${err.message}` : 'error'}`);
  }
}
function check(cond: unknown, message: string) { if (!cond) throw new Error(message); }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const keys = new RedisDeviceKeyStore(redis, { prefix, timeoutMs: 5000 });
const eph = new RedisEphemeralStore(redis, { prefix, timeoutMs: 5000 });
const audit = new RedisAuditLog(redis, { prefix, timeoutMs: 5000, maxEntries: 2 });

console.log(`Upstash smoke test, test keys under "${prefix}*"`);

await step('write and read a device key (no expiry)', async () => {
  track('device:smoke-user:smoke-device');
  const record = {
    userId: 'smoke-user', deviceId: 'smoke-device', algorithm: 'ecdsa-p256-sha256' as const,
    publicKey: 'TEST-NOT-A-REAL-KEY', signerKind: 'simulated' as const, keyVersion: 1, enrolledAt: Date.now(), revokedAt: null,
  };
  await keys.put(record);
  const back = await keys.get('smoke-user', 'smoke-device');
  check(back && back.publicKey === record.publicKey && back.keyVersion === 1, 'read-back did not match');
});

await step('consume a challenge exactly once', async () => {
  track('ch:smoke-c1'); track('ch-used:smoke-c1');
  await eph.putChallenge({ challengeId: 'smoke-c1', challenge: 'x', userId: 'u', deviceId: 'd', keyVersion: 1, draftHash: 'smoke-hash', nonce: 'n', expiresAt: Date.now() + 30_000, used: false });
  const first = await eph.takeChallenge('smoke-c1');
  const second = await eph.takeChallenge('smoke-c1');
  check(first && first.used === false, 'first consume did not return the challenge');
  check(second && second.used === true, 'second consume was not reported as already used');
});

await step('two simultaneous consumes: exactly one wins (GETDEL)', async () => {
  track('rc:smoke-r1'); track('rc-used:smoke-r1');
  await eph.putReceipt({ receiptId: 'smoke-r1', userId: 'u', deviceId: 'd', draftHash: 'smoke-hash', expiresAt: Date.now() + 30_000, redeemed: false });
  const results = await Promise.all([eph.takeReceipt('smoke-r1'), eph.takeReceipt('smoke-r1')]);
  check(results.filter(r => r && r.redeemed === false).length === 1, `expected exactly one winner, got ${JSON.stringify(results.map(r => r?.redeemed))}`);
});

await step('TTL expiry: a 2-second challenge is gone after 3 seconds', async () => {
  track('ch:smoke-c2'); track('ch-used:smoke-c2');
  await eph.putChallenge({ challengeId: 'smoke-c2', challenge: 'x', userId: 'u', deviceId: 'd', keyVersion: 1, draftHash: 'h', nonce: 'n', expiresAt: Date.now() + 2000, used: false });
  await sleep(3000);
  check(await eph.takeChallenge('smoke-c2') === null, 'challenge still present after its TTL');
});

await step('audit list is capped (max 2 here; 1000 in the app)', async () => {
  track('audit');
  for (let i = 0; i < 3; i++) await audit.record({ event: 'execute', userId: 'smoke-user', deviceId: 'smoke-device', draftHash: `h${i}`, result: 'success', failureReason: null });
  const latest = await audit.latest(10);
  check(latest.length === 2 && latest[0].draftHash === 'h2', `unexpected audit contents: ${latest.map(e => e.draftHash).join(',')}`);
});

await step('clean up: delete every test key', async () => {
  await redis.del(...created);
  for (const key of created) check((await redis.get(key)) === null, `key left behind: ${key}`);
  const leftover = await redis.lrange(`${prefix}audit`, 0, 0);
  check(Array.isArray(leftover) && leftover.length === 0, 'audit test list left behind');
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
