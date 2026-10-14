/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptionHandler as configureTranscriptionHandler } from '../src/server/transcribe';
import type { transcribeAudio as TranscribeFn } from '../src/server/tencentAsr';

const testConfig = {
  sdkAppId: '1400000000',
  secretKey: 'test-secret-key',
  // Real-time ASR signs with the Tencent Cloud API key (TENCENT_CLOUD_SECRET_KEY),
  // which getTencentConfig() falls back to secretKey for when unset.
  cloudSecretKey: 'test-cloud-secret-key',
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
    authenticate: async () => ({ userId: 'demo-user' }),
    transcribe: async () => ({ text: 'Open my cards.' }),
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
  assert.ok(!body.error.includes(testConfig.cloudSecretKey));
  return body.error as string;
}

const mockTranscribe: typeof TranscribeFn = async (audioBuffer, _mime, opts) => {
  assert.ok(audioBuffer.length > 0);
  assert.ok(opts?.sdkAppId);
  assert.ok(opts?.cloudSecretKey);
  return { text: '  Send Alex $25.  ' };
};

test('transcribes via Tencent WebSocket ASR, returning only a draft transcript', async () => {
  let calls = 0;
  const post = handler({
    config: () => testConfig,
    transcribe: async (audioBuffer, mime, opts) => {
      calls += 1;
      assert.ok(audioBuffer.length > 0);
      assert.ok(opts?.sdkAppId === testConfig.sdkAppId);
      assert.ok(opts?.secretId === testConfig.secretId);
      assert.ok(opts?.cloudSecretKey === testConfig.cloudSecretKey);
      assert.ok(opts?.signal instanceof AbortSignal);
      return { text: '  Send Alex $25.  ' };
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
  const post = handler({ transcribe: async () => { calls += 1; return { text: 'x'.repeat(2000) }; } });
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
  const post = handler({ transcribe: async () => { calls += 1; return { text: 'Forbidden' }; } });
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
  const post = handler({ transcribe: async () => { calls += 1; return { text: 'Forbidden' }; } });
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
  const post = handler({ transcribe: async () => { calls += 1; return { text: 'Forbidden' }; } });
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
    transcribe: async () => { calls += 1; return { text: 'Allowed' }; },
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
  const provider = async () => { calls += 1; return { text: 'Allowed' }; };
  for (const config of [null, { ...testConfig, sdkAppId: '' }]) {
    await assertError(await handler({ config: () => config as typeof testConfig | null, transcribe: provider })(request()), 503);
  }
  assert.equal(calls, 0);
});

test('sanitizes Tencent error bodies and maps service errors', async () => {
  const post = handler({
    transcribe: async () => { throw new Error(`Sensitive: ${testConfig.secretId}`); },
  });
  await assertError(await post(request()), 502);
});

test('rejects empty or malformed Tencent transcripts and never truncates a long transcript into a command', async () => {
  for (const text of ['', ' \n ']) {
    await assertError(await handler({ transcribe: async () => ({ text }) })(request()), 502);
  }
  await assertError(await handler({ transcribe: async () => { throw new Error(`Private failure ${testConfig.secretId}`); } })(request()), 502);
  assert.match(await assertError(await handler({ transcribe: async () => ({ text: 'x'.repeat(2001) }) })(request()), 422), /too long/);
});

test('aborts timed-out requests and makes their active slots reusable', async () => {
  let calls = 0;
  let signal: AbortSignal | null | undefined;
  const post = handler({
    timeoutMs: 5,
    transcribe: async (_buf, _mime, opts) => {
      calls += 1;
      if (calls > 1) return { text: 'Recovered' };
      signal = opts?.signal;
      return new Promise<{ text: string }>((_resolve, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error(testConfig.secretId)), { once: true }));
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
    transcribe: async (_buf, _mime, opts) => {
      signal = opts?.signal;
      notifyStarted();
      return new Promise<{ text: string }>((_resolve, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error(testConfig.secretId)), { once: true }));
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
  const post = handler({ now: () => now, transcribe: async () => { calls += 1; return { text: 'Allowed' }; } });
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
  const pending: { resolve: (r: { text: string }) => void; reject: (e: Error) => void }[] = [];
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const post = handler({ transcribe: () => new Promise<{ text: string }>((resolve, reject) => {
    pending.push({ resolve, reject });
    if (pending.length === 2) notifyStarted();
  }) });
  const first = [post(request()), post(request())];
  await started;
  // Third request should be rate-limited (2 concurrent slots occupied)
  await assertError(await post(request()), 429);
  assert.equal(pending.length, 2);
  // Reject both — they should release their slots and produce 502
  pending.forEach(({ reject }) => reject(new Error(`Provider failure ${testConfig.secretId}`)));
  for (const response of await Promise.all(first)) await assertError(response, 502);
  // Wait for active slots to release
  await new Promise<void>((resolve) => setImmediate(resolve));
  const next = post(request());
  while (pending.length < 3) await new Promise<void>((resolve) => setImmediate(resolve));
  pending[2].resolve({ text: 'Recovered' });
  assert.equal((await next).status, 200);
});

// Keep mockTranscribe referenced to satisfy import
void mockTranscribe;
