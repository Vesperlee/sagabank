/**
 * Server-level tests for the Validator service.
 *
 * These tests exercise the HTTP endpoint itself — request validation,
 * 400 errors, and the validator_unavailable fallback.
 *
 * The NanoGPT API is mocked by injecting a custom fetch function into
 * createApp({ fetchFn }) which is passed through to independentlyInterpret.
 *
 * Run:  npx tsx --test tests/server.test.ts
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import supertest from 'supertest';
import { createApp } from '../src/server.js';
import type { ValidatorInterpretation } from '../src/schemas.js';

/* ------------------------------------------------------------------ */
/* Mock helpers                                                         */
/* ------------------------------------------------------------------ */

/**
 * Create a mock fetch that returns a canned NanoGPT chat completion
 * response.
 */
function mockFetchOk(interpretations: ValidatorInterpretation[]): typeof fetch {
  return (async (_url: string | URL | Request, _init?: RequestInit) => {
    return new Response(JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: JSON.stringify({ actions: interpretations }),
        },
        finish_reason: 'stop',
      }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

/** Mock fetch that simulates a network error (rejected promise). */
function mockFetchNetworkError(): typeof fetch {
  return (async () => {
    throw new Error('ECONNREFUSED: Failed to connect to nano-gpt.com');
  }) as typeof fetch;
}

/** Mock fetch that simulates an API error (HTTP 500). */
function mockFetchApiError(): typeof fetch {
  return (async () => {
    return new Response(JSON.stringify({
      error: { message: 'Internal server error', type: 'server_error' },
    }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

/**
 * Create the Express app + supertest request with a mock fetch injected.
 * The fetch is passed through createApp -> independentlyInterpret -> NanoGPT SDK,
 * so no real network call is made.
 */
function createTestApp(mockFetch: typeof fetch) {
  process.env.NANOGPT_API_KEY = process.env.NANOGPT_API_KEY ?? 'test-key';
  const app = createApp({ fetchFn: mockFetch });
  return { app, request: supertest(app) };
}

/* ================================================================== */
/* 400 Input validation tests                                          */
/* ================================================================== */

test('S1 — 400 on missing body entirely', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send();
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'Invalid request body.');
  assert.ok(res.body.details.length > 0);
});

test('S2 — 400 on missing transcript', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    plannerDraft: { type: 'prepare_transfer', transfer: { recipient: 'Alex', account: '025183746', amountCents: 5000, note: '' } },
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('transcript'));
  assert.ok(detail, 'should have a transcript error');
});

test('S3 — 400 on empty transcript string', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    transcript: '',
    plannerDraft: { type: 'prepare_transfer', transfer: { recipient: 'Alex', account: '025183746', amountCents: 5000, note: '' } },
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('transcript'));
  assert.ok(detail);
  assert.match(detail.message, /non-empty/);
});

test('S4 — 400 on missing plannerDraft', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex',
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('plannerDraft'));
  assert.ok(detail);
});

test('S5 — 400 on plannerDraft with invalid intentType', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex',
    plannerDraft: { type: 'bogus_action', foo: 'bar' },
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('plannerDraft'));
  assert.ok(detail);
  assert.match(detail.message, /intentType|type/);
});

test('S6 — 400 on plannerDraft as empty array', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex',
    plannerDraft: [],
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('plannerDraft'));
  assert.ok(detail);
  assert.match(detail.message, /non-empty/);
});

test('S7 — 400 on non-string transcript (number)', async () => {
  const { request } = createTestApp(mockFetchOk([{ intentType: 'no_action' }]));
  const res = await request.post('/validate').send({
    transcript: 12345,
    plannerDraft: { type: 'no_action' },
  });
  assert.equal(res.status, 400);
  const detail = res.body.details.find((d: { path: string }) => d.path.includes('transcript'));
  assert.ok(detail);
});

/* ================================================================== */
/* Validator-unavailable fallback tests                                */
/* ================================================================== */

test('S8 — validator_unavailable freeze on network error (single action)', async () => {
  const { request } = createTestApp(mockFetchNetworkError());
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex Tan account 025183746',
    plannerDraft: { type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 5000, note: '' } },
  });

  // HTTP 200 — the service itself is fine, but the verdict is freeze
  assert.equal(res.status, 200);
  assert.equal(res.body.verdict, 'freeze_discrepancy');
  assert.match(res.body.freezeReason, /validator_unavailable/);
  assert.match(res.body.freezeReason, /Connection error|ECONNREFUSED|connect/i);
  assert.ok(res.body.clarifyingQuestion);
  assert.match(res.body.clarifyingQuestion, /unable to independently verify/);
  assert.ok(res.body.field_checks);
  assert.equal(res.body.field_checks[0].match, false);
});

test('S9 — validator_unavailable freeze on API error (single action)', async () => {
  const { request } = createTestApp(mockFetchApiError());
  const res = await request.post('/validate').send({
    transcript: 'Freeze my card',
    plannerDraft: { type: 'prepare_card_change', frozen: true },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.verdict, 'freeze_discrepancy');
  assert.match(res.body.freezeReason, /validator_unavailable/);
  // Should mention the API error
  assert.match(res.body.freezeReason, /500/);
});

test('S10 — validator_unavailable freeze on missing API key (single action)', async () => {
  // Temporarily remove the API key so independentlyInterpret throws
  const origKey = process.env.NANOGPT_API_KEY;
  process.env.NANOGPT_API_KEY = '';
  try {
    // Even with a mock fetch, the missing key check happens first
    const app = createApp({ fetchFn: mockFetchOk([{ intentType: 'no_action' }]) });
    const res = await supertest(app).post('/validate').send({
      transcript: 'Send fifty dollars to Alex Tan',
      plannerDraft: { type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 5000, note: '' } },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.verdict, 'freeze_discrepancy');
    assert.match(res.body.freezeReason, /validator_unavailable/);
    assert.match(res.body.freezeReason, /API key/i);
  } finally {
    process.env.NANOGPT_API_KEY = origKey;
  }
});

test('S11 — validator_unavailable freeze on network error (multi-action)', async () => {
  const { request } = createTestApp(mockFetchNetworkError());
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex Tan and freeze my card',
    plannerDraft: [
      { type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 5000, note: '' } },
      { type: 'prepare_card_change', frozen: true },
    ],
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.verdict, 'freeze_discrepancy');
  assert.ok(res.body.results);
  assert.equal(res.body.results.length, 2);
  // Every action should be frozen
  assert.ok(res.body.results.every((r: { verdict: string }) => r.verdict === 'freeze_discrepancy'));
  assert.ok(res.body.results.every((r: { freezeReason: string }) => r.freezeReason.includes('validator_unavailable')));
});

/* ================================================================== */
/* Happy path through the HTTP endpoint                                */
/* ================================================================== */

test('S12 — 200 pass through the HTTP endpoint (single action)', async () => {
  const { request } = createTestApp(mockFetchOk([{
    intentType: 'prepare_transfer',
    transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 5000, note: 'lunch money' },
  }]));
  const res = await request.post('/validate').send({
    transcript: 'Send fifty dollars to Alex Tan account 025183746 with note lunch money',
    plannerDraft: { type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 5000, note: 'lunch money' } },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.verdict, 'pass');
  assert.equal(res.body.freezeReason, undefined);
  assert.ok(res.body.field_checks);
  assert.ok(res.body.field_checks.every((c: { match: boolean }) => c.match));
});

test('S13 — health check returns 200 ok', async () => {
  const app = createApp({ fetchFn: mockFetchOk([{ intentType: 'no_action' }]) });
  const res = await supertest(app).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});
