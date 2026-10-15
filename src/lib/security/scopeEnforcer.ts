/**
 * Scope Enforcement — deterministic classifier that runs BEFORE the LLM call.
 *
 * Defence in depth: this is a SECOND deterministic gate after the stage-1
 * input sanitiser.  If the sanitiser misses a subtle injection (stage 2
 * assumes each layer can fail), the scope enforcer still catches requests
 * that are clearly not banking-related.
 *
 * Categories:
 *   "banking"       — input mentions banking keywords; proceed to planner
 *   "out_of_scope"  — no banking keywords; return fixed refusal, no LLM call
 *   "flagged"       — stage-1 sanitiser flagged the input; route to out_of_scope
 *
 * This is intentionally conservative: if there's ANY banking keyword, we let
 * it through to the planner.  The planner LLM and the output-validation layer
 * (Layer 3) handle the actual banking interpretation.  The scope enforcer
 * only filters out the obviously non-banking traffic (recipes, jokes, code)
 * so we don't waste an LLM call on them AND so we never return LLM-generated
 * text for non-banking requests.
 */

import { OUT_OF_SCOPE_MESSAGE, type AgentCategory } from './config';

/**
 * Banking-related keywords.  If ANY of these appear in the (already
 * normalised) input, the input is classified as "banking".
 *
 * Keep this list broad — false positives (sending a banking question to the
 * planner) are cheap and safe.  False negatives (returning a fixed refusal
 * for a real banking request) are the harmful case.
 */
const BANKING_KEYWORDS: readonly string[] = [
  // Money / accounts
  'balance', 'account', 'money', 'transfer', 'send', 'pay', 'payment',
  'deposit', 'withdraw', 'withdrawal', 'funds', 'cash', 'dollar', 'sgd',
  'amount', 'transaction', 'transactions',

  // Recipients / payees
  'recipient', 'payee', 'send money to', 'pay to',

  // Cards
  'card', 'freeze', 'unfreeze', 'lock', 'unlock', 'debit', 'credit',

  // Savings / goals
  'savings', 'savings goal', 'goal', 'target', 'save',

  // Notifications
  'notification', 'notifications', 'unread', 'alert', 'summary',
  'summarize', 'summarise',

  // Navigation (app screens)
  'overview', 'activity', 'cards', 'preferences', 'settings', 'help',
  'support', 'help center', 'help centre',

  // Banking terms
  'bank', 'banking', 'pin', 'otp', 'password', 'login', 'log in',
  'sign in', 'register', 'subscription', 'subscribe', 'approve',
  'approval', 'confirm', 'confirm transfer', 'reject',

  // Investing (demo stock market)
  'stock', 'shares', 'invest', 'portfolio', 'buy', 'sell', 'market', 'ticker',

  // Common banking actions
  'how much', 'how much do i have', 'what is my balance',
  'show me my', 'open my', 'go to',
];

/**
 * Classify a sanitised input as banking or out_of_scope.
 *
 * @param sanitisedInput — the normalised, sanitised user input (from Layer 1)
 * @param flaggedBySanitiser — whether the stage-1 sanitiser flagged this input
 * @returns the category and, if out_of_scope/flagged, the fixed refusal message
 */
export function classifyScope(
  sanitisedInput: string,
  flaggedBySanitiser: boolean,
): { category: AgentCategory; message?: string } {
  // If the stage-1 sanitiser flagged the input, route to out_of_scope
  // with the "flagged" category so the webapp can log/display it differently.
  if (flaggedBySanitiser) {
    return { category: 'flagged', message: OUT_OF_SCOPE_MESSAGE };
  }

  const lower = sanitisedInput.toLowerCase();

  // Check for any banking keyword.
  for (const keyword of BANKING_KEYWORDS) {
    if (lower.includes(keyword)) {
      return { category: 'banking' };
    }
  }

  // No banking keywords found — out of scope.
  return { category: 'out_of_scope', message: OUT_OF_SCOPE_MESSAGE };
}
