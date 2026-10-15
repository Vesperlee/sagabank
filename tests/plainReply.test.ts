/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { toPlainText } from '../src/server/plainReply';

test('removes bold, italic and heading markers', () => {
  assert.equal(toPlainText('## Your balance\nYour balance is **SGD 12,500.00**.'), 'Your balance\nYour balance is SGD 12,500.00.');
  assert.equal(toPlainText('This is *fictional* data and __illustrative__ only.'), 'This is fictional data and illustrative only.');
  assert.equal(toPlainText('您的余额是 **SGD 12,500.00**。'), '您的余额是 SGD 12,500.00。');
});

test('turns Markdown bullets into plain bullets and keeps numbered lists', () => {
  assert.equal(
    toPlainText('I can help with:\n- **Transfers**\n* Cards\n1. **保存的帳號**: 025183746'),
    'I can help with:\n• Transfers\n• Cards\n1. 保存的帳號: 025183746',
  );
});

test('removes code, quotes, rules and link syntax', () => {
  assert.equal(toPlainText('Use `MRLN`.\n\n---\n\n> Note: demo only\n[Help](https://example.com)'), 'Use MRLN.\n\nNote: demo only\nHelp (https://example.com)');
  assert.equal(toPlainText('```\nSGD 50.00\n```'), 'SGD 50.00');
});

test('leaves ordinary text, maths and identifiers alone', () => {
  for (const text of ['5 * 3 = 15', 'Account 123-456-789', 'snake_case_name stays', 'Rate: 1 USD = 1.3552 SGD', 'Look at #1 on the list']) {
    assert.equal(toPlainText(text), text);
  }
});

test('drops stray unpaired bold markers', () => {
  assert.equal(toPlainText('Balance: **SGD 50'), 'Balance: SGD 50');
});
