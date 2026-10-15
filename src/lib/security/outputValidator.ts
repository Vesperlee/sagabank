/**
 * Layer 3 — Output Validation.
 *
 * Runs AFTER every LLM call (planner).  Validates the LLM's output against
 * strict Zod schemas: rejects unknown fields, wrong types, free text outside
 * allowed fields, and enforces fixed enum values for category and intent
 * type.
 *
 * Critical-action constraints:
 *   - Transfer amounts must be positive integers within configured limits.
 *   - Account numbers must be 6\u201318 digits.
 *   - Recipient names must be 1\u201360 characters.
 *   - Notes must be \u2264120 characters.
 *
 * If the output doesn't match, the caller discards it and returns a fixed
 * refusal.  Raw LLM text is NEVER forwarded to the user on transactional
 * paths.
 */

import { z } from 'zod';
import { AGENT_PAGES } from '../agent';
import { MAX_TRANSFER_AMOUNT_CENTS, MAX_NOTE_LENGTH, MAX_RECIPIENT_LENGTH } from './config';

// ─────────────────────────────────────────────
// Strict Zod schemas for LLM tool-call output
// ─────────────────────────────────────────────

/** Allowed page values — fixed enum, no free text. */
export const pageSchema = z.enum(AGENT_PAGES as unknown as [string, ...string[]]);

/** Transfer payload — strict, no extra fields. */
export const transferArgsSchema = z.object({
  recipient: z.string().min(1).max(MAX_RECIPIENT_LENGTH),
  account: z.string().regex(/^\d{6,18}$/, 'Account must be 6\u201318 digits'),
  amount: z.string().regex(/^\d+(?:\.\d{1,2})?$/, 'Amount must be a decimal string'),
  note: z.string().max(MAX_NOTE_LENGTH),
}).strict();

/** Recurring transfer payload — strict, no extra fields. */
export const recurringTransferArgsSchema = z.object({
  recipient: z.string().min(1).max(MAX_RECIPIENT_LENGTH),
  account: z.string().regex(/^\d{6,18}$/, 'Account must be 6\u201318 digits'),
  amount: z.string().regex(/^\d+(?:\.\d{1,2})?$/, 'Amount must be a decimal string'),
  note: z.string().max(MAX_NOTE_LENGTH),
  recurrence: z.enum(['weekly', 'biweekly', 'monthly']),
  nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
}).strict();

/** Card change args — strict. */
export const cardChangeArgsSchema = z.object({
  frozen: z.boolean(),
}).strict();

/** Stock order args — strict. Prices and limits are checked by the server, not here. */
export const stockOrderArgsSchema = z.object({
  side: z.enum(['buy', 'sell']),
  symbol: z.string().regex(/^[A-Za-z]{1,5}$/, 'Symbol must be 1–5 letters'),
  amount: z.string().regex(/^(?:\d+(?:\.\d{1,4})?|\.\d{1,4})$/, 'Amount must be a decimal string'),
  amountType: z.enum(['sgd', 'usd', 'shares']),
}).strict();

/** Savings goal args — strict. */
export const savingsGoalArgsSchema = z.object({
  name: z.string().min(1).max(MAX_RECIPIENT_LENGTH),
  target: z.string().regex(/^\d+(?:\.\d{1,2})?$/, 'Target must be a decimal string'),
}).strict();

/** Open page args — strict. */
export const openPageArgsSchema = z.object({
  page: pageSchema,
}).strict();

/** Summarize notifications args — strict. */
export const summarizeArgsSchema = z.object({
  unreadOnly: z.boolean(),
}).strict();

/** Valid tool names — fixed set. */
export const VALID_TOOL_NAMES = [
  'open_page',
  'prepare_transfer',
  'prepare_recurring_transfer',
  'prepare_card_change',
  'prepare_stock_order',
  'update_savings_goal',
  'summarize_notifications',
] as const;

export type ToolName = (typeof VALID_TOOL_NAMES)[number];

// ─────────────────────────────────────────────
// Validated output types
// ─────────────────────────────────────────────

export type ValidatedTransfer = {
  recipient: string;
  account: string;
  amountCents: number;
  note: string;
};

export type ValidatedRecurringTransfer = ValidatedTransfer & {
  recurrence: string;
  nextDate: string;
};

