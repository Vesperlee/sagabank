/// <reference types="node" />
/** Activity page pie chart: money out by type, percentages summing to 100. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spendingType, summarizeSpending } from '../src/lib/spending';

test('transfers and stock trades are recognised by id; everything else by category', () => {
  assert.equal(spendingType({ id: 'transfer-abc', category: 'lunch', cents: -500 }), 'transfers');
  assert.equal(spendingType({ id: 'stock-abc', category: 'Investing · 2 shares', cents: -10000 }), 'stocks');
  assert.equal(spendingType({ id: '2', category: 'Food & drinks', cents: -650 }), 'food');
  assert.equal(spendingType({ id: '3', category: 'Shopping', cents: -7990 }), 'shopping');
  assert.equal(spendingType({ id: '4', category: 'Transport', cents: -212 }), 'transport');
  assert.equal(spendingType({ id: '5', category: 'Entertainment', cents: -2700 }), 'entertainment');
  assert.equal(spendingType({ id: '6', category: 'Bills & utilities', cents: -11840 }), 'bills');
  assert.equal(spendingType({ id: '7', category: 'Something new', cents: -100 }), 'other');
});

test('summarizes money out by type, largest first, and keeps money in separate', () => {
  const summary = summarizeSpending([
    { id: '1', category: 'Income', cents: 650000 },
    { id: 'transfer-a', category: 'lunch', cents: -5000 },
    { id: 'transfer-b', category: 'rent', cents: -5000 },
    { id: '2', category: 'Food & drinks', cents: -2500 },
    { id: 'stock-c', category: 'Investing', cents: -7500 },
    { id: 'stock-d', category: 'Investing', cents: 3000 },
  ]);
  assert.equal(summary.totalOutCents, 20000);
  assert.equal(summary.totalInCents, 653000);
  assert.deepEqual(summary.slices.map(s => [s.type, s.cents, s.count, s.percent]), [['transfers', 10000, 2, 50], ['stocks', 7500, 1, 38], ['food', 2500, 1, 12]]);
  assert.equal(summary.slices.reduce((sum, s) => sum + s.percent, 0), 100);
});

test('percentages always sum to exactly 100 and nothing is charted without spending', () => {
  const thirds = summarizeSpending([
    { id: '1', category: 'Shopping', cents: -100 },
    { id: '2', category: 'Transport', cents: -100 },
    { id: '3', category: 'Entertainment', cents: -100 },
  ]);
  assert.deepEqual(thirds.slices.map(s => s.percent).sort(), [33, 33, 34]);
  const tiny = summarizeSpending([{ id: '1', category: 'Bills', cents: -1_000_000 }, { id: '2', category: 'Transport', cents: -1 }]);
  assert.deepEqual(tiny.slices.map(s => s.percent), [100, 0]);
  assert.deepEqual(summarizeSpending([{ id: '1', category: 'Income', cents: 500 }]).slices, []);
  assert.deepEqual(summarizeSpending([]), { slices: [], totalOutCents: 0, totalInCents: 0 });
});
