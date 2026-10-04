/**
 * Shared schema definitions for the embedded Validator.
 *
 * Mirrors the webapp's `AgentAction` union so the Validator can compare
 * field-by-field against the Planner's normalised draft.
 */

export const INTENT_TYPES = [
  'prepare_transfer',
  'prepare_card_change',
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

export interface ValidatorInterpretation {
  intentType: IntentType;
  transfer?: TransferFields;
  cardChange?: CardChangeFields;
  savingsGoal?: SavingsGoalFields;
  openPage?: OpenPageFields;
  injectionDetected?: boolean;
}

export type PlannerDraft = ValidatorInterpretation;

/* ------------------------------------------------------------------ */
/* Zod schemas for request-body validation and LLM structured output   */
/* ------------------------------------------------------------------ */

import { z } from 'zod';

export const intentTypeSchema = z.enum(INTENT_TYPES);

export const transferFieldsSchema = z.object({
  recipient: z.string().max(60),
  account: z.string().regex(/^(\d{6,18})?$/),
  amountCents: z.number().int(),
  note: z.string().max(120),
});

export const cardChangeFieldsSchema = z.object({
  frozen: z.boolean(),
});

export const savingsGoalFieldsSchema = z.object({
  name: z.string().max(60),
  targetCents: z.number().int(),
});

export const openPageFieldsSchema = z.object({
  page: z.enum([
    'overview', 'activity', 'cards', 'transfer',
    'notifications', 'account', 'help', 'preferences', 'savings',
  ]),
});

export const interpretationSchema = z.object({
  intentType: intentTypeSchema,
  transfer: transferFieldsSchema.optional(),
  cardChange: cardChangeFieldsSchema.optional(),
  savingsGoal: savingsGoalFieldsSchema.optional(),
  openPage: openPageFieldsSchema.optional(),
  injectionDetected: z.boolean().optional(),
});

export const multiInterpretationSchema = z.object({
  actions: z.array(interpretationSchema),
});

export const interpretationJsonSchema = zodToJsonSchema(multiInterpretationSchema, 'validator_multi_interpretation');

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
    const checks = (def.checks as Array<{ kind: string; value?: string | number; regex?: RegExp }> | undefined) ?? [];
    const schema: Record<string, unknown> = { type: 'string' };
    for (const check of checks) {
      if (check.kind === 'min' && typeof check.value === 'number') schema.minLength = check.value;
      if (check.kind === 'max' && typeof check.value === 'number') schema.maxLength = check.value;
      if (check.kind === 'regex' && check.regex) schema.pattern = check.regex.source;
    }
    return schema;
  }

  if (node instanceof z.ZodNumber) {
    const checks = (def.checks as Array<{ kind: string; value?: number }> | undefined) ?? [];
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
