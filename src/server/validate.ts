/**
 * POST /api/validate — Embedded Validation Agent API route.
 *
 * Replaces the standalone validator-service Express server.  Runs the same
 * two-phase validation (independent LLM interpretation + field-by-field
 * comparison) inside the Expo server runtime, using the same
 * NANOGPT_API_KEY that /api/chat already uses.
 *
 * ── LEAST PRIVILEGE BOUNDARY ──
 * This handler ONLY returns verdict JSON (pass/freeze).  It CANNOT import
 * or call approval.ts, BankContext, or any execution/mutation function.
 * The only HTTP calls it makes (via independentlyInterpret) are to the LLM
 * inference endpoint.  Execution of critical banking actions is reachable
 * ONLY through the confirmation + biometric signature path — never from
 * the validator.
 *
 * Request body (JSON):
 *   { "transcript": string, "plannerDraft": PlannerDraft | PlannerDraft[], "validatorApiKey"?: string }
 *
 * The optional `validatorApiKey` is retained for backward compatibility
 * with the temporary ApiKeyGate client-side key entry.  When not provided,
 * the server falls back to process.env.NANOGPT_API_KEY.
 */

import { z } from 'zod';
import { independentlyInterpret } from './validatorInterpret';
import { compareAndVerdict, compareMulti } from './validatorCompare';
import type { PlannerDraft } from './validatorSchemas';

const VALIDATOR_TIMEOUT_MS = 15_000;

const VALID_INTENT_TYPES = new Set([
  'prepare_transfer',
  'prepare_recurring_transfer',
  'prepare_card_change',
  'update_savings_goal',
  'open_page',
  'no_action',
]);

const draftItemSchema = z.record(z.unknown()).refine(
  (obj) => Object.keys(obj).length > 0,
  { message: 'plannerDraft item must be a non-empty object' },
).refine(
  (obj) => {
    const intent = obj.intentType ?? obj.type;
    return typeof intent === 'string' && VALID_INTENT_TYPES.has(intent);
  },
  { message: `plannerDraft item must have a "type" or "intentType" field set to one of: ${[...VALID_INTENT_TYPES].join(', ')}` },
);

const plannerDraftSchema = z.union([
  draftItemSchema,
  z.array(draftItemSchema).min(1, 'plannerDraft array must be non-empty'),
]);

const validateRequestSchema = z.object({
  transcript: z.string().min(1, 'transcript must be a non-empty string'),
  plannerDraft: plannerDraftSchema,
  validatorApiKey: z.string().min(1).optional(),
});

/** Convert a webapp-style AgentAction (keyed on `type`) into the internal PlannerDraft shape. */
function normalisePlannerDraft(raw: Record<string, unknown>): PlannerDraft {
  const intentType = (raw.intentType ?? raw.type) as PlannerDraft['intentType'];

  switch (intentType) {
    case 'prepare_transfer': {
      const t = (raw.transfer ?? {}) as Record<string, unknown>;
      return {
        intentType: 'prepare_transfer',
        transfer: {
          recipient: String(t.recipient ?? ''),
          account: String(t.account ?? ''),
          amountCents: Number(t.amountCents ?? 0),
          note: String(t.note ?? ''),
        },
      };
    }
    case 'prepare_recurring_transfer': {
      const t = (raw.transfer ?? {}) as Record<string, unknown>;
      return {
        intentType: 'prepare_recurring_transfer',
        recurringTransfer: {
          recipient: String(t.recipient ?? ''),
          account: String(t.account ?? ''),
          amountCents: Number(t.amountCents ?? 0),
          note: String(t.note ?? ''),
          recurrence: String(t.recurrence ?? 'monthly'),
          nextDate: String(t.nextDate ?? ''),
        },
      };
    }
    case 'prepare_card_change': {
      return {
        intentType: 'prepare_card_change',
        cardChange: { frozen: Boolean(raw.frozen) },
      };
    }
    case 'update_savings_goal': {
      const g = (raw.goal ?? raw.savingsGoal ?? {}) as Record<string, unknown>;
      return {
        intentType: 'update_savings_goal',
        savingsGoal: { name: String(g.name ?? ''), targetCents: Number(g.targetCents ?? 0) },
      };
    }
    case 'open_page': {
      return {
        intentType: 'open_page',
        openPage: { page: String(raw.page ?? 'overview') },
      };
    }
    default:
      return { intentType: 'no_action' };
  }
}

/** Build a validator_unavailable result for a single action. */
function validatorUnavailableResult(
  draft: PlannerDraft,
  errorMessage: string,
) {
  return {
    verdict: 'freeze_discrepancy' as const,
    freezeReason: `validator_unavailable: The independent Validator could not run (${errorMessage}). Transaction frozen — validation must succeed before any action proceeds.`,
    clarifyingQuestion: 'I was unable to independently verify your request right now. For your security, please confirm: what would you like me to do?',
    fieldComparisons: [{
      field: 'intentType',
      plannerValue: draft.intentType,
      validatorValue: null,
      match: false,
      note: 'Validator LLM unavailable — no independent interpretation was produced.',
    }],
    field_checks: [{ field: 'intentType', plannerValue: draft.intentType, validatorValue: null, match: false }],
    validatorInterpretation: { intentType: 'no_action' as const },
  };
}

/** Build a validator_unavailable result for multi-action. */
function validatorUnavailableMulti(
  drafts: PlannerDraft[],
  errorMessage: string,
) {
  return {
    results: drafts.map(d => validatorUnavailableResult(d, errorMessage)),
    verdict: 'freeze_discrepancy' as const,
  };
}

/** Check if an error is a timeout error (AbortError). */
function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.message.includes('timed out'));
}

/**
 * Create the POST handler for /api/validate.
 *
 * Follows the same pattern as createChatHandler — returns an async function
 * that takes a Request and returns a Response.
 */
export function createValidateHandler() {
  return async function POST(request: Request): Promise<Response> {
    // ── Parse and validate request body ──
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }

    const parsed = validateRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid request body.', details: parsed.error.issues.map(i => i.message) },
        { status: 400 },
      );
    }

    const { transcript, plannerDraft: rawDraft, validatorApiKey } = parsed.data;
    const isMulti = Array.isArray(rawDraft);
    const drafts = isMulti
      ? (rawDraft as Record<string, unknown>[]).map(normalisePlannerDraft)
      : [normalisePlannerDraft(rawDraft as Record<string, unknown>)];

    // Use per-request key if provided, otherwise fall back to server env var.
    const apiKey = validatorApiKey ?? process.env.NANOGPT_API_KEY;

    // ── Phase 1: independent interpretation ──
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), VALIDATOR_TIMEOUT_MS);

    let interpretations;
    try {
      interpretations = await independentlyInterpret(transcript, {
        signal: controller.signal,
        ...(apiKey ? { apiKey } : {}),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const reason = isTimeoutError(err)
        ? `Validator LLM timed out after ${VALIDATOR_TIMEOUT_MS}ms`
        : `Validator LLM error: ${errMsg}`;

      if (isMulti) {
        return Response.json(validatorUnavailableMulti(drafts, reason));
      } else {
        return Response.json(validatorUnavailableResult(drafts[0], reason));
      }
    } finally {
      clearTimeout(timeout);
    }

    // ── Phase 2: compare and verdict ──
    if (isMulti) {
      const result = compareMulti(transcript, drafts, interpretations);
      return Response.json(result);
    } else {
      const interp = interpretations[0] ?? { intentType: 'no_action' as const };
      const result = compareAndVerdict(transcript, drafts[0], interp);
      return Response.json(result);
    }
  };
}
