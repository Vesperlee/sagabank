/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { reject, isRejection, failClosed } from '../src/lib/security/failClosed';
import { SAFE_REFUSAL_MESSAGE } from '../src/lib/security/config';

// ── Layer 4: Fail Closed ──

test('reject() returns a SecurityRejection with the safe message', () => {
  const r = reject();
  assert.equal(r.rejected, true);
  assert.equal(r.message, SAFE_REFUSAL_MESSAGE);
});

test('reject() accepts a custom message', () => {
  const r = reject('Custom refusal');
  assert.equal(r.rejected, true);
  assert.equal(r.message, 'Custom refusal');
});

test('isRejection() identifies rejections', () => {
  assert.ok(isRejection(reject()));
  assert.ok(!isRejection(null));
  assert.ok(!isRejection(undefined));
  assert.ok(!isRejection({ reply: 'ok' }));
  assert.ok(!isRejection(42));
  assert.ok(!isRejection('text'));
});

test('failClosed returns the result on success', async () => {
  const result = await failClosed(() => Promise.resolve('ok'));
  assert.equal(result, 'ok');
});

test('failClosed returns rejection on null', async () => {
  const result = await failClosed(() => Promise.resolve(null));
  assert.ok(isRejection(result));
  assert.equal(result.message, SAFE_REFUSAL_MESSAGE);
});

test('failClosed returns rejection on undefined', async () => {
  const result = await failClosed(() => Promise.resolve(undefined));
  assert.ok(isRejection(result));
});

test('failClosed returns rejection when fn throws', async () => {
  const result = await failClosed(() => Promise.reject(new Error('something broke')));
  assert.ok(isRejection(result));
  assert.equal(result.message, SAFE_REFUSAL_MESSAGE);
  // The error message must NOT leak into the rejection
  assert.ok(!result.message.includes('something broke'));
});

test('failClosed returns rejection on timeout-like error', async () => {
  const result = await failClosed(() => {
    throw new Error('timeout');
  });
  assert.ok(isRejection(result));
  assert.ok(!result.message.includes('timeout'));
});

test('failClosed returns rejection on synchronous throw', async () => {
  const result = await failClosed(() => {
    throw 'non-error throw';
  });
  assert.ok(isRejection(result));
});

test('SAFE_REFUSAL_MESSAGE is non-empty and user-friendly', () => {
  assert.ok(SAFE_REFUSAL_MESSAGE.length > 10);
  assert.ok(SAFE_REFUSAL_MESSAGE.length < 200);
});
