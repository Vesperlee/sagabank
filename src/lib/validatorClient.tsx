/**
 * Shared type for the validation result returned by the server alongside
 * a critical action (transfer or card change).
 *
 * The validator runs server-side inside /api/chat using the same
 * NANOGPT_API_KEY as the Planner — no separate key is needed on the client.
 */

export type ValidatorVerdict = 'pass' | 'freeze_ambiguity' | 'freeze_discrepancy';

export type ValidatorResult = {
  verdict: ValidatorVerdict;
  freezeReason?: string;
  clarifyingQuestion?: string;
  field_checks?: { field: string; match: boolean; plannerValue: unknown; validatorValue: unknown }[];
};
