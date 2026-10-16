/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { callProvider, ProviderTimeoutError } from '../src/server/providerFetch';
import { replyLanguageNote } from '../src/server/chat';

/** A fetch that never answers until its signal aborts (a stalled provider). */
const stall: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
});

test('a stalled attempt is retried once and the retry answer is used', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    calls += 1;
    if (calls === 1) return stall(url, init);
    return new Response('{"ok":true}', { status: 200 });
  };
  const result = await callProvider(fetchImpl, 'https://provider.test', { method: 'POST' }, { attemptMs: 20 });
  assert.equal(calls, 2);
  assert.deepEqual(result, { ok: true, status: 200, text: '{"ok":true}' });
});

test('two stalled attempts give a ProviderTimeoutError (treated as a timeout)', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = (url, init) => { calls += 1; return stall(url, init); };
  await assert.rejects(callProvider(fetchImpl, 'https://provider.test', {}, { attemptMs: 10 }), (err: unknown) => {
    assert.ok(err instanceof ProviderTimeoutError);
    assert.equal((err as Error).name, 'AbortError');
    return true;
  });
  assert.equal(calls, 2);
});

test('when the overall budget aborts, there is no retry', async () => {
  let calls = 0;
  const overall = new AbortController();
  const fetchImpl: typeof fetch = (url, init) => { calls += 1; return stall(url, init); };
  setTimeout(() => overall.abort(), 10);
  await assert.rejects(callProvider(fetchImpl, 'https://provider.test', {}, { signal: overall.signal, attemptMs: 1_000 }));
  assert.equal(calls, 1);
});

test('HTTP errors are returned, not retried', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => { calls += 1; return new Response('busy', { status: 429 }); };
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { attemptMs: 1_000 });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
});

test('a network error is retried once', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed');
    return new Response('{}', { status: 200 });
  };
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { attemptMs: 1_000 });
  assert.equal(calls, 2);
  assert.equal(result.ok, true);
});

test('reply language note follows the newest user message', () => {
  assert.match(replyLanguageNote('What is my balance?'), /in English/);
  assert.match(replyLanguageNote('我的余额是多少？'), /in Simplified Chinese/);
  assert.match(replyLanguageNote('我的餘額是多少？'), /in Traditional Chinese/);
  assert.match(replyLanguageNote('帮我 transfer 20 SGD'), /in Simplified Chinese/);
});
