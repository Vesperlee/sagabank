/**
 * Validator routing — the ONE place that decides whether a chat reply is
 * sent to the draft-review Validator.
 *
 * Every reply from /api/chat falls into exactly one route:
 *
 *   out_of_scope         fixed refusal, no LLM was called       → no validator
 *   flagged              sanitiser caught an injection         → no validator
 *   response             plain text answer (e.g. FD rates)     → no validator
 *   read_only_action     open_page (navigation only)           → no validator
 *   non_critical_action  update_savings_goal (metadata only)   → no validator
 *   critical_action      prepare_transfer / prepare_recurring_transfer / prepare_card_change → VALIDATOR
 *
 * Only `critical_action` is validated.  /api/validate enforces the same
 * rule server-side and rejects any other draft before calling the LLM.
 */

import { isAgentAction, type AgentAction, type CriticalAction } from './agent';

export const CRITICAL_ACTION_TYPES = ['prepare_transfer', 'prepare_recurring_transfer', 'prepare_card_change', 'prepare_stock_order'] as const;

export type ReplyRoute =
  | 'out_of_scope'
  | 'flagged'
  | 'response'
  | 'read_only_action'
  | 'non_critical_action'
  | 'critical_action';

export function isCriticalAction(action: AgentAction | null | undefined): action is CriticalAction {
  return !!action && (CRITICAL_ACTION_TYPES as readonly string[]).includes(action.type);
}

/** Classify a /api/chat reply body into its route. */
export function classifyReplyRoute(reply: { action?: unknown; category?: unknown }): ReplyRoute {
  if (reply.category === 'out_of_scope') return 'out_of_scope';
  if (reply.category === 'flagged') return 'flagged';
  // A refused reply can never carry an action into the validator.
  if (reply.category !== undefined && reply.category !== 'banking') return 'response';
  if (!isAgentAction(reply.action)) return 'response';
  if (isCriticalAction(reply.action)) return 'critical_action';
  if (reply.action.type === 'open_page') return 'read_only_action';
  return 'non_critical_action';
}

export function requiresValidation(route: ReplyRoute): boolean {
  return route === 'critical_action';
}
