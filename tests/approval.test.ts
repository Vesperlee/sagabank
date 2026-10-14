/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { APPROVAL_LIFETIME_MS, createApprovalController, validateTransferPayload } from '../src/lib/approval';
import type { CriticalAction } from '../src/lib/agent';
import type { GatewayReceipt } from '../src/lib/biometric/protocol';

const RECEIPT: GatewayReceipt = { receiptId: 'rc_test', draftHash: 'h', userId: 'demo-user', deviceId: 'd', signerKind: 'simulated', issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER };

const transferAction = (): CriticalAction => ({ type: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 10000, note: 'Lunch' } });

function fixture() {
  let time = 1000;
  let balance = 50000;
  let frozen = false;
  let mutations = 0;
  const controller = createApprovalController({
    now: () => time,
    getBalanceCents: () => balance,
    // Stands in for the ledger (BankContext.commitWithReceipt).
    commit: async (action) => {
      mutations++;
      if (action.type === 'prepare_transfer' || action.type === 'prepare_recurring_transfer') balance -= action.transfer.amountCents;
      else if (action.type === 'prepare_card_change') frozen = action.frozen;
      return true;
    },
  });
  return { controller, get balance() { return balance; }, get frozen() { return frozen; }, get mutations() { return mutations; }, setBalance(value: number) { balance = value; }, advance(value: number) { time += value; } };
}

test('preparing a critical action does not mutate balance or card status', async () => {
  const demo = fixture();
  const transfer = demo.controller.propose(transferAction());
  assert.ok(transfer);
  assert.equal(demo.balance, 50000);
  assert.equal(demo.mutations, 0);
  assert.equal(demo.controller.getLastResult(), null);
  demo.controller.propose({ type: 'prepare_card_change', frozen: true });
  assert.equal(demo.frozen, false);
  assert.equal(demo.mutations, 0);
});

test('noncritical savings edits cannot be mistaken for card change approvals', async () => {
  const demo = fixture();
  assert.equal(demo.controller.propose({ type: 'update_savings_goal', goal: { name: 'Holiday', targetCents: 750000 } }), null);
  assert.equal(demo.controller.getPending(), null);
  assert.equal(demo.mutations, 0);
});

test('approval executes the exact reviewed snapshot only once', async () => {
  const demo = fixture();
  const action = transferAction();
  const pending = demo.controller.propose(action)!;
  assert.equal(action.type, 'prepare_transfer');
  if (action.type !== 'prepare_transfer') throw new Error('Expected transfer');
  action.transfer.amountCents = 40000;
  action.transfer.account = '999999999';
  assert.equal(pending.action.type, 'prepare_transfer');
  if (pending.action.type !== 'prepare_transfer') throw new Error('Expected transfer');
  assert.equal(pending.action.transfer.amountCents, 10000);
  assert.equal(pending.action.transfer.account, '025183746');
  assert.ok(Object.isFrozen(pending));
  assert.ok(Object.isFrozen(pending.action));
  assert.ok(Object.isFrozen(pending.action.transfer));
  assert.equal(Reflect.set(pending.action.transfer, 'amountCents', 40000), false);
  const completed = (await demo.controller.approve(pending.id, RECEIPT));
  assert.equal(completed.status, 'completed');
  assert.match(completed.message, /025183746/);
  assert.equal(demo.balance, 40000);
  assert.equal(demo.mutations, 1);
  assert.equal(demo.controller.getPending(), null);
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'failed');
  assert.equal(demo.mutations, 1);
  assert.equal(demo.controller.getLastResult(), completed);
});

test('rejecting, dismissing via rejection, and expiration prevent execution', async () => {
  const demo = fixture();
  const rejected = demo.controller.propose(transferAction())!;
  assert.equal(demo.controller.reject(rejected.id).status, 'rejected');
  assert.equal((await demo.controller.approve(rejected.id, RECEIPT)).status, 'failed');
  const expired = demo.controller.propose(transferAction())!;
  demo.advance(APPROVAL_LIFETIME_MS);
  assert.equal((await demo.controller.approve(expired.id, RECEIPT)).status, 'expired');
  assert.equal((await demo.controller.approve(expired.id, RECEIPT)).status, 'failed');
  assert.equal(demo.balance, 50000);
  assert.equal(demo.mutations, 0);
});

test('recurring approval commits a transfer once without changing card status', async () => {
  const demo = fixture();
  const date = new Date();
  date.setDate(date.getDate() + 7);
  const pending = demo.controller.propose({
    type: 'prepare_recurring_transfer',
    transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 10000, note: 'Lunch', recurrence: 'monthly', nextDate: date.toISOString().slice(0, 10) },
  });
  assert.ok(pending);
  assert.equal(demo.balance, 50000);
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'completed');
  assert.equal(demo.balance, 40000);
  assert.equal(demo.frozen, false);
  assert.equal(demo.mutations, 1);
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'failed');
  assert.equal(demo.mutations, 1);
});

