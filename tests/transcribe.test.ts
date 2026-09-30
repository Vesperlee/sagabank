/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptionHandler as configureTranscriptionHandler } from '../src/server/transcribe';

const testKey = 'test-only-transcription-key';
const testAccess = 'test-only-demo-access-code';
const endpoint = 'http://localhost:8081/api/transcribe';
const fileLimit = 5 * 1024 * 1024;

function handler(options: Parameters<typeof configureTranscriptionHandler>[0] = {}) {
  return configureTranscriptionHandler({
    apiKey: () => testKey, accessCode: () => undefined, appOrigin: () => undefined,
    allowLocalWithoutAccessCode: true, fetch: async () => Response.json({ text: 'Open my cards.' }),
    ...options,
  });
}

function audioForm(name = 'voice.webm', type = 'audio/webm', size = 8) {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(size)], { type }), name);
  return form;
}

function request(form = audioForm(), options: { url?: string; accessCode?: string; origin?: string | null; headers?: HeadersInit; signal?: AbortSignal } = {}) {
  const url = options.url ?? endpoint;
  const headers = new Headers(options.headers);
  if (options.origin !== null) headers.set('Origin', options.origin ?? new URL(url).origin);
  if (options.accessCode !== undefined) headers.set('X-Digi-Access-Code', options.accessCode);
  return new Request(url, { method: 'POST', headers, body: form, signal: options.signal });
}

async function assertError(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['error']);
  assert.equal(typeof body.error, 'string');
  assert.ok(body.error.length > 0);
  assert.ok(!body.error.includes(testKey));
  assert.ok(!body.error.includes(testAccess));
  return body.error as string;
}

test('transcribes with the fixed model and server key only in authorization, returning only a draft transcript', async () => {
  let calls = 0;
  const post = handler({
    apiKey: () => ` ${testKey} `,
    accessCode: () => testAccess,
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
      assert.equal(init?.method, 'POST');
      assert.deepEqual([...new Headers(init?.headers)], [['authorization', `Bearer ${testKey}`]]);
      assert.ok(init?.signal instanceof AbortSignal);
      assert.ok(init?.body instanceof FormData);
      const upload = init.body;
      assert.deepEqual([...upload.keys()], ['file', 'model']);
      assert.equal(upload.get('model'), 'gpt-transcribe');
      const file = upload.get('file');
      assert.ok(file && typeof file !== 'string');
      assert.equal(file.name, 'recording.webm');
      assert.equal(file.type, 'audio/webm;codecs=opus');
      assert.equal(file.size, 8);
      assert.ok(!JSON.stringify([...upload]).includes(testKey));
      assert.ok(!JSON.stringify([...upload]).includes(testAccess));
      return Response.json({ text: '  Send Alex $25.  ', action: { type: 'execute_transfer' }, internal: testKey });
    },
  });
  const response = await post(request(audioForm('private-user-filename.webm', 'audio/webm;codecs=opus'), { accessCode: testAccess }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Send Alex $25.' });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls, 1);
});

test('accepts documented audio formats and exactly 5 MiB with a 2000-character transcript', async () => {
  let calls = 0;
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ text: 'x'.repeat(2000) }); } });
  for (const [name, type] of [
    ['voice.mp3', 'audio/mpeg'], ['voice.MP4', 'video/mp4'], ['voice.mpeg', 'audio/mpeg'],
    ['voice.mpga', 'audio/mpeg'], ['voice.m4a', 'audio/mp4'], ['voice.wav', 'audio/x-wav'], ['voice.webm', 'audio/webm'],
  ]) {
    const response = await post(request(audioForm(name, type, name.endsWith('.wav') ? fileLimit : 8)));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text.length, 2000);
  }
  assert.equal(calls, 7);
});

