/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { callProvider, ProviderTimeoutError } from '../src/server/providerFetch';
import { replyLanguageNote } from '../src/server/chat';

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** Answers `text` after `ms`, or rejects as soon as its signal aborts.  Records whether it was cancelled. */
function provider(plan: { ms: number; text?: string; status?: number; fail?: boolean }[]) {
  const state = { calls: 0, cancelled: [] as boolean[] };
  const fetchImpl: typeof fetch = (_url, init) => {
    const i = state.calls++;
    state.cancelled[i] = false;
    const step = plan[i] ?? plan.at(-1)!;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => step.fail ? reject(new TypeError('fetch failed')) : resolve(new Response(step.text ?? `answer ${i}`, { status: step.status ?? 200 })), step.ms);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); state.cancelled[i] = true; reject(abortError()); }, { once: true });
    });
  };
  return { fetchImpl, state };
}

test('a fast answer uses one request and sends no backup', async () => {
  const { fetchImpl, state } = provider([{ ms: 5 }]);
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 50 });
  assert.deepEqual(result, { ok: true, status: 200, text: 'answer 0' });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(state.calls, 1, 'no backup once the first request has answered');
});

test('a slow request gets a backup; the backup answers first and the slow one is cancelled', async () => {
  const { fetchImpl, state } = provider([{ ms: 1_000 }, { ms: 10 }]);
  const started = Date.now();
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 20 });
  assert.equal(result.text, 'answer 1');
  assert.equal(state.calls, 2);
  assert.equal(state.cancelled[0], true, 'the slow first request is cancelled');
  assert.ok(Date.now() - started < 500, 'did not wait for the slow request');
});

test('if the first request answers before the backup, the first answer is used', async () => {
  const { fetchImpl, state } = provider([{ ms: 40 }, { ms: 1_000 }]);
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 20 });
  assert.equal(result.text, 'answer 0');
  assert.equal(state.calls, 2);
  assert.equal(state.cancelled[1], true, 'the backup is cancelled');
});

test('a request that fails outright sends the backup at once', async () => {
  const { fetchImpl, state } = provider([{ ms: 1, fail: true }, { ms: 5 }]);
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 10_000 });
  assert.equal(result.text, 'answer 1');
  assert.equal(state.calls, 2);
});

test('when both requests fail, the error is passed on', async () => {
  const { fetchImpl, state } = provider([{ ms: 1, fail: true }, { ms: 1, fail: true }]);
  await assert.rejects(callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 10_000 }), /fetch failed/);
  assert.equal(state.calls, 2);
});

test('HTTP errors are results, not retried', async () => {
  const { fetchImpl, state } = provider([{ ms: 1, status: 429, text: 'busy' }]);
  const result = await callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 10_000 });
  assert.deepEqual(result, { ok: false, status: 429, text: 'busy' });
  assert.equal(state.calls, 1);
});

test('the overall budget aborting cancels every request', async () => {
  const { fetchImpl, state } = provider([{ ms: 10_000 }]);
  const overall = new AbortController();
  setTimeout(() => overall.abort(), 30);
  await assert.rejects(callProvider(fetchImpl, 'https://provider.test', {}, { signal: overall.signal, hedgeAfterMs: 10 }), { name: 'AbortError' });
  assert.equal(state.calls, 2);
  assert.ok(state.cancelled.every(Boolean), 'both requests cancelled');
});

test('with no answer at all, MAX_MS ends the call with a ProviderTimeoutError', async () => {
  const { fetchImpl } = provider([{ ms: 10_000 }]);
  await assert.rejects(callProvider(fetchImpl, 'https://provider.test', {}, { hedgeAfterMs: 5, maxMs: 30 }), (err: unknown) => err instanceof ProviderTimeoutError);
});

test('reply language note follows the newest user message', () => {
  assert.match(replyLanguageNote('What is my balance?'), /in English/);
  assert.match(replyLanguageNote('我的余额是多少？'), /in Simplified Chinese/);
  assert.match(replyLanguageNote('我的餘額是多少？'), /in Traditional Chinese/);
  assert.match(replyLanguageNote('帮我 transfer 20 SGD'), /in Simplified Chinese/);
});
