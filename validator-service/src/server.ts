/**
 * Express HTTP server for the Validation Agent.
 *
 * Single endpoint: POST /validate
 *
 * Request body (JSON):
 *   Single action:
 *     { "transcript": "...", "plannerDraft": { "type": "prepare_transfer", ... } }
 *   Multi-action:
 *     { "transcript": "...", "plannerDraft": [ { ... }, { ... } ] }
 *
 * The `plannerDraft` can be a single object or an array of objects.  When
 * it's an array, each action gets its own independent interpretation and
 * verdict via `compareMulti`.
 *
 * Response body (single action):
 *   { "verdict": "pass" | "freeze_ambiguity" | "freeze_discrepancy",
 *     "freezeReason": string | null,
 *     "clarifyingQuestion": string | null,
 *     "fieldComparisons": FieldComparison[],
 *     "field_checks": FieldCheck[],
 *     "validatorInterpretation": ValidatorInterpretation }
 *
 * Response body (multi action):
 *   { "results": ComparisonResult[], "verdict": Verdict }
 *
 * Error responses:
 *   400 — malformed request body (missing/empty transcript, missing/invalid
 *         plannerDraft, etc.) with a JSON `details` array explaining what
 *         was wrong.
 *   200 (freeze) — if the Validator LLM itself is unavailable (API key
 *         missing, timeout, network error), the endpoint returns HTTP 200
 *         with verdict "freeze_discrepancy" and freezeReason
 *         "validator_unavailable".  A transaction is NEVER silently passed
 *         when validation could not actually run.
 */

import 'dotenv/config';
import express from 'express';
import { z } from 'zod';
import { independentlyInterpret } from './interpret.js';
import { compareAndVerdict, compareMulti } from './compare.js';
import type { PlannerDraft } from './schemas.js';
import type { ComparisonResult, MultiComparisonResult, Verdict } from './compare.js';

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/**
 * How long to wait for the NanoGPT GLM-5.3 API before giving up.
 *
 * Default: 15 seconds.  Override with the VALIDATOR_TIMEOUT_MS env var.
 * When the timeout fires, the verdict is always freeze_discrepancy with
 * reason "validator_unavailable" — we never silently pass a transaction.
 */
const VALIDATOR_TIMEOUT_MS = process.env.VALIDATOR_TIMEOUT_MS
  ? Number(process.env.VALIDATOR_TIMEOUT_MS)
  : 15_000;

/* ------------------------------------------------------------------ */
/* Zod request-body validation                                         */
/* ------------------------------------------------------------------ */

/**
 * Each item in plannerDraft must have a recognised `type` or `intentType`.
 * We validate the intent value here so a 400 is returned for unknown action
 * types rather than silently normalising to no_action.
 */
const VALID_INTENT_TYPES = new Set([
  'prepare_transfer',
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
  // ── TEMP: Live-test API key gate ──
  // Allows the caller to pass a NanoGPT API key per-request so the
  // Validator can call GLM-5.3 without a server-side .env key.
  // This is temporary for live testing — remove when the key is
  // server-side only again.
  validatorApiKey: z.string().min(1).optional(),
});

/* ------------------------------------------------------------------ */
/* Normalise the incoming plannerDraft to the internal shape           */
/* ------------------------------------------------------------------ */

/**
 * Convert a webapp-style `AgentAction` (keyed on `type`) or an
 * already-normalised draft (keyed on `intentType`) into the internal
 * `PlannerDraft` shape used by the comparison logic.
 */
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
        savingsGoal: {
          name: String(g.name ?? ''),
          targetCents: Number(g.targetCents ?? 0),
        },
      };
    }
    case 'open_page': {
      return {
        intentType: 'open_page',
        openPage: { page: String(raw.page ?? '') },
      };
    }
    case 'no_action':
    default:
      return { intentType: 'no_action' };
  }
}

/* ------------------------------------------------------------------ */
/* Validator-unavailable fallback                                      */
/* ------------------------------------------------------------------ */

/**
 * Build a "validator_unavailable" ComparisonResult for a single action.
 *
 * This is returned when the Validator LLM could not run (API key missing,
 * timeout, network error).  The verdict is always freeze_discrepancy —
 * a transaction is NEVER silently passed when validation could not run.
 */
