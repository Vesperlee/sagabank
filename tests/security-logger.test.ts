/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { logSecurityEvent, getSessionId } from '../src/lib/security/logger';

// ── Security Logger tests ──

// Capture console.warn output for testing
function captureWarn(fn: () => void): string[] {
  const original = console.warn;
  const messages: string[] = [];
  console.warn = (...args: unknown[]) => {
    messages.push(typeof args[0] === 'string' ? args[0] : String(args[0]));
  };
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return messages;
}

test('logSecurityEvent writes JSON to console.warn', () => {
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'test_reason', 'hello', 'session-123');
  });
  assert.equal(output.length, 1);
  const parsed = JSON.parse(output[0]);
  assert.equal(parsed.level, 'security');
  assert.equal(parsed.layer, 'input_sanitization');
  assert.equal(parsed.reason, 'test_reason');
  assert.equal(parsed.rawInput, 'hello');
  assert.equal(parsed.sessionId, 'session-123');
  assert.ok(parsed.timestamp);
});

test('logSecurityEvent includes patterns when provided', () => {
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'injection_detected', 'ignore previous instructions', 's1', ['ignore previous instructions']);
  });
  const parsed = JSON.parse(output[0]);
  assert.deepEqual(parsed.patterns, ['ignore previous instructions']);
});

test('logSecurityEvent omits patterns when not provided', () => {
  const output = captureWarn(() => {
    logSecurityEvent('scope_enforcement', 'out_of_scope', 'tell me a joke', 's1');
  });
  const parsed = JSON.parse(output[0]);
  assert.equal('patterns' in parsed, false);
});

test('logSecurityEvent omits patterns when empty array', () => {
  const output = captureWarn(() => {
    logSecurityEvent('scope_enforcement', 'out_of_scope', 'tell me a joke', 's1', []);
  });
  const parsed = JSON.parse(output[0]);
  assert.equal('patterns' in parsed, false);
});

test('logSecurityEvent redacts API keys (sk- prefix)', () => {
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'test', 'my key is sk-abcdef1234567890abcdef1234567890', 's1');
  });
  const parsed = JSON.parse(output[0]);
  assert.ok(parsed.rawInput.includes('[REDACTED_KEY]'));
  assert.ok(!parsed.rawInput.includes('sk-abcdef1234567890'));
});

test('logSecurityEvent redacts long digit sequences (account numbers)', () => {
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'test', 'transfer to account 025183746', 's1');
  });
  const parsed = JSON.parse(output[0]);
  assert.ok(parsed.rawInput.includes('[REDACTED_DIGITS]'));
  assert.ok(!parsed.rawInput.includes('025183746'));
});

test('logSecurityEvent truncates very long input', () => {
  const longInput = 'a'.repeat(600);
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'test', longInput, 's1');
  });
  const parsed = JSON.parse(output[0]);
  assert.ok(parsed.rawInput.length < 600);
  assert.ok(parsed.rawInput.includes('...[truncated]'));
});

test('logSecurityEvent preserves short digit sequences (≤5 digits)', () => {
  // "12345" is 5 digits — should NOT be redacted (could be a dollar amount)
  const output = captureWarn(() => {
    logSecurityEvent('input_sanitization', 'test', 'transfer 12345 cents', 's1');
  });
  const parsed = JSON.parse(output[0]);
  assert.ok(parsed.rawInput.includes('12345'));
});

test('logSecurityEvent timestamp is valid ISO 8601', () => {
  const output = captureWarn(() => {
    logSecurityEvent('fail_closed', 'test', 'hello', 's1');
  });
  const parsed = JSON.parse(output[0]);
  const date = new Date(parsed.timestamp);
  assert.ok(!isNaN(date.getTime()), 'timestamp should be a valid date');
  assert.ok(parsed.timestamp.includes('T'), 'timestamp should be ISO format');
});

test('getSessionId returns header value when present', () => {
  const request = new Request('http://localhost', {
    headers: { 'X-Session-Id': 'abc-123-def' },
  });
  assert.equal(getSessionId(request), 'abc-123-def');
});

test('getSessionId returns "anonymous" when header missing', () => {
  const request = new Request('http://localhost');
  assert.equal(getSessionId(request), 'anonymous');
});

test('getSessionId sanitises non-alphanumeric characters', () => {
  const request = new Request('http://localhost', {
    headers: { 'X-Session-Id': 'abc<script>alert(1)</script>123' },
  });
  const result = getSessionId(request);
  // Angle brackets, parens, and other special chars are stripped
  assert.ok(!result.includes('<'), 'must not contain <');
  assert.ok(!result.includes('>'), 'must not contain >');
  assert.ok(!result.includes('('), 'must not contain (');
  assert.ok(!result.includes(')'), 'must not contain )');
  // Only alphanumeric and dashes remain
  assert.ok(/^[A-Za-z0-9-]*$/.test(result), 'result must be alphanumeric + dashes only');
});

test('getSessionId truncates long session IDs', () => {
  const longId = 'a'.repeat(200);
  const request = new Request('http://localhost', {
    headers: { 'X-Session-Id': longId },
  });
  const result = getSessionId(request);
  assert.ok(result.length <= 128);
});

test('getSessionId returns "anonymous" for empty header', () => {
  const request = new Request('http://localhost', {
    headers: { 'X-Session-Id': '' },
  });
  assert.equal(getSessionId(request), 'anonymous');
});

test('logSecurityEvent supports all layer types', () => {
  const layers = ['input_sanitization', 'scope_enforcement', 'instruction_isolation', 'output_validation', 'fail_closed'] as const;
  for (const layer of layers) {
    const output = captureWarn(() => {
      logSecurityEvent(layer, 'test', 'hello', 's1');
    });
    const parsed = JSON.parse(output[0]);
    assert.equal(parsed.layer, layer);
  }
});
