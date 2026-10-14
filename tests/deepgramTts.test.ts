import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeepgramTtsHandler } from '../src/server/deepgramTts';
import { speechChunks } from '../src/lib/speechChunks';

// Handlers need a signed-in user; tests stand in for the session check.
const signedIn = async () => ({ userId: 'demo-user' });

// Header fixture; actual audio decoding is covered by the provider smoke check.
const mp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(64)]);
const good = () => new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
const request = (body: unknown = { text: 'Please review SGD 10.00. No money has been sent.' }, init: RequestInit = {}) => new Request('http://localhost/api/tts', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...init,
});

test('Deepgram receives verbatim final text and a server-only key header', async () => {
  const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => 'private-key', fetch: async (url, init) => {
    assert.equal(url, 'https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Token private-key');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body, { text: 'Please review SGD 10.00. No money has been sent.' });
    assert.ok(!JSON.stringify(body).includes('private-key'));
    return good();
  } });
  const response = await handler(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const data = await response.json();
  assert.equal(data.mimeType, 'audio/mpeg');
  assert.deepEqual(Buffer.from(data.audio, 'base64'), mp3);
});

test('rejects invalid input and missing configuration without a provider call', async () => {
  const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => '', fetch: async () => { throw new Error('Must not call'); } });
  for (const body of [{}, { text: '' }, { text: 'x'.repeat(1001) }, { text: 'hi', apiKey: 'client-key' }, { text: 1 }]) {
    assert.equal((await handler(request(body))).status, 400);
  }
  assert.equal((await handler(request())).status, 503);
  assert.equal((await handler(request({}, { headers: { 'Content-Type': 'text/plain' } }))).status, 400);
  assert.equal((await handler(request({}, { headers: { 'Content-Type': 'application/json', Origin: 'https://foreign.example' } }))).status, 403);
  assert.equal((await handler(new Request('http://localhost/api/tts'))).status, 405);
});

for (const status of [301, 302, 307, 308, 400, 401, 402, 403, 404, 429, 500]) {
  test(`provider HTTP ${status} never leaks its body`, async () => {
    const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => 'private-key', fetch: async () => new Response('private-key private transcript', { status }) });
    const response = await handler(request());
    assert.equal(response.status, status === 429 ? 429 : 502);
    assert.doesNotMatch(await response.text(), /private-key|private transcript/);
  });
}

for (const [name, body, mime] of [
  ['empty audio', Buffer.alloc(0), 'audio/mpeg'],
  ['JSON error with HTTP 200', Buffer.from('{"error":"blocked"}'), 'application/json'],
  ['wrong format', mp3, 'audio/wav'],
  ['invalid MP3', Buffer.alloc(48), 'audio/mpeg'],
  ['oversized audio', Buffer.alloc(8 * 1024 * 1024 + 1), 'audio/mpeg'],
] as const) {
  test(`rejects ${name}`, async () => {
    const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => 'key', fetch: async () => new Response(body, { headers: { 'Content-Type': mime } }) });
    assert.equal((await handler(request())).status, 502);
  });
}

test('request cancellation aborts provider and discards late audio', async () => {
  const abort = new AbortController();
  let seen: AbortSignal | null | undefined;
  const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => 'key', fetch: async (_url, init) => { seen = init?.signal; abort.abort(); return good(); } });
  assert.equal((await handler(request(undefined, { signal: abort.signal }))).status, 504);
  assert.equal(seen?.aborted, true);
});

test('rate budget blocks excess speech requests and resets after a minute', async () => {
  let time = 0;
  const handler = createDeepgramTtsHandler({ authenticate: signedIn, apiKey: () => 'key', fetch: async () => good(), now: () => time });
  for (let i = 0; i < 60; i++) assert.equal((await handler(request())).status, 200);
  assert.equal((await handler(request())).status, 429);
  time = 60000;
  assert.equal((await handler(request())).status, 200);
});

test('long speech keeps all text, amount digits and Unicode intact within request limits', () => {
  const text = 'SGD 12.50 to Alex. 你好 😀 '.repeat(400);
  const chunks = speechChunks(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 1000));
  assert.ok(chunks.every(chunk => !/[\uD800-\uDBFF]$/.test(chunk)));
});