function validatorUnavailableResult(
  draft: PlannerDraft,
  errorMessage: string,
): ComparisonResult {
  return {
    verdict: 'freeze_discrepancy',
    freezeReason: `validator_unavailable: The independent Validator could not run (${errorMessage}). Transaction frozen — validation must succeed before any action proceeds.`,
    clarifyingQuestion: 'I was unable to independently verify your request right now. For your security, please confirm: what would you like me to do?',
    fieldComparisons: [{
      field: 'intentType',
      plannerValue: draft.intentType,
      validatorValue: null,
      match: false,
      note: 'Validator LLM unavailable — no independent interpretation was produced.',
    }],
    field_checks: [{
      field: 'intentType',
      plannerValue: draft.intentType,
      validatorValue: null,
      match: false,
    }],
    validatorInterpretation: { intentType: 'no_action' },
  };
}

/**
 * Build a "validator_unavailable" MultiComparisonResult for multi-action.
 * Every action gets its own freeze result; the overall verdict is
 * freeze_discrepancy.
 */
function validatorUnavailableMulti(
  drafts: PlannerDraft[],
  errorMessage: string,
): MultiComparisonResult {
  return {
    results: drafts.map(d => validatorUnavailableResult(d, errorMessage)),
    verdict: 'freeze_discrepancy',
  };
}

/**
 * Create an AbortSignal that fires after `ms` milliseconds.
 * Falls back to undefined if AbortController is not available (very old runtimes).
 */
function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortController === 'undefined') return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  // Don't keep the Node.js process alive just for the timer.
  if (typeof timer === 'object' && 'unref' in timer) {
    (timer as { unref: () => void }).unref();
  }
  return controller.signal;
}

/**
 * Determine whether an error is a timeout/abort error.
 */
function isTimeoutError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === 'AbortError' ||
      err.message.toLowerCase().includes('abort') ||
      err.message.toLowerCase().includes('timeout');
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Express app                                                         */
/* ------------------------------------------------------------------ */

