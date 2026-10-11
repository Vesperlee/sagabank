/**
 * Shared type for the validation result returned by the server alongside
 * a critical action (transfer or card change).
 *
 * The validator runs server-side inside /api/chat using the same
 * NANOGPT_API_KEY as the Planner — no separate key is needed on the client.
 */

export type ValidatorVerdict = 'pass' | 'freeze_ambiguity' | 'freeze_discrepancy' | 'deny';

/**
 * What actually happened.  `validator_unavailable` means the validator
 * could NOT run (fail closed); it is never a judgement about the draft.
 */
export type ValidatorOutcome = 'verified' | 'mismatch' | 'ambiguity' | 'injection' | 'abnormal' | 'denied' | 'validator_unavailable';

export type ValidatorResult = {
  verdict: ValidatorVerdict;
  outcome: ValidatorOutcome;
  /** Set only when outcome is validator_unavailable. */
  errorKind?: string;
  freezeReason?: string;
  clarifyingQuestion?: string;
  field_checks?: { field: string; match: boolean; plannerValue: unknown; validatorValue: unknown }[];
};
