/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SAVINGS_GOAL, INITIAL_NOTIFICATIONS, isBankNotification, isSavingsGoal, isSavingsGoalUpdate, savingsGoalProgress } from '../src/lib/demoData';

test('default shared goal and notifications satisfy their boundary validators', () => {
  assert.equal(isSavingsGoal(DEFAULT_SAVINGS_GOAL), true);
  assert.ok(INITIAL_NOTIFICATIONS.every(isBankNotification));
  assert.deepEqual(savingsGoalProgress(DEFAULT_SAVINGS_GOAL), { percent: 72, remainingCents: 140000 });
});

test('a goal update may change its target and name but never the saved amount', () => {
  const update = { name: 'Holiday', targetCents: 600000 };
  assert.equal(isSavingsGoalUpdate(update), true);
  assert.equal(isSavingsGoalUpdate({ ...update, savedCents: 900000 }), false);
  assert.equal(isSavingsGoalUpdate({ ...update, balanceCents: 900000 }), false);
  for (const name of ['', ' ', ' Holiday', 'Holiday ', 'x'.repeat(61)]) {
    assert.equal(isSavingsGoalUpdate({ ...update, name }), false);
  }
  for (const targetCents of [0, -1, 1.01, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '600000']) {
    assert.equal(isSavingsGoalUpdate({ ...update, targetCents }), false);
  }
});

test('saved context rejects invalid cents and extra fields', () => {
  for (const savedCents of [-1, 1.01, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isSavingsGoal({ ...DEFAULT_SAVINGS_GOAL, savedCents }), false);
  }
  assert.equal(isSavingsGoal({ ...DEFAULT_SAVINGS_GOAL, savedCents: 0 }), true);
  assert.equal(isSavingsGoal({ ...DEFAULT_SAVINGS_GOAL, extra: true }), false);
});

test('lowering a target below savings marks it reached without negative remaining money', () => {
  assert.deepEqual(savingsGoalProgress({ ...DEFAULT_SAVINGS_GOAL, targetCents: 360000 }), { percent: 100, remainingCents: 0 });
  assert.deepEqual(savingsGoalProgress({ ...DEFAULT_SAVINGS_GOAL, targetCents: 100000 }), { percent: 100, remainingCents: 0 });
  assert.deepEqual(savingsGoalProgress({ name: 'Almost', savedCents: 999999, targetCents: 1000000 }), { percent: 99, remainingCents: 1 });
  assert.deepEqual(savingsGoalProgress({ name: 'Large', savedCents: Number.MAX_SAFE_INTEGER - 1, targetCents: Number.MAX_SAFE_INTEGER }), { percent: 99, remainingCents: 1 });
});

test('notification context requires complete, bounded records and boolean read status', () => {
  const notification = INITIAL_NOTIFICATIONS[0];
  assert.equal(isBankNotification({ ...notification, read: true }), true);
  assert.equal(isBankNotification({ ...notification, read: 'false' }), false);
  assert.equal(isBankNotification({ ...notification, body: '' }), false);
  assert.equal(isBankNotification({ ...notification, id: ' padded' }), false);
  assert.equal(isBankNotification({ ...notification, title: '   ' }), false);
  assert.equal(isBankNotification({ ...notification, body: 'body ' }), false);
  assert.equal(isBankNotification({ ...notification, body: 'x'.repeat(1001) }), false);
  assert.equal(isBankNotification({ ...notification, extra: true }), false);
});
