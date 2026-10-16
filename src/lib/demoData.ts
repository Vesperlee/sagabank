export type SavingsGoalUpdate = { name: string; targetCents: number };
export type SavingsGoal = SavingsGoalUpdate & { savedCents: number };
export type BankNotification = { id: string; title: string; body: string; read: boolean };
/** One row of the Home / Activity transaction list as sent to the chat assistant (cents < 0 is money out). */
export type ChatTransaction = { name: string; category: string; date: string; cents: number };

export const CHAT_TRANSACTION_LIMIT = 30;
const CHAT_TRANSACTION_TEXT = { name: 120, category: 160, date: 60 } as const;

export const DEFAULT_SAVINGS_GOAL: SavingsGoal = {
  name: 'That well-deserved getaway', savedCents: 360000, targetCents: 500000,
};

export const INITIAL_NOTIFICATIONS: BankNotification[] = [
  { id: 'salary', title: 'Salary received', body: 'Your September salary has arrived in your Saga Multiplier account.', read: false },
  { id: 'security-reminder', title: 'A little reminder', body: 'Never share your PIN or one-time password with anyone.', read: false },
];

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 60;
}

function isPositiveCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isSavingsGoalUpdate(value: unknown): value is SavingsGoalUpdate {
  return hasExactKeys(value, ['name', 'targetCents']) && isName(value.name) && isPositiveCents(value.targetCents);
}

export function isSavingsGoal(value: unknown): value is SavingsGoal {
  return hasExactKeys(value, ['name', 'targetCents', 'savedCents']) && isName(value.name) &&
    isPositiveCents(value.targetCents) && typeof value.savedCents === 'number' &&
    Number.isSafeInteger(value.savedCents) && value.savedCents >= 0;
}

export function isBankNotification(value: unknown): value is BankNotification {
  return hasExactKeys(value, ['id', 'title', 'body', 'read']) &&
    typeof value.id === 'string' && value.id === value.id.trim() && value.id.length > 0 && value.id.length <= 80 &&
    typeof value.title === 'string' && value.title === value.title.trim() && value.title.length > 0 && value.title.length <= 120 &&
    typeof value.body === 'string' && value.body === value.body.trim() && value.body.length > 0 && value.body.length <= 1000 &&
    typeof value.read === 'boolean';
}

/** The newest transactions in the shape /api/chat accepts, trimmed so the server never rejects them. */
export function toChatTransactions(transactions: readonly ChatTransaction[]): ChatTransaction[] {
  return transactions.slice(0, CHAT_TRANSACTION_LIMIT).map(t => ({
    name: t.name.trim().slice(0, CHAT_TRANSACTION_TEXT.name),
    category: t.category.trim().slice(0, CHAT_TRANSACTION_TEXT.category),
    date: t.date.trim().slice(0, CHAT_TRANSACTION_TEXT.date),
    cents: t.cents,
  }));
}

export function isChatTransaction(value: unknown): value is ChatTransaction {
  return hasExactKeys(value, ['name', 'category', 'date', 'cents']) &&
    typeof value.name === 'string' && value.name.length <= CHAT_TRANSACTION_TEXT.name &&
    typeof value.category === 'string' && value.category.length <= CHAT_TRANSACTION_TEXT.category &&
    typeof value.date === 'string' && value.date.length <= CHAT_TRANSACTION_TEXT.date &&
    Number.isSafeInteger(value.cents);
}

export function savingsGoalProgress(goal: SavingsGoal) {
  return {
    percent: goal.savedCents >= goal.targetCents ? 100 : Math.min(99, Math.floor(goal.savedCents / goal.targetCents * 100)),
    remainingCents: Math.max(0, goal.targetCents - goal.savedCents),
  };
}