test('rejects missing, empty, duplicated, extra-field and unsupported audio before a provider call', async () => {
  let calls = 0;
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ text: 'Forbidden' }); } });
  const missing = new FormData();
  const textField = new FormData(); textField.set('file', 'not an audio file');
  const wrongField = new FormData(); wrongField.set('audio', new Blob(['audio'], { type: 'audio/webm' }), 'voice.webm');
  const duplicate = audioForm(); duplicate.append('file', new Blob(['audio'], { type: 'audio/webm' }), 'second.webm');
  const selectedModel = audioForm(); selectedModel.append('model', 'attacker-selected-model');
  const suppliedKey = audioForm(); suppliedKey.append('apiKey', testKey);
  for (const form of [missing, textField, wrongField, duplicate, selectedModel, suppliedKey, audioForm('empty.webm', 'audio/webm', 0)]) {
    await assertError(await post(request(form)), 400);
  }
  for (const [name, type] of [
    ['voice.exe', 'audio/webm'], ['voice.ogg', 'audio/ogg'], ['voice.webm', 'text/plain'],
    ['voice.wav', 'audio/webm'], ['voice.webm', 'application/octet-stream'], ['webm', 'audio/webm'],
  ]) await assertError(await post(request(audioForm(name, type))), 415);
  assert.equal(calls, 0);
});

test('bounds file sizes and raw multipart bytes, including streaming input without content length', async () => {
  let calls = 0;
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ text: 'Forbidden' }); } });
  await assertError(await post(request(audioForm('voice.webm', 'audio/webm', fileLimit + 1))), 413);
  await assertError(await post(request(audioForm(), { headers: { 'Content-Length': String(fileLimit + 16 * 1024 + 1) } })), 413);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(fileLimit));
      controller.enqueue(new Uint8Array(16 * 1024 + 1));
    },
    cancel() { cancelled = true; },
  });
  const streamedRequest = new Request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test' }, body: stream, duplex: 'half',
  } as RequestInit);
  await assertError(await post(streamedRequest), 413);
  assert.equal(cancelled, true);
  assert.equal(calls, 0);
});

test('rejects malformed multipart, incorrect methods and content types without a provider call', async () => {
  let calls = 0;
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ text: 'Forbidden' }); } });
  const getResponse = await post(new Request(endpoint));
  await assertError(getResponse, 405);
  assert.equal(getResponse.headers.get('Allow'), 'POST');
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })), 415);
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'bad' })), 400);
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test' } })), 400);
  assert.equal(calls, 0);
});

test('uses the same access gate for hosted and configured local clients', async () => {
  let calls = 0;
  const provider: typeof fetch = async () => { calls += 1; return Response.json({ text: 'Allowed' }); };
  for (const code of [undefined, '', 'short-code', 'a'.repeat(15)]) {
    const post = handler({ accessCode: () => code, fetch: provider });
    await assertError(await post(request(audioForm(), { url: 'https://digibank.example/api/transcribe', accessCode: code })), 503);
  }
  const post = handler({ accessCode: () => testAccess, fetch: provider });
  for (const accessCode of [undefined, '', 'wrong-code', 'a'.repeat(129)]) {
    await assertError(await post(request(audioForm(), { accessCode })), 401);
  }
  assert.equal(calls, 0);
  assert.equal((await post(request(audioForm(), { accessCode: testAccess }))).status, 200);
  assert.equal(calls, 1);
});

test('enforces public origin for proxy requests and permits authenticated native requests without origin', async () => {
  let calls = 0;
  const post = handler({
    appOrigin: () => 'https://digibank.example', accessCode: () => testAccess, allowLocalWithoutAccessCode: false,
    fetch: async () => { calls += 1; return Response.json({ text: 'Allowed' }); },
  });
  const base = { url: 'http://internal-proxy:3000/api/transcribe', accessCode: testAccess };
  for (const origin of ['https://foreign.example', 'https://digibank.example.attacker.example', 'http://internal-proxy:3000']) {
    await assertError(await post(request(audioForm(), { ...base, origin })), 403);
  }
  assert.equal(calls, 0);
  assert.equal((await post(request(audioForm(), { ...base, origin: 'https://digibank.example' }))).status, 200);
  assert.equal((await post(request(audioForm(), { ...base, origin: null }))).status, 200);
  assert.equal(calls, 2);
});