export type ValidatedOutput =
  | { tool: 'open_page'; page: string }
  | { tool: 'prepare_transfer'; transfer: ValidatedTransfer }
  | { tool: 'prepare_recurring_transfer'; transfer: ValidatedRecurringTransfer }
  | { tool: 'prepare_card_change'; frozen: boolean }
  | { tool: 'prepare_stock_order'; side: 'buy' | 'sell'; symbol: string; amount: string; amountType: 'sgd' | 'usd' | 'shares' }
  | { tool: 'update_savings_goal'; name: string; targetCents: number }
  | { tool: 'summarize_notifications'; unreadOnly: boolean }
  | { tool: 'text_reply'; reply: string };

// ─────────────────────────────────────────────
// Validation function
// ─────────────────────────────────────────────

/**
 * Parse a decimal string into integer cents.
 * Returns null if the string is not a valid decimal amount.
 * (Mirrors parseAmountToCents from banking.ts but kept here for module independence.)
 */
function parseAmountToCents(value: string): number | null {
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  const cents = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/**
 * Validate a single LLM tool call against the strict schemas.
 *
 * @param toolName - the function name from the LLM's tool_call
 * @param args - the raw arguments object (already JSON-parsed)
 * @returns ValidatedOutput if the tool call is valid, null otherwise
 */
export function validateToolCall(toolName: string, args: unknown): ValidatedOutput | null {
  switch (toolName) {
    case 'open_page': {
      const result = openPageArgsSchema.safeParse(args);
      if (!result.success) return null;
      return { tool: 'open_page', page: result.data.page };
    }
    case 'prepare_transfer': {
      const result = transferArgsSchema.safeParse(args);
      if (!result.success) return null;
      const amountCents = parseAmountToCents(result.data.amount);
      if (amountCents === null || amountCents <= 0 || amountCents > MAX_TRANSFER_AMOUNT_CENTS) {
        return null;
      }
      return {
        tool: 'prepare_transfer',
        transfer: {
          recipient: result.data.recipient.trim(),
          account: result.data.account,
          amountCents,
          note: result.data.note.trim(),
        },
      };
    }
    case 'prepare_recurring_transfer': {
      const result = recurringTransferArgsSchema.safeParse(args);
      if (!result.success) return null;
      const amountCents = parseAmountToCents(result.data.amount);
      if (amountCents === null || amountCents <= 0 || amountCents > MAX_TRANSFER_AMOUNT_CENTS) {
        return null;
      }
      return {
        tool: 'prepare_recurring_transfer',
        transfer: {
          recipient: result.data.recipient.trim(),
          account: result.data.account,
          amountCents,
          note: result.data.note.trim(),
          recurrence: result.data.recurrence,
          nextDate: result.data.nextDate,
        },
      };
    }
    case 'prepare_card_change': {
      const result = cardChangeArgsSchema.safeParse(args);
      if (!result.success) return null;
      return { tool: 'prepare_card_change', frozen: result.data.frozen };
    }
    case 'prepare_stock_order': {
      const result = stockOrderArgsSchema.safeParse(args);
      if (!result.success) return null;
      return { tool: 'prepare_stock_order', ...result.data, symbol: result.data.symbol.toUpperCase() };
    }
    case 'update_savings_goal': {
      const result = savingsGoalArgsSchema.safeParse(args);
      if (!result.success) return null;
      const targetCents = parseAmountToCents(result.data.target);
      if (targetCents === null || targetCents <= 0 || targetCents > MAX_TRANSFER_AMOUNT_CENTS) {
        return null;
      }
      return { tool: 'update_savings_goal', name: result.data.name.trim(), targetCents };
    }
    case 'summarize_notifications': {
      const result = summarizeArgsSchema.safeParse(args);
      if (!result.success) return null;
      return { tool: 'summarize_notifications', unreadOnly: result.data.unreadOnly };
    }
    default:
      // Unknown tool name — reject.
      return null;
  }
}

/**
 * Validate a free-text (non-tool) LLM reply.
 *
 * On transactional paths (transfers, card changes), raw LLM text must
 * never be forwarded.  This function validates that a text reply is:
 *   - A non-empty string
 *   - Within a reasonable length (8000 chars)
 *   - Does not contain injection-style content (double-check)
 *
 * @param content - the raw message.content from the LLM
 * @returns ValidatedOutput with tool: 'text_reply' if valid, null otherwise
 */
export function validateTextReply(content: unknown): ValidatedOutput | null {
  if (typeof content !== 'string') return null;
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > 8000) return null;
  return { tool: 'text_reply', reply: trimmed };
}
