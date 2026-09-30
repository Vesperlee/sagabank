/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMoney, parseAmountToCents, validateTransfer, type TransferDraft } from '../src/lib/banking';

const draft: TransferDraft = { recipient: ' Alex Tan ', account: '123456789', amount: '12.34', note: ' Lunch ' };

test('amounts become exact integer cents, including small decimals and whitespace', () => {
  for (const [input, expected] of [['0.01', 1], ['0.29', 29], ['1.1', 110], ['12', 1200], [' .50 ', 50], ['0002.05', 205]] as const) {
    assert.equal(parseAmountToCents(input), expected);
  }
});

test('rejects invalid, signed, exponential, fractional-cent and unsafe amounts', () => {
  for (const input of ['', ' ', '-1', '+1', '1e3', 'NaN', 'Infinity', '1,000', '1.001', '12.', '12.3.4', '90071992547409.92']) {
    assert.equal(parseAmountToCents(input), null, input);
  }
  assert.equal(parseAmountToCents('90071992547409.91'), Number.MAX_SAFE_INTEGER);
});

test('validates, trims and returns a transfer using integer cents', () => {
  assert.deepEqual(validateTransfer(draft, 1234), {
    valid: true,
    transfer: { recipient: 'Alex Tan', account: '123456789', amountCents: 1234, note: 'Lunch' },
  });
});

test('permits the exact balance and rejects overdrafts and zero', () => {
  assert.equal(validateTransfer({ ...draft, amount: '0.01' }, 1).valid, true);
  for (const [amount, balance] of [['12.35', 1234], ['0', 1234], ['0.00', 1234], ['0.01', 0]] as const) {
    const result = validateTransfer({ ...draft, amount }, balance);
    assert.equal(result.valid, false);
    if (!result.valid) assert.ok(result.errors.amount);
  }
});

test('requires a name and a 6–18 digit account number', () => {
  for (const account of ['123456', '123456789012345678']) assert.equal(validateTransfer({ ...draft, account }, 5000).valid, true);
  for (const account of ['', '12345', '1234567890123456789', '12345A', '12 3456']) {
    const result = validateTransfer({ ...draft, account }, 5000);
    assert.equal(result.valid, false);
    if (!result.valid) assert.ok(result.errors.account);
  }
  const result = validateTransfer({ ...draft, recipient: '   ' }, 5000);
  assert.equal(result.valid, false);
  if (!result.valid) assert.ok(result.errors.recipient);
});

test('invalid balances and overlong text cannot produce a transfer', () => {
  for (const balance of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal(validateTransfer(draft, balance).valid, false);
  assert.equal(validateTransfer({ ...draft, recipient: 'a'.repeat(61) }, 5000).valid, false);
  assert.equal(validateTransfer({ ...draft, note: 'a'.repeat(121) }, 5000).valid, false);
});

test('formats whole cents without losing precision or negative signs', () => {
  assert.equal(formatMoney(0), '0.00');
  assert.equal(formatMoney(1), '0.01');
  assert.equal(formatMoney(8000000), '80,000.00');
  assert.equal(formatMoney(-129), '-1.29');
  assert.equal(formatMoney(Number.MAX_SAFE_INTEGER), '90,071,992,547,409.91');
  assert.throws(() => formatMoney(12.5), RangeError);
});
