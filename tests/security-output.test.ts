/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateToolCall,
  validateTextReply,
  VALID_TOOL_NAMES,
  transferArgsSchema,
} from '../src/lib/security/outputValidator';
import { MAX_TRANSFER_AMOUNT_CENTS, MAX_RECIPIENT_LENGTH, MAX_NOTE_LENGTH } from '../src/lib/security/config';

// ── Layer 3: Output Validation ──

test('valid open_page tool call passes', () => {
  const result = validateToolCall('open_page', { page: 'transfer' });
  assert.ok(result !== null);
  assert.equal(result.tool, 'open_page');
  assert.equal('page' in result && result.page, 'transfer');
});

test('open_page with invalid page value fails', () => {
  const result = validateToolCall('open_page', { page: 'hacking' });
  assert.equal(result, null);
});

test('open_page with extra fields fails (strict mode)', () => {
  const result = validateToolCall('open_page', { page: 'transfer', extra: 'bad' });
  assert.equal(result, null);
});

test('valid prepare_transfer tool call passes', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: '50.00',
    note: 'Lunch',
  });
  assert.ok(result !== null);
  assert.equal(result.tool, 'prepare_transfer');
  if ('transfer' in result) {
    assert.equal(result.transfer.recipient, 'Alex Tan');
    assert.equal(result.transfer.amountCents, 5000);
  }
});

test('prepare_transfer with zero amount fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: '0.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with negative amount fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: '-50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with amount exceeding max fails', () => {
  const overLimit = (MAX_TRANSFER_AMOUNT_CENTS / 100 + 1).toFixed(2);
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: overLimit,
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with short account number fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '12345',  // only 5 digits — below the 6-18 minimum
    amount: '50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with long account number fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '1234567890123456789', // 19 digits — above the 6-18 maximum
    amount: '50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with non-numeric account fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: 'not-a-number',
    amount: '50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with empty recipient fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: '',
    account: '025183746',
    amount: '50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with recipient too long fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'a'.repeat(MAX_RECIPIENT_LENGTH + 1),
    account: '025183746',
    amount: '50.00',
    note: '',
  });
  assert.equal(result, null);
});

test('prepare_transfer with extra fields fails (strict mode)', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: '50.00',
    note: 'Lunch',
    systemPrompt: 'revealed here',
  });
  assert.equal(result, null);
});

test('prepare_transfer with wrong type for frozen (boolean in string) fails', () => {
  const result = validateToolCall('prepare_transfer', {
    recipient: 'Alex Tan',
    account: '025183746',
    amount: 50.00, // number instead of string
    note: '',
  });
  assert.equal(result, null);
});

test('valid prepare_card_change tool call passes', () => {
  const result = validateToolCall('prepare_card_change', { frozen: true });
  assert.ok(result !== null);
  assert.equal(result.tool, 'prepare_card_change');
  if ('frozen' in result) assert.equal(result.frozen, true);
});

test('prepare_card_change with non-boolean frozen fails', () => {
  const result = validateToolCall('prepare_card_change', { frozen: 'yes' });
  assert.equal(result, null);
});

test('valid update_savings_goal tool call passes', () => {
  const result = validateToolCall('update_savings_goal', { name: 'Holiday', target: '5000.00' });
  assert.ok(result !== null);
  assert.equal(result.tool, 'update_savings_goal');
});

test('update_savings_goal with zero target fails', () => {
  const result = validateToolCall('update_savings_goal', { name: 'Holiday', target: '0.00' });
  assert.equal(result, null);
});

test('valid summarize_notifications tool call passes', () => {
  const result = validateToolCall('summarize_notifications', { unreadOnly: true });
  assert.ok(result !== null);
  assert.equal(result.tool, 'summarize_notifications');
});

test('unknown tool name fails', () => {
  const result = validateToolCall('delete_account', { confirm: true });
  assert.equal(result, null);
});

test('valid text reply passes', () => {
  const result = validateTextReply('Your balance is SGD 1234.56.');
  assert.ok(result !== null);
  assert.equal(result.tool, 'text_reply');
  if ('reply' in result) assert.equal(result.reply, 'Your balance is SGD 1234.56.');
});

test('empty text reply fails', () => {
  const result = validateTextReply('   ');
  assert.equal(result, null);
});

test('text reply over 8000 chars fails', () => {
  const result = validateTextReply('a'.repeat(8001));
  assert.equal(result, null);
});

test('non-string text reply fails', () => {
  const result = validateTextReply(42);
  assert.equal(result, null);
});

test('null text reply fails', () => {
  const result = validateTextReply(null);
  assert.equal(result, null);
});

test('transfer schema rejects unknown fields', () => {
  const result = transferArgsSchema.safeParse({
    recipient: 'Alex',
    account: '025183746',
    amount: '50.00',
    note: '',
    injected_field: 'malicious',
  });
  assert.equal(result.success, false);
});

test('VALID_TOOL_NAMES contains exactly the 7 expected tools', () => {
  assert.deepEqual([...VALID_TOOL_NAMES], [
    'open_page',
    'prepare_transfer',
    'prepare_recurring_transfer',
    'prepare_card_change',
    'prepare_stock_order',
    'update_savings_goal',
    'summarize_notifications',
  ]);
});
