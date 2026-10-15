/**
 * Shared schema definitions for the embedded Validator.
 *
 * Mirrors the webapp's `AgentAction` union so the Validator can compare
 * field-by-field against the Planner's normalised draft.
 */

import { z } from 'zod';

export const INTENT_TYPES = [
  'prepare_transfer',
  'prepare_recurring_transfer',
  'prepare_card_change',
  'prepare_stock_order',
  'update_savings_goal',
  'open_page',
  'no_action',
] as const;

export type IntentType = (typeof INTENT_TYPES)[number];

export interface TransferFields {
  recipient: string;
  account: string;
  amountCents: number;
  note: string;
}

export interface RecurringTransferFields extends TransferFields {
  recurrence: string;
  nextDate: string;
}

export interface SavingsGoalFields {
  name: string;
  targetCents: number;
}

export interface CardChangeFields {
  frozen: boolean;
}

export interface OpenPageFields {
  page: string;
}

/** A stock order as the user expressed it: money (SGD/USD) or a number of shares. */
export interface StockOrderFields {
  side: 'buy' | 'sell';
  symbol: string;
  amount: string;
  amountType: 'sgd' | 'usd' | 'shares';
}

export interface ValidatorInterpretation {
  intentType: IntentType;
  transfer?: TransferFields;
  recurringTransfer?: RecurringTransferFields;
  cardChange?: CardChangeFields;
  stockOrder?: StockOrderFields;
  savingsGoal?: SavingsGoalFields;
  openPage?: OpenPageFields;
  injectionDetected?: boolean;
}

export type PlannerDraft = ValidatorInterpretation;

/* ------------------------------------------------------------------ */
/* Zod schemas for request-body validation and LLM structured output   */
/* ------------------------------------------------------------------ */

export const intentTypeSchema = z.enum(INTENT_TYPES);

export const transferFieldsSchema = z.object({
  recipient: z.string().max(60),
  account: z.string().regex(/^(\d{6,18})?$/),
  amountCents: z.number().int(),
  note: z.string().max(120),
}).strict();

export const recurringTransferFieldsSchema = z.object({
  recipient: z.string().max(60),
  account: z.string().regex(/^(\d{6,18})?$/),
  amountCents: z.number().int(),
  note: z.string().max(120),
  recurrence: z.enum(['weekly', 'biweekly', 'monthly']),
  nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict();

export const cardChangeFieldsSchema = z.object({
  frozen: z.boolean(),
}).strict();

export const stockOrderFieldsSchema = z.object({
  side: z.enum(['buy', 'sell']),
  symbol: z.string().regex(/^[A-Za-z]{1,5}$/),
  amount: z.string().regex(/^(?:\d+(?:\.\d{1,4})?|\.\d{1,4})$/),
  amountType: z.enum(['sgd', 'usd', 'shares']),
}).strict();

export const savingsGoalFieldsSchema = z.object({
  name: z.string().max(60),
  targetCents: z.number().int(),
}).strict();

export const openPageFieldsSchema = z.object({
  page: z.enum([
    'overview', 'activity', 'cards', 'transfer',
    'notifications', 'account', 'help', 'preferences', 'savings', 'recurring', 'invest',
  ]),
}).strict();

// Unknown keys are REJECTED (.strict()), not silently stripped: a reply that
// puts transfer fields directly on the action (instead of inside
// "transfer") must fail validation, not pass as a fieldless transfer.
const interpretationShape = z.object({
  intentType: intentTypeSchema,
  transfer: transferFieldsSchema.optional(),
  recurringTransfer: recurringTransferFieldsSchema.optional(),
  cardChange: cardChangeFieldsSchema.optional(),
  stockOrder: stockOrderFieldsSchema.optional(),
  savingsGoal: savingsGoalFieldsSchema.optional(),
  openPage: openPageFieldsSchema.optional(),
  injectionDetected: z.boolean().optional(),
}).strict();

/** The sub-object each intent must carry. */
const REQUIRED_DETAIL = {
  prepare_transfer: 'transfer',
  prepare_recurring_transfer: 'recurringTransfer',
  prepare_card_change: 'cardChange',
  prepare_stock_order: 'stockOrder',
  update_savings_goal: 'savingsGoal',
  open_page: 'openPage',
} as const;

export const interpretationSchema = interpretationShape.superRefine((value, ctx) => {
  if (value.intentType === 'no_action') return;
  const key = REQUIRED_DETAIL[value.intentType];
  if (!value[key]) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `"${value.intentType}" must include a "${key}" object` });
  }
});

export const multiInterpretationSchema = z.object({
  actions: z.array(interpretationSchema).min(1),
}).strict();

/**
 * JSON-Schema form of the interpretation, kept for documentation and the
 * diagnostic script.  NOT sent to NanoGPT: with GLM-5.3, `json_schema`
 * mode returns a zero-filled template instead of the model's reading
 * (see validatorInterpret.ts).
 */
export const interpretationJsonSchema = zodToJsonSchema(
  z.object({ actions: z.array(interpretationShape) }),
  'validator_multi_interpretation',
);

/* ------------------------------------------------------------------ */
/* Helper: minimal Zod-to-JSON-Schema converter                        */
/* ------------------------------------------------------------------ */

export function zodToJsonSchema(schema: z.ZodTypeAny, name: string) {
  return {
    name,
    schema: convertNode(schema, new Set()),
    strict: true,
  };
}

function convertNode(node: z.ZodTypeAny, seen: Set<string>): object {
  const def = (node as unknown as { _def: Record<string, unknown> })._def;

  if (node instanceof z.ZodObject) {
    const shape = (node as z.ZodObject<z.ZodRawShape>).shape;
    const properties: Record<string, object> = {};
    const required: string[] = [];
    for (const [key, child] of Object.entries(shape)) {
      const isOptional = child instanceof z.ZodOptional;
      properties[key] = convertNode(isOptional ? (child as z.ZodOptional<z.ZodTypeAny>).unwrap() : (child as z.ZodTypeAny), seen);
      if (!isOptional) required.push(key);
    }
    return {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  if (node instanceof z.ZodString) {
    const checks = (def.checks as { kind: string; value?: string | number; regex?: RegExp }[] | undefined) ?? [];
    const schema: Record<string, unknown> = { type: 'string' };
    for (const check of checks) {
      if (check.kind === 'min' && typeof check.value === 'number') schema.minLength = check.value;
      if (check.kind === 'max' && typeof check.value === 'number') schema.maxLength = check.value;
      if (check.kind === 'regex' && check.regex) schema.pattern = check.regex.source;
    }
    return schema;
  }

  if (node instanceof z.ZodNumber) {
    const checks = (def.checks as { kind: string; value?: number }[] | undefined) ?? [];
    const schema: Record<string, unknown> = { type: 'integer' };
    for (const check of checks) {
      if (check.kind === 'min' && typeof check.value === 'number') schema.minimum = check.value;
    }
    return schema;
  }

  if (node instanceof z.ZodBoolean) return { type: 'boolean' };

  if (node instanceof z.ZodArray) {
    const element = (node as z.ZodArray<z.ZodTypeAny>).element;
    return {
      type: 'array',
      items: convertNode(element, seen),
    };
  }

  if (node instanceof z.ZodEnum) {
    return { type: 'string', enum: (def.values as readonly string[]) };
  }

  if (node instanceof z.ZodOptional) return convertNode((node as z.ZodOptional<z.ZodTypeAny>).unwrap(), seen);

  return { type: 'string' };
}
