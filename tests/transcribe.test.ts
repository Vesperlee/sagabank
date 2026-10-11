/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptionHandler as configureTranscriptionHandler } from '../src/server/transcribe';

const testConfig = {
  sdkAppId: '1400000000',
  secretKey: 'test-secret-key',
  secretId: 'test-secret-id',
  region: 'ap-singapore',
  ttsVoiceType: '1010',
};
const endpoint = 'http://localhost:8081/api/transcribe';
const fileLimit = 5 * 1024 * 1024;

function handler(options: Parameters<typeof configureTranscriptionHandler>[0] = {}) {
  return configureTranscriptionHandler({
    config: () => testConfig,
    appOrigin: () => undefined,
    fetch: async () => Response.json({ Response: { Result: 'Open my cards.' } }),
    ...options,
  });
}

function audioForm(name = 'voice.webm', type = 'audio/webm', size = 8) {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(size)], { type }), name);
  return form;
}

function request(form = audioForm(), options: { url?: string; origin?: string | null; headers?: HeadersInit; signal?: AbortSignal } = {}) {
  const url = options.url ?? endpoint;
  const headers = new Headers(options.headers);
  if (options.origin !== null) headers.set('Origin', options.origin ?? new URL(url).origin);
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
  assert.ok(!body.error.includes(testConfig.secretId));
  assert.ok(!body.error.includes(testConfig.secretKey));
  return body.error as string;
}

test('transcribes via Tencent Flash ASR with credentials only in signed headers, returning only a draft transcript', async () => {
  let calls = 0;
  const post = handler({
    config: () => testConfig,
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url, 'https://asr.tencentcloudapi.com');
      assert.equal(init?.method, 'POST');
      assert.ok(init?.signal instanceof AbortSignal);
      assert.ok(init?.body instanceof String || typeof init?.body === 'string');
      // Verify the body contains base64 audio data and Tencent API params
      const body = JSON.parse(init.body as string);
      assert.equal(body.EngineModelType, '16k_en');
      assert.ok(body.Data); // base64 audio
      assert.ok(body.VoiceFormat); // format code
      // Verify the Authorization header uses TC3-HMAC-SHA256 (no raw key)
      const auth = (init.headers as Record<string, string>).Authorization ?? (init.headers as Headers).get('Authorization');
      assert.ok(auth?.startsWith('TC3-HMAC-SHA256 '));
      assert.ok(!auth?.includes(testConfig.secretKey));
      assert.ok(!JSON.stringify(body).includes(testConfig.secretId));
      assert.ok(!JSON.stringify(body).includes(testConfig.secretKey));
      return Response.json({ Response: { Result: '  Send Alex $25.  ', AudioDuration: 2 } });
    },
  });
  const response = await post(request(audioForm('private-user-filename.webm', 'audio/webm;codecs=opus')));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Send Alex $25.' });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls, 1);
});

test('accepts documented audio formats and exactly 5 MiB with a 2000-character transcript', async () => {
  let calls = 0;
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'x'.repeat(2000) } }); } });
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
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'Forbidden' } }); } });
  const missing = new FormData();
  const textField = new FormData(); textField.set('file', 'not an audio file');
  const wrongField = new FormData(); wrongField.set('audio', new Blob(['audio'], { type: 'audio/webm' }), 'voice.webm');
  const duplicate = audioForm(); duplicate.append('file', new Blob(['audio'], { type: 'audio/webm' }), 'second.webm');
  const selectedModel = audioForm(); selectedModel.append('model', 'attacker-selected-model');
  const suppliedKey = audioForm(); suppliedKey.append('apiKey', testConfig.secretId);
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
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'Forbidden' } }); } });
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
  const post = handler({ fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'Forbidden' } }); } });
  const getResponse = await post(new Request(endpoint));
  await assertError(getResponse, 405);
  assert.equal(getResponse.headers.get('Allow'), 'POST');
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })), 415);
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'bad' })), 400);
  await assertError(await post(new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test' } })), 400);
  assert.equal(calls, 0);
});

test('enforces public origin for proxy requests and permits native requests without origin', async () => {
  let calls = 0;
  const post = handler({
    appOrigin: () => 'https://digibank.example',
    fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'Allowed' } }); },
  });
  const base = { url: 'http://internal-proxy:3000/api/transcribe' };
  for (const origin of ['https://foreign.example', 'https://digibank.example.attacker.example', 'http://internal-proxy:3000']) {
    await assertError(await post(request(audioForm(), { ...base, origin })), 403);
  }
  assert.equal(calls, 0);
  assert.equal((await post(request(audioForm(), { ...base, origin: 'https://digibank.example' }))).status, 200);
  assert.equal((await post(request(audioForm(), { ...base, origin: null }))).status, 200);
  assert.equal(calls, 2);
});

test('requires configured Tencent credentials', async () => {
  let calls = 0;
  const provider: typeof fetch = async () => { calls += 1; return Response.json({ Response: { Result: 'Allowed' } }); };
  for (const config of [null, { ...testConfig, secretId: '' }]) {
    await assertError(await handler({ config: () => config as typeof testConfig | null, fetch: provider })(request()), 503);
  }
  assert.equal(calls, 0);
});

test('sanitizes Tencent error bodies and maps service errors', async () => {
  // Tencent API returns errors inside Response.Error
  const errorBody = JSON.stringify({ Response: { Error: { Code: 'InternalError', Message: `Sensitive: ${testConfig.secretId}` } } });
  const post = handler({ fetch: async () => new Response(errorBody, { status: 200 }) });
  await assertError(await post(request()), 502);
});

test('rejects empty or malformed Tencent transcripts and never truncates a long transcript into a command', async () => {
  for (const body of [null, [], {}, { Response: {} }, { Response: { Result: '' } }, { Response: { Result: ' \n ' } }]) {
    await assertError(await handler({ fetch: async () => Response.json(body) })(request()), 502);
  }
  await assertError(await handler({ fetch: async () => new Response(`Invalid JSON ${testConfig.secretId}`) })(request()), 502);
  await assertError(await handler({ fetch: async () => { throw new Error(`Private failure ${testConfig.secretId}`); } })(request()), 502);
  assert.match(await assertError(await handler({ fetch: async () => Response.json({ Response: { Result: 'x'.repeat(2001) } }) })(request()), 422), /too long/);
});

test('aborts timed-out requests and makes their active slots reusable', async () => {
  let calls = 0;
  let signal: AbortSignal | null | undefined;
  const post = handler({
    timeoutMs: 5,
    fetch: async (_url, init) => {
      calls += 1;
      if (calls > 1) return Response.json({ Response: { Result: 'Recovered' } });
      signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error(testConfig.secretId)), { once: true }));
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
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error(testConfig.secretId)), { once: true }));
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
  const post = handler({ now: () => now, fetch: async () => { calls += 1; return Response.json({ Response: { Result: 'Allowed' } }); } });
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
  pending.forEach((resolve) => resolve(new Response(testConfig.secretId, { status: 500 })));
  for (const response of await Promise.all(first)) await assertError(response, 502);
  const next = post(request());
  while (pending.length < 3) await new Promise<void>((resolve) => setImmediate(resolve));
  pending[2](Response.json({ Response: { Result: 'Recovered' } }));
  assert.equal((await next).status, 200);
});
