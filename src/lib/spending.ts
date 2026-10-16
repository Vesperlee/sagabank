/**
 * Spending breakdown for the Activity page's pie chart: money out grouped by
 * type (transfers, stocks, food and beverages, ...), with percentages that
 * add up to exactly 100.
 */

export type SpendingType = 'transfers' | 'stocks' | 'food' | 'shopping' | 'transport' | 'entertainment' | 'bills' | 'other';

type SpendingTransaction = { id: string; category: string; cents: number };

export type SpendingSlice = { type: SpendingType; label: string; color: string; cents: number; count: number; percent: number };

export type SpendingSummary = { slices: SpendingSlice[]; totalOutCents: number; totalInCents: number };

export const SPENDING_TYPES: Record<SpendingType, { label: string; color: string }> = {
  transfers: { label: 'Transfers', color: '#e52032' },
  stocks: { label: 'Stocks', color: '#3f6fb5' },
  food: { label: 'Food & beverages', color: '#d08a3c' },
  shopping: { label: 'Shopping', color: '#8b6bac' },
  transport: { label: 'Transport', color: '#3a9bb0' },
  entertainment: { label: 'Entertainment', color: '#c0587e' },
  bills: { label: 'Bills & utilities', color: '#b8a01e' },
  other: { label: 'Other', color: '#8a949c' },
};

const CATEGORY_TYPES: [RegExp, SpendingType][] = [
  [/food|drink|dining|restaurant|cafe|coffee|grocer/i, 'food'],
  [/shopping|retail|fashion/i, 'shopping'],
  [/transport|travel|taxi|ride|train|bus/i, 'transport'],
  [/entertainment|movie|cinema|music|stream|game/i, 'entertainment'],
  [/bill|utilit|phone|internet|insurance/i, 'bills'],
];

/** Transfers and stock trades are recognised by how the app creates them; everything else by category. */
export function spendingType(transaction: SpendingTransaction): SpendingType {
  if (transaction.id.startsWith('transfer-')) return 'transfers';
  if (transaction.id.startsWith('stock-')) return 'stocks';
  return CATEGORY_TYPES.find(([pattern]) => pattern.test(transaction.category))?.[1] ?? 'other';
}

/** Money out by type, largest first.  Percentages are whole numbers that sum to 100 (largest remainder). */
export function summarizeSpending(transactions: readonly SpendingTransaction[]): SpendingSummary {
  const totals = new Map<SpendingType, { cents: number; count: number }>();
  let totalOutCents = 0;
  let totalInCents = 0;
  for (const t of transactions) {
    if (t.cents > 0) { totalInCents += t.cents; continue; }
    if (t.cents === 0) continue;
    const type = spendingType(t);
    const current = totals.get(type) ?? { cents: 0, count: 0 };
    totals.set(type, { cents: current.cents - t.cents, count: current.count + 1 });
    totalOutCents -= t.cents;
  }
  const slices = [...totals].map(([type, { cents, count }]) => ({ type, ...SPENDING_TYPES[type], cents, count, percent: 0 }))
    .sort((a, b) => b.cents - a.cents);
  if (totalOutCents > 0) {
    const exact = slices.map(slice => slice.cents * 100 / totalOutCents);
    slices.forEach((slice, i) => { slice.percent = Math.floor(exact[i]); });
    let left = 100 - slices.reduce((sum, slice) => sum + slice.percent, 0);
    for (const i of exact.map((value, index) => index).sort((a, b) => (exact[b] % 1) - (exact[a] % 1))) {
      if (left-- <= 0) break;
      slices[i].percent += 1;
    }
  }
  return { slices, totalOutCents, totalInCents };
}