export function createApp(options: { fetchFn?: typeof fetch } = {}) {
  const app = express();
  const fetchFn = options.fetchFn;

  // JSON body parser — reject malformed JSON with a 400.
  app.use(express.json({
    limit: '256kb',
    // Express 5 calls this on parse errors.
    verify: (_req, _res, buf, encoding) => {
      // If the body is not valid UTF-8 JSON, express.json will throw.
      // This verify hook just ensures the buffer is a string we can parse.
      if (encoding !== 'utf8' && buf.length > 0) {
        // Non-UTF8 body — let express.json handle the rejection.
      }
    },
  }));

  // Catch malformed JSON body errors from express.json.
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err && (err as { body?: unknown[] }).body) {
      return res.status(400).json({
        error: 'Invalid JSON body.',
        details: [{ path: 'body', message: err.message }],
      });
    }
    next(err);
  });

  app.post('/validate', async (req, res) => {
    // --- Reject empty body early ---
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({
        error: 'Invalid request body.',
        details: [{ path: 'body', message: 'Request body must be a JSON object with "transcript" and "plannerDraft" fields.' }],
      });
    }

    // --- Zod validation of the request body ---
    const parsed = validateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request body.',
        details: parsed.error.issues.map(i => ({
          path: i.path.join('.') || 'body',
          message: i.message,
        })),
      });
    }

    const { transcript, plannerDraft: rawDraft, validatorApiKey } = parsed.data;
    const isMulti = Array.isArray(rawDraft);
    const drafts = isMulti
      ? (rawDraft as Record<string, unknown>[]).map(normalisePlannerDraft)
      : [normalisePlannerDraft(rawDraft as Record<string, unknown>)];

    // ── DEBUG: Log incoming request ──
    console.log('\n══════════════════════════════════════════════════════════════════');
    console.log('[1] INCOMING REQUEST');
    console.log('    Transcript:', JSON.stringify(transcript));
    console.log('    Multi-action:', isMulti);
    console.log('    Normalised drafts:', JSON.stringify(drafts, null, 2));
    console.log('    API key source:', validatorApiKey ? 'per-request (validatorApiKey)' : process.env.NANOGPT_API_KEY ? 'env (NANOGPT_API_KEY)' : 'NONE');
    console.log('──────────────────────────────────────────────────────────────────');

    // --- Phase 1: independent interpretation (transcript only) ---
    // Wrap in a timeout.  If the API call fails or times out, we return a
    // freeze_discrepancy with reason "validator_unavailable" — never pass.
    const signal = createTimeoutSignal(VALIDATOR_TIMEOUT_MS);

    // ── TEMP: Live-test API key gate ──
    // Use the per-request key if provided, otherwise fall back to the
    // server-side NANOGPT_API_KEY env var.  Remove validatorApiKey when
    // the key is server-side only again.
    const interpretApiKey = validatorApiKey ?? process.env.NANOGPT_API_KEY;

    let interpretations;
    try {
      interpretations = await independentlyInterpret(transcript, {
        signal,
        ...(fetchFn ? { fetch: fetchFn } : {}),
        ...(interpretApiKey ? { apiKey: interpretApiKey } : {}),
      });

      // ── DEBUG: Log validator interpretation ──
      console.log('[2] VALIDATOR INTERPRETATION (NanoGPT GLM-5.3 Thinking independent reading)');
      console.log('    Interpretations:', JSON.stringify(interpretations, null, 2));
      console.log('──────────────────────────────────────────────────────────────────');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const reason = isTimeoutError(err)
        ? `Validator LLM timed out after ${VALIDATOR_TIMEOUT_MS}ms`
        : `Validator LLM error: ${errMsg}`;

      // ── DEBUG: Log validator failure ──
      console.log('[2] VALIDATOR UNAVAILABLE — freezing');
      console.log('    Error:', reason);
      console.log('──────────────────────────────────────────────────────────────────');

      if (isMulti) {
        const result = validatorUnavailableMulti(drafts, reason);
        console.log('[3] FIELD-BY-FIELD COMPARISON: skipped (validator unavailable)');
        console.log('[4] FINAL VERDICT: freeze_discrepancy (validator_unavailable, multi-action)');
        console.log('    Full result:', JSON.stringify(result, null, 2));
        console.log('══════════════════════════════════════════════════════════════════\n');
        return res.status(200).json(result);
      } else {
        const result = validatorUnavailableResult(drafts[0], reason);
        console.log('[3] FIELD-BY-FIELD COMPARISON: skipped (validator unavailable)');
        console.log('[4] FINAL VERDICT: freeze_discrepancy (validator_unavailable, single action)');
        console.log('    Full result:', JSON.stringify(result, null, 2));
        console.log('══════════════════════════════════════════════════════════════════\n');
        return res.status(200).json(result);
      }
    }

    // --- Phase 2: compare and verdict ---
    // Single-action: plannerDraft is an object -> pick first interpretation.
    // Multi-action: plannerDraft is an array -> compare positionally.
    if (isMulti) {
      const result = compareMulti(transcript, drafts, interpretations);

      // ── DEBUG: Log multi-action comparison + verdict ──
      console.log('[3] FIELD-BY-FIELD COMPARISON (multi-action)');
      result.results.forEach((r, i) => {
        console.log(`    Action ${i + 1}: verdict=${r.verdict}`);
        r.fieldComparisons.forEach(fc => {
          console.log(`      ${fc.match ? '✓' : '✗'} ${fc.field}: planner=${JSON.stringify(fc.plannerValue)} validator=${JSON.stringify(fc.validatorValue)}${fc.note ? ` — ${fc.note}` : ''}`);
        });
      });
      console.log('[4] FINAL VERDICT:', result.verdict, '(multi-action, worst individual verdict)');
      console.log('    Full result:', JSON.stringify(result, null, 2));
      console.log('══════════════════════════════════════════════════════════════════\n');

      return res.status(200).json(result);
    } else {
      const interp = interpretations[0] ?? { intentType: 'no_action' as const };
      const result = compareAndVerdict(transcript, drafts[0], interp);

      // ── DEBUG: Log single-action comparison + verdict ──
      console.log('[3] FIELD-BY-FIELD COMPARISON (single action)');
      result.fieldComparisons.forEach(fc => {
        console.log(`    ${fc.match ? '✓' : '✗'} ${fc.field}: planner=${JSON.stringify(fc.plannerValue)} validator=${JSON.stringify(fc.validatorValue)}${fc.note ? ` — ${fc.note}` : ''}`);
      });
      console.log('[4] FINAL VERDICT:', result.verdict);
      if (result.freezeReason) console.log('    Freeze reason:', result.freezeReason);
      if (result.clarifyingQuestion) console.log('    Clarifying question:', result.clarifyingQuestion);
      console.log('    Full result:', JSON.stringify(result, null, 2));
      console.log('══════════════════════════════════════════════════════════════════\n');

      return res.status(200).json(result);
    }
  });

  // Health check endpoint.
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  return app;
}

/* ------------------------------------------------------------------ */
/* Server bootstrap (only when run directly, not in tests)             */
/* ------------------------------------------------------------------ */

const PORT = process.env.PORT ? Number(process.env.PORT) : 3100;

if (process.env.NODE_ENV !== 'test') {
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`Validator service listening on http://localhost:${PORT}`);
    console.log(`POST /validate  — validate a transaction draft (single or multi-action)`);
    console.log(`GET  /health    — health check`);
    console.log(`Timeout: ${VALIDATOR_TIMEOUT_MS}ms (set VALIDATOR_TIMEOUT_MS to override)`);
  });
}

// Export types for consumers
export type { ComparisonResult, MultiComparisonResult, Verdict };
