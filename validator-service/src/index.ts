/**
 * Public API surface for the Validator service.
 */

export { createApp } from './server.js';
export { independentlyInterpret } from './interpret.js';
export { compareAndVerdict, compareMulti } from './compare.js';
export type { Verdict, FieldCheck, FieldComparison, ComparisonResult, MultiComparisonResult } from './compare.js';
export type {
  IntentType,
  TransferFields,
  CardChangeFields,
  SavingsGoalFields,
  OpenPageFields,
  ValidatorInterpretation,
  PlannerDraft,
} from './schemas.js';
