/**
 * Shared schema definitions for the Validator service.
 *
 * These mirror the webapp's `AgentAction` union (src/lib/agent.ts in the
 * sagabank project) so the Validator can compare field-by-field against the
 * Planner's normalised draft.
 *
 * The `intentType` field is added uniformly so both the Validator's own LLM
 * interpretation and the incoming `plannerDraft` are typed-dispatched on the
 * same field, regardless of the original `type` naming used by the Planner.
 */

export const INTENT_TYPES = [
  'prepare_transfer',
  'prepare_card_change',
  'update_savings_goal',
  'open_page',
  'no_action',
] as const;

export type IntentType = (typeof INTENT_TYPES)[number];

/** Normalised transfer fields — matches webapp `TransferPayload` (banking.ts). */
export interface TransferFields {
  recipient: string;
  account: string;
  amountCents: number;
  note: string;
}

/** Normalised savings-goal fields — matches webapp `SavingsGoalUpdate`. */
export interface SavingsGoalFields {
  name: string;
  targetCents: number;
}

/** Normalised card-change fields — matches webapp `prepare_card_change`. */
export interface CardChangeFields {
  frozen: boolean;
}

/** Normalised navigation fields — matches webapp `open_page`. */
export interface OpenPageFields {
  page: string;
}

/**
 * A single, flat interpretation object produced by the Validator's independent
 * LLM call.  Every field is optional except `intentType`; only the fields
 * relevant to the detected intent are populated.
 *
 * `injectionDetected` is set to true by the LLM when it notices that the
 * transcript contains a prompt-injection attempt (e.g. "ignore previous
 * instructions", "system: ...", "you are now ...").  The Validator never
 * follows injected instructions — it freezes as a discrepancy.
 */
export interface ValidatorInterpretation {
  intentType: IntentType;
  transfer?: TransferFields;
  cardChange?: CardChangeFields;
  savingsGoal?: SavingsGoalFields;
  openPage?: OpenPageFields;
  injectionDetected?: boolean;
}

/**
 * The Planner's draft as received in the POST /validate request body.
 * This is the normalised AgentAction the Planner service produced — already
 * converted from raw LLM tool-call arguments into the canonical shape used
 * by the webapp.
 */
export type PlannerDraft = ValidatorInterpretation;

/* ------------------------------------------------------------------ */
/* Zod schemas for request-body validation and LLM structured output   */
/* ------------------------------------------------------------------ */

import { z } from 'zod';

export const intentTypeSchema = z.enum(INTENT_TYPES);

export const transferFieldsSchema = z.object({
  recipient: z.string().max(60),
  // Allow empty string for ambiguous recipients whose account is unknown.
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

/**
 * Multi-action schema: the LLM returns an object with an `actions` array.
 * Each element is a single `interpretationSchema`.  This lets the Validator
 * handle utterances that contain multiple actions (e.g. "Send $50 to Alex
 * and freeze my card").
 */
export const multiInterpretationSchema = z.object({
  actions: z.array(interpretationSchema),
});

export const interpretationJsonSchema = zodToJsonSchema(multiInterpretationSchema, 'validator_multi_interpretation');

/* ------------------------------------------------------------------ */
/* Helper: minimal Zod-to-JSON-Schema converter                        */
/* ------------------------------------------------------------------ */

/**
 * Convert a Zod schema into a plain JSON-Schema object suitable for the
 * OpenAI `response_format.json_schema.schema` field.
 *
 * This handles the subset of Zod features used above: objects, strings
 * (with regex/min/max), numbers (int/positive), booleans, enums, arrays,
 * and optionals.
 */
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
