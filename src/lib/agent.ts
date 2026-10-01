import type { TransferPayload } from './banking';
import { isSavingsGoalUpdate, type SavingsGoalUpdate } from './demoData';

export const AGENT_PAGES = [
  'overview', 'activity', 'cards', 'transfer', 'notifications', 'account', 'help', 'preferences', 'savings',
] as const;

export type AgentPage = typeof AGENT_PAGES[number];

/** Savings metadata can be edited; transfers and card changes always require approval. */
export type AgentAction =
  | { type: 'open_page'; page: AgentPage }
  | { type: 'update_savings_goal'; goal: SavingsGoalUpdate }
  | { type: 'prepare_transfer'; transfer: TransferPayload }
  | { type: 'prepare_card_change'; frozen: boolean };

export type CriticalAction = Extract<AgentAction, { type: 'prepare_transfer' | 'prepare_card_change' }>;

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Validate the entire untrusted action at the server/client boundary, including nested fields. */
export function isAgentAction(value: unknown): value is AgentAction {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('type' in value)) return false;
  const action = value as Record<string, unknown>;
  if (action.type === 'open_page') {
    return hasExactKeys(action, ['type', 'page']) &&
      typeof action.page === 'string' && AGENT_PAGES.includes(action.page as AgentPage);
  }
  if (action.type === 'prepare_card_change') {
    return hasExactKeys(action, ['type', 'frozen']) && typeof action.frozen === 'boolean';
  }
  if (action.type === 'update_savings_goal') {
    return hasExactKeys(action, ['type', 'goal']) && isSavingsGoalUpdate(action.goal);
  }
  if (action.type !== 'prepare_transfer' || !hasExactKeys(action, ['type', 'transfer'])) return false;
  const transfer = action.transfer;
  return hasExactKeys(transfer, ['recipient', 'account', 'amountCents', 'note']) &&
    typeof transfer.recipient === 'string' && transfer.recipient === transfer.recipient.trim() &&
    transfer.recipient.length > 0 && transfer.recipient.length <= 60 &&
    typeof transfer.account === 'string' && /^\d{6,18}$/.test(transfer.account) &&
    typeof transfer.amountCents === 'number' && Number.isSafeInteger(transfer.amountCents) && transfer.amountCents > 0 &&
    typeof transfer.note === 'string' && transfer.note === transfer.note.trim() && transfer.note.length <= 120;
}