test('requires explicit local-development allowance without a code and a configured server API key', async () => {
  let calls = 0;
  const provider: typeof fetch = async () => { calls += 1; return Response.json({ text: 'Allowed' }); };
  const local = handler({ fetch: provider });
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal((await local(request(audioForm(), { url: `http://${hostname}:8081/api/transcribe` }))).status, 200);
  }
  const locked = handler({ fetch: provider, allowLocalWithoutAccessCode: false });
  await assertError(await locked(request()), 503);
  for (const key of [undefined, '  ']) {
    await assertError(await handler({ apiKey: () => key, fetch: provider })(request()), 503);
  }
  assert.equal(calls, 3);
});

test('sanitizes all provider error bodies and maps authentication, quota, format and service errors', async () => {
  for (const [providerStatus, clientStatus, message] of [
    [401, 503, /API key/], [403, 503, /model access/], [404, 503, /model access/],
    [429, 429, /billing and quota/], [400, 422, /could not read/], [415, 422, /could not read/], [500, 502, /could not respond/],
  ] as const) {
    const post = handler({ fetch: async () => new Response(`Sensitive provider details: ${testKey} ${testAccess}`, { status: providerStatus }) });
    assert.match(await assertError(await post(request()), clientStatus), message);
  }
});

test('rejects empty or malformed provider transcripts and never truncates a long transcript into a command', async () => {
  for (const body of [null, [], {}, { text: 123 }, { text: '' }, { text: ' \n ' }]) {
    await assertError(await handler({ fetch: async () => Response.json(body) })(request()), 502);
  }
  await assertError(await handler({ fetch: async () => new Response(`Invalid JSON ${testKey}`) })(request()), 502);
  await assertError(await handler({ fetch: async () => { throw new Error(`Private failure ${testKey}`); } })(request()), 502);
  assert.match(await assertError(await handler({ fetch: async () => Response.json({ text: 'x'.repeat(2001) }) })(request()), 422), /too long/);
});

test('aborts timed-out requests and makes their active slots reusable', async () => {
  let calls = 0;
  let signal: AbortSignal | null | undefined;
  const post = handler({
    timeoutMs: 5,
    fetch: async (_url, init) => {
      calls += 1;
      if (calls > 1) return Response.json({ text: 'Recovered' });
      signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error(testKey)), { once: true }));
    },
  });
  await assertError(await post(request()), 504);
  assert.equal(signal?.aborted, true);
  assert.equal((await post(request())).status, 200);
});

test('propagates client cancellation to transcription', async () => {
  const controller = new AbortController();
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  let signal: AbortSignal | null | undefined;
  const post = handler({
    fetch: async (_url, init) => {
      signal = init?.signal;
      notifyStarted();
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error(testKey)), { once: true }));
    },
  });
  const response = post(request(audioForm(), { signal: controller.signal }));
  await started;
  controller.abort();
  await assertError(await response, 504);
  assert.equal(signal?.aborted, true);
});

test('limits recordings to ten provider requests per minute and resets its window', async () => {
  let now = 1000;
  let calls = 0;
  const post = handler({ now: () => now, fetch: async () => { calls += 1; return Response.json({ text: 'Allowed' }); } });
  for (let index = 0; index < 10; index += 1) assert.equal((await post(request())).status, 200);
  const limited = await post(request());
  await assertError(limited, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.equal(calls, 10);
  now += 60_000;
  assert.equal((await post(request())).status, 200);
  assert.equal(calls, 11);
});

test('permits only two concurrent transcriptions and releases slots after a provider error', async () => {
  const pending: ((response: Response) => void)[] = [];
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const post = handler({ fetch: async () => new Promise<Response>((resolve) => {
    pending.push(resolve);
    if (pending.length === 2) notifyStarted();
  }) });
  const first = [post(request()), post(request())];
  await started;
  await assertError(await post(request()), 429);
  assert.equal(pending.length, 2);
  pending.forEach((resolve) => resolve(new Response(testKey, { status: 500 })));
  for (const response of await Promise.all(first)) await assertError(response, 502);
  const next = post(request());
  while (pending.length < 3) await new Promise<void>((resolve) => setImmediate(resolve));
  pending[2](Response.json({ text: 'Recovered' }));
  assert.equal((await next).status, 200);
});
