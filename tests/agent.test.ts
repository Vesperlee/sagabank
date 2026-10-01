/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_PAGES, isAgentAction } from '../src/lib/agent';

const transfer = { recipient: 'Alex Tan', account: '025183746', amountCents: 29, note: 'Lunch' };

test('the shared agent boundary accepts only navigation or a validated critical proposal', () => {
  for (const page of AGENT_PAGES) assert.equal(isAgentAction({ type: 'open_page', page }), true);
  assert.equal(isAgentAction({ type: 'prepare_transfer', transfer }), true);
  assert.equal(isAgentAction({ type: 'prepare_card_change', frozen: true }), true);
  assert.equal(isAgentAction({ type: 'prepare_card_change', frozen: false }), true);
  assert.equal(isAgentAction({ type: 'update_savings_goal', goal: { name: 'Holiday', targetCents: 750000 } }), true);
});

test('the shared boundary rejects execution, approval, extra keys and malformed nested payloads', () => {
  const invalid: unknown[] = [
    null, [], {}, 'open_page', { type: 'open_page' },
    { type: 'open_page', page: 'approval' }, { type: 'open_page', page: 'https://attacker.example' },
    { type: 'open_page', page: 'cards', approved: true },
    { type: 'execute_transfer', transfer }, { type: 'approve_transfer', transfer },
    { type: 'prepare_transfer', transfer, confirmed: true },
    { type: 'prepare_transfer', transfer: { ...transfer, approved: true } },
    { type: 'prepare_transfer', transfer: { recipient: transfer.recipient, account: transfer.account, amountCents: 29 } },
    { type: 'prepare_transfer', transfer: [] },
    { type: 'prepare_card_change', frozen: 'false' },
    { type: 'prepare_card_change', frozen: true, confirmed: true },
    { type: 'update_savings_goal', goal: { name: 'Holiday', targetCents: 750000 }, approved: true },
    { type: 'update_savings_goal', goal: { name: 'Holiday', targetCents: 750000, savedCents: 750000 } },
    ...[-1, 0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '750000'].map(targetCents => ({ type: 'update_savings_goal', goal: { name: 'Holiday', targetCents } })),
    ...['', ' ', ' Holiday ', 'a'.repeat(61), null].map(name => ({ type: 'update_savings_goal', goal: { name, targetCents: 750000 } })),
    ...[-1, 0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '29'].map((amountCents) => ({ type: 'prepare_transfer', transfer: { ...transfer, amountCents } })),
    ...['', ' ', ' Alex Tan ', 'a'.repeat(61), null].map((recipient) => ({ type: 'prepare_transfer', transfer: { ...transfer, recipient } })),
    ...['12345', '1'.repeat(19), '1e23456', ' 025183746 ', 25183746].map((account) => ({ type: 'prepare_transfer', transfer: { ...transfer, account } })),
    ...[null, ' Lunch ', 'a'.repeat(121)].map((note) => ({ type: 'prepare_transfer', transfer: { ...transfer, note } })),
  ];
  for (const action of invalid) assert.equal(isAgentAction(action), false, JSON.stringify(action));
});
