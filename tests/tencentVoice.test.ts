import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import { genUserSig, getTencentConfig } from '../src/server/tencentSig';
import { createTrtcSessionHandler } from '../src/server/trtcSession';
import { callTencent, signedHeaders } from '../src/server/tencentApi';

// Handlers need a signed-in user; tests stand in for the session check.
const signedIn = async () => ({ userId: 'demo-user' });

const config = { sdkAppId: '1400000000', secretKey: 'trtc-secret', cloudSecretKey: 'cloud-secret', secretId: 'cloud-id', region: 'ap-singapore' };
const request = (body: object, origin = 'http://localhost:8081') => new Request('http://localhost:8081/api/trtc-session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
const decode = (sig: string) => JSON.parse(inflateSync(Buffer.from(sig.replace(/\*/g, '+').replace(/-/g, '/').replace(/_/g, '='), 'base64')).toString());

test('UserSig follows TLS 2.0 including compressed JSON, duration and signed content', () => {
  const result = genUserSig(config.sdkAppId, config.secretKey, 'user_1');
  const doc = decode(result.userSig);
  assert.equal(doc['TLS.ver'], '2.0');
  assert.equal(doc['TLS.sdkappid'], 1400000000);
  assert.equal(doc['TLS.expire'], 900);
  assert.equal(result.expire, doc['TLS.time'] + 900);
  const content = `TLS.identifier:user_1\nTLS.sdkappid:1400000000\nTLS.time:${doc['TLS.time']}\nTLS.expire:900\n`;
  assert.equal(doc['TLS.sig'], createHmac('sha256', config.secretKey).update(content).digest('base64'));
  assert.throws(() => genUserSig(config.sdkAppId, config.secretKey, 'bad\nidentity'));
});

test('Cloud API signing binds POST, payload, date, service and canonical headers', () => {
  const options = { service: 'trtc' as const, action: 'StopAITranscription', version: '2019-07-22', secretId: 'id', secretKey: 'key', region: 'ap-singapore' };
  const headers = signedHeaders('{"Text":"Hello"}', options, 1700000000);
  assert.equal(headers.Host, 'trtc.intl.tencentcloudapi.com');
  assert.match(headers.Authorization, /Credential=id\/2023-11-14\/trtc\/tc3_request/);
  assert.notEqual(headers.Authorization, signedHeaders('{"Text":"Goodbye"}', options, 1700000000).Authorization);
  assert.match(headers.Authorization, /SignedHeaders=content-type;host,/);
});

test('session lifecycle uses distinct identities, matching string rooms and a signed stop capability', async () => {
  const calls: { action: string; body: Record<string, any> }[] = [];
  const post = createTrtcSessionHandler({ authenticate: signedIn, config: () => config, fetch: async (_url, init) => {
    calls.push({ action: new Headers(init?.headers).get('X-TC-Action')!, body: JSON.parse(String(init?.body)) });
    return Response.json({ Response: { TaskId: 'task-123' } });
  } });
  const credentialResponse = await post(request({ action: 'credentials' }));
  const credentials = await credentialResponse.json();
  assert.equal(credentialResponse.headers.get('Cache-Control'), 'no-store');
  assert.notEqual(credentials.userId, credentials.botId);
  assert.equal(credentials.sdkAppId, 1400000000);
  assert.equal(decode(credentials.userSig)['TLS.identifier'], credentials.userId);
  assert.ok(!JSON.stringify(credentials).includes(config.cloudSecretKey));
  const started = await (await post(request({ action: 'start', token: credentials.token }))).json();
  assert.equal(calls[0].action, 'StartAITranscription');
  assert.equal(calls[0].body.RoomId, credentials.roomId);
  assert.equal(calls[0].body.RoomIdType, 1);
  assert.equal(calls[0].body.TranscriptionParams.TargetUserId, credentials.userId);
  assert.equal(calls[0].body.TranscriptionParams.UserId, credentials.botId);
  assert.equal(decode(calls[0].body.TranscriptionParams.UserSig)['TLS.identifier'], credentials.botId);
  assert.equal((await post(request({ action: 'stop', token: credentials.token }))).status, 400);
  assert.equal((await post(request({ action: 'stop', token: started.token, taskId: 'attacker-task' }))).status, 200);
  assert.deepEqual(calls[1], { action: 'StopAITranscription', body: { TaskId: 'task-123' } });
  assert.equal((await post(request({ action: 'stop', token: `${started.token}x` }))).status, 401);
  assert.equal(calls.length, 2);
});

test('rejects foreign origins, oversized JSON, missing configuration and arbitrary actions', async () => {
  const post = createTrtcSessionHandler({ authenticate: signedIn, config: () => config });
  assert.equal((await post(request({ action: 'credentials' }, 'https://another.expo.app'))).status, 403);
  assert.equal((await post(request({ action: 'DestroyRoom' }))).status, 400);
  assert.equal((await post(request({ action: 'credentials', data: 'x'.repeat(40001) }))).status, 400);
  assert.equal((await createTrtcSessionHandler({ authenticate: signedIn, config: () => null })(request({ action: 'credentials' }))).status, 503);
  assert.equal((await post(request({ action: 'start', token: 'fake.signature' }))).status, 401);
});

test('accepts the address the page was opened on and APP_ORIGIN deployment URLs, but not other sites', async () => {
  const post = createTrtcSessionHandler({ authenticate: signedIn, config: () => config });
  const hosted = (origin: string, host = 'saga-bank.expo.app') => new Request('http://internal-worker/api/trtc-session', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Host: host }, body: JSON.stringify({ action: 'credentials' }),
  });
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = 'https://saga-bank.expo.app';
  try {
    // request.url is internal on EAS Hosting; the Host header is the public address.
    assert.equal((await post(hosted('https://saga-bank.expo.app'))).status, 200);
    assert.equal((await post(hosted('https://old-name-luna.expo.app', 'old-name-luna.expo.app'))).status, 200);
    assert.equal((await post(hosted('https://saga-bank--a1b2c3d4.expo.app', 'internal'))).status, 200);
    assert.equal((await post(hosted('https://another.expo.app'))).status, 403);
    assert.equal((await post(hosted('https://saga-bank.expo.app.attacker.example'))).status, 403);
    // Without APP_ORIGIN: the production alias routed to a deployment host is the same project.
    delete process.env.APP_ORIGIN;
    assert.equal((await post(hosted('https://saga-bank.expo.app', 'saga-bank--xmej3wv4pw.expo.app'))).status, 200);
    assert.equal((await post(hosted('https://saga-bank--xmej3wv4pw.expo.app', 'saga-bank.expo.app'))).status, 200);
    assert.equal((await post(hosted('https://saga-bank-evil.expo.app', 'saga-bank--xmej3wv4pw.expo.app'))).status, 403);
    assert.equal((await post(hosted('https://other--saga-bank.expo.app', 'saga-bank.expo.app'))).status, 403);
    assert.equal((await post(hosted('http://saga-bank.expo.app', 'saga-bank--xmej3wv4pw.expo.app'))).status, 403);
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previous;
  }
});

