/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveChatCommand, summarizeNotifications } from '../src/lib/chatCommands';
import { createApprovalController } from '../src/lib/approval';
import type { BankNotification } from '../src/lib/demoData';

test('visible menu names resolve to their allowed pages with common polite wording', () => {
  for (const [command, page] of [
    ['Open Help and Support', 'help'], ['Can you open Help & support?', 'help'],
    ['Please open "Help and Support"', 'help'], ['Open Settings', 'preferences'],
    ['Could you please take me to my settings page?', 'preferences'],
    ['Go to preferences, please.', 'preferences'], ['Open my savings goal', 'savings'],
  ]) assert.deepEqual(resolveChatCommand(command, {})?.action, { type: 'open_page', page }, command);
});

test('freeze then unfreeze needs separate approval for each and restores the active card', async () => {
  let frozen = false;
  const receipt = { receiptId: 'rc_test', draftHash: 'h', userId: 'demo-user', deviceId: 'd', signerKind: 'simulated' as const, issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER };
  const approvals = createApprovalController({
    getBalanceCents: () => 100,
    commit: async (action) => { if (action.type === 'prepare_card_change') frozen = action.frozen; return true; },
  });
  for (const [command, desired] of [['Freeze my card', true], ['Please unfreeze the card', false]] as const) {
    const result = resolveChatCommand(command, { frozen });
    assert.deepEqual(result?.action, { type: 'prepare_card_change', frozen: desired });
    const pending = approvals.propose(result?.action)!;
    assert.ok(pending);
    assert.notEqual(frozen, desired, 'preparing must not mutate card status');
    assert.equal((await approvals.approve(pending.id, receipt)).status, 'completed');
    assert.equal(frozen, desired);
    assert.equal((await approvals.approve(pending.id, receipt)).status, 'failed');
  }
  assert.equal(resolveChatCommand('Unfreeze my card', { frozen })?.action, undefined);
  assert.match(resolveChatCommand('Unfreeze my card', { frozen })!.reply, /already active/);
});

test('negated, hypothetical, quoted and compound requests do not match shortcuts', () => {
  for (const command of [
    'Do not unfreeze my card', "Don't freeze my card", 'How do I unfreeze my card?',
    'Can you explain how to open settings?', 'If my card is frozen, unfreeze my card',
    'Open settings and unfreeze my card', 'Unfreeze my card and send $10 to Alex',
    '"Unfreeze my card"', 'What does "open settings" mean?', 'Open approval',
    'Open https://example.com', 'Open constructor', 'Open __proto__', 'Open toString',
    'Do not summarise notifications', 'Summarise notifications and open settings', 'What are notifications?',
  ]) assert.equal(resolveChatCommand(command, {}), null, command);
});

test('summaries use current data, stay in chat and never consume unread notifications', () => {
  const notifications: BankNotification[] = [
    { id: '1', title: 'Salary received', body: 'Your salary arrived.', read: false },
    { id: '2', title: 'Security reminder', body: 'Never share your PIN.', read: true },
  ];
  const snapshot = JSON.stringify(notifications);
  for (const command of ['Summarise my notifications', 'Summarize notifications without opening the notification icon']) {
    const result = resolveChatCommand(command, { notifications });
    assert.deepEqual(Object.keys(result!), ['reply']);
    assert.match(result!.reply, /2 demo notifications \(1 unread\)/);
    assert.match(result!.reply, /Salary received/);
    assert.match(result!.reply, /Never share your PIN/);
  }
  const unread = resolveChatCommand('Read my unread notifications', { notifications })!;
  assert.match(unread.reply, /1 unread demo notification:/);
  assert.ok(!unread.reply.includes('Security reminder'));
  assert.equal(JSON.stringify(notifications), snapshot);
  assert.equal(summarizeNotifications([]), 'You have no notifications.');
  assert.equal(summarizeNotifications(notifications.map(n => ({ ...n, read: true })), true), 'You have no unread notifications.');
  assert.match(summarizeNotifications(undefined), /unavailable/);
});

test('large summaries remain within the response size limit', () => {
  const notifications = Array.from({ length: 50 }, (_, id) => ({ id: String(id), title: 'T'.repeat(120), body: 'B'.repeat(1000), read: false }));
  const reply = summarizeNotifications(notifications);
  assert.ok(reply.length <= 8000);
  assert.match(reply, /Plus 40 more/);
});