test('superseded and forged IDs cannot consume the current request or replace its status', async () => {
  const demo = fixture();
  const first = demo.controller.propose(transferAction())!;
  const second = demo.controller.propose({ type: 'prepare_card_change', frozen: true })!;
  assert.notEqual(first.id, second.id);
  const superseded = demo.controller.getLastResult();
  assert.equal(superseded?.id, first.id);
  assert.equal(superseded?.status, 'rejected');
  assert.equal((await demo.controller.approve(first.id, RECEIPT)).status, 'failed');
  assert.equal((await demo.controller.approve('forged-id', RECEIPT)).status, 'failed');
  assert.equal(demo.controller.reject(first.id).status, 'failed');
  assert.equal(demo.controller.getPending(), second);
  assert.equal(demo.controller.getLastResult(), superseded);
  assert.equal((await demo.controller.approve(second.id, RECEIPT)).status, 'completed');
  assert.equal(demo.frozen, true);
  assert.equal(demo.mutations, 1);
});

test('approval revalidates against the latest balance and never retries a failed request', async () => {
  const demo = fixture();
  const pending = demo.controller.propose(transferAction())!;
  demo.setBalance(500);
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'failed');
  assert.equal(demo.balance, 500);
  assert.equal(demo.mutations, 0);
  demo.setBalance(50000);
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'failed');
  assert.equal(demo.mutations, 0);
});

test('invalid actions never enter the approval queue', async () => {
  const demo = fixture();
  for (const invalid of [null, {}, { type: 'approve', approved: true }, { type: 'open_page', page: 'cards' }, { type: 'prepare_card_change', frozen: 'true' }, { type: 'prepare_transfer', transfer: { recipient: '', account: '1', note: '', amountCents: 1 } }]) {
    assert.equal(demo.controller.propose(invalid), null);
  }
  assert.equal(demo.controller.getPending(), null);
  assert.equal(demo.mutations, 0);
  const current = demo.controller.propose(transferAction());
  assert.equal(demo.controller.propose({ type: 'approve', approved: true }), null);
  assert.equal(demo.controller.getPending(), current);
});

test('the transfer mutation boundary rejects malformed details, unsafe amounts, and insufficient balance', async () => {
  const good = { recipient: ' Alex Tan ', account: '025183746', amountCents: 10000, note: ' Lunch ' };
  assert.deepEqual(validateTransferPayload(good, 50000), { ...good, recipient: 'Alex Tan', note: 'Lunch' });
  for (const invalid of [undefined, {}, { ...good, recipient: '' }, { ...good, recipient: 99 }, { ...good, account: 'abc123' }, { ...good, note: 'a'.repeat(121) }, { ...good, amountCents: -1 }, { ...good, amountCents: 0.5 }, { ...good, amountCents: Infinity }, { ...good, amountCents: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(validateTransferPayload(invalid, 50000), null);
  }
  assert.equal(validateTransferPayload(good, 500), null);
});

test('requests are consumed before the mutation callback, even on reentrant approval', async () => {
  let mutations = 0;
  let id = '';
  let inner = '';
  const controller = createApprovalController({
    getBalanceCents: () => 50000,
    commit: async () => { mutations++; inner = (await controller.approve(id, RECEIPT)).status; return true; },
  });
  id = controller.propose(transferAction())!.id;
  assert.equal((await controller.approve(id, RECEIPT)).status, 'completed');
  assert.equal(inner, 'failed');
  assert.equal(mutations, 1);
});

test('mutation failures are reported truthfully and cannot be replayed', async () => {
  for (const fail of [async () => false, async () => { throw new Error('Unavailable'); }]) {
    let calls = 0;
    const controller = createApprovalController({ getBalanceCents: () => 50000, commit: async () => { calls++; return fail(); } });
    const pending = controller.propose(transferAction())!;
    assert.equal((await controller.approve(pending.id, RECEIPT)).status, 'failed');
    assert.equal((await controller.approve(pending.id, RECEIPT)).status, 'failed');
    assert.equal(calls, 1);
  }
});

test('approval without a gateway receipt changes nothing and consumes the request', async () => {
  const demo = fixture();
  const pending = demo.controller.propose(transferAction())!;
  for (const bad of [null, undefined, { receiptId: 1 } as unknown as GatewayReceipt]) {
    const p = demo.controller.propose(transferAction())!;
    assert.equal((await demo.controller.approve(p.id, bad)).status, 'failed');
  }
  assert.equal((await demo.controller.approve(pending.id, RECEIPT)).status, 'failed', 'superseded');
  assert.equal(demo.mutations, 0);
  assert.equal(demo.balance, 50000);
});

test('expiry callback cannot expire a replaced request', async () => {
  const demo = fixture();
  const first = demo.controller.propose(transferAction())!;
  demo.advance(APPROVAL_LIFETIME_MS);
  const second = demo.controller.propose(transferAction())!;
  assert.equal(demo.controller.expire(first.id), null);
  assert.equal(demo.controller.getPending(), second);
  demo.advance(APPROVAL_LIFETIME_MS);
  assert.equal(demo.controller.expire(second.id)?.status, 'expired');
  assert.equal(demo.controller.getPending(), null);
  assert.equal(demo.mutations, 0);
});