test('limits new sessions while allowing the owner to stop an existing task', async () => {
  const post = createTrtcSessionHandler({ authenticate: signedIn, config: () => config, fetch: async () => Response.json({ Response: { TaskId: 'task' } }) });
  const credential = await (await post(request({ action: 'credentials' }))).json();
  const started = await (await post(request({ action: 'start', token: credential.token }))).json();
  for (let i = 0; i < 28; i++) assert.equal((await post(request({ action: 'credentials' }))).status, 200);
  assert.equal((await post(request({ action: 'credentials' }))).status, 429);
  assert.equal((await post(request({ action: 'stop', token: started.token }))).status, 200);
});

test('does not leak provider messages or credentials in client errors', async () => {
  const post = createTrtcSessionHandler({ authenticate: signedIn, config: () => config, fetch: async () => Response.json({ Response: { Error: { Code: 'FailedOperation.NotAbility', Message: config.cloudSecretKey } } }) });
  const credential = await (await post(request({ action: 'credentials' }))).json();
  const response = await post(request({ action: 'start', token: credential.token }));
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.match(body, /Enable TRTC/);
  assert.ok(!body.includes(config.cloudSecretKey));
});

test('Tencent API errors expose only the error code', async () => {
  await assert.rejects(callTencent({}, { ...config, service: 'trtc', action: 'StopAITranscription', version: '2019-07-22', fetch: async () => Response.json({ Response: { Error: { Code: 'AuthFailure', Message: 'private details' } } }) }), error => error instanceof Error && !error.message.includes('private details'));
});

test('TRTC secret is never substituted for the independent Cloud API secret', () => {
  const saved = { ...process.env };
  try {
    process.env.TENCENT_SDK_APP_ID = config.sdkAppId;
    process.env.TENCENT_SECRET_KEY = config.secretKey;
    delete process.env.TENCENT_CLOUD_SECRET_KEY;
    assert.equal(getTencentConfig()?.cloudSecretKey, '');
  } finally { process.env = saved; }
});
