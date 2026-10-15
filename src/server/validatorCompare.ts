/**
 * compareAndVerdict — Phase 2 of validation.
 *
 * Compares the Planner's draft against the Validator's independent
 * interpretation, field by field, and produces a verdict.
 */

import type {
  PlannerDraft,
  ValidatorInterpretation,
} from './validatorSchemas';

export type Verdict = 'pass' | 'freeze_ambiguity' | 'freeze_discrepancy';

export interface FieldCheck {
  field: string;
  match: boolean;
  plannerValue: unknown;
  validatorValue: unknown;
}

export interface FieldComparison {
  field: string;
  plannerValue: unknown;
  validatorValue: unknown;
  match: boolean;
  note?: string;
}

export interface ComparisonResult {
  verdict: Verdict;
  freezeReason?: string;
  clarifyingQuestion?: string;
  fieldComparisons: FieldComparison[];
  field_checks: FieldCheck[];
  validatorInterpretation: ValidatorInterpretation;
}

export interface MultiComparisonResult {
  results: ComparisonResult[];
  verdict: Verdict;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function normaliseString(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function stringMatch(a: string, b: string): boolean {
  return normaliseString(a) === normaliseString(b);
}

/**
 * Compare recipient names with partial-match tolerance.
 *
 * If the account numbers match exactly, treat the name as a match whenever
 * one normalised name is a substring of the other (e.g. "alex" is contained
 * in "alex tan"). If the accounts don't match (or are empty), fall back to
 * exact name match — the account field check will separately report its own
 * mismatch. No LLM judgment — purely deterministic.
 */
function recipientMatch(
  plannerName: string,
  validatorName: string,
  plannerAccount: string,
  validatorAccount: string,
): boolean {
  const pn = normaliseString(plannerName);
  const vn = normaliseString(validatorName);
  const pa = normaliseString(plannerAccount);
  const va = normaliseString(validatorAccount);

  if (pa === va && pa !== '') {
    return pn === vn || pn.includes(vn) || vn.includes(pn);
  }

  return pn === vn;
}

function amountMatch(a: number, b: number): boolean {
  return a === b;
}

function flaggedAmbiguous(interpretation: ValidatorInterpretation): boolean {
  const note = interpretation.transfer?.note ?? '';
  return note.toLowerCase().includes('ambiguity');
}

function flaggedInjection(interpretation: ValidatorInterpretation): boolean {
  return interpretation.injectionDetected === true;
}

function buildFieldChecks(comparisons: FieldComparison[]): FieldCheck[] {
  return comparisons.map(c => ({
    field: c.field,
    match: c.match,
    plannerValue: c.plannerValue,
    validatorValue: c.validatorValue,
  }));
}

/* ------------------------------------------------------------------ */
/* Per-intent field comparisons                                        */
/* ------------------------------------------------------------------ */

function compareTransferFields(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  const pt = planner.transfer;
  const vt = validator.transfer;

  if (!vt) {
    const fields: (keyof NonNullable<PlannerDraft['transfer']>)[] = ['recipient', 'account', 'amountCents', 'note'];
    const comparisons = fields.map(f => ({
      field: f,
      plannerValue: pt?.[f] ?? undefined,
      validatorValue: undefined,
      match: false,
      note: 'Validator detected no transfer intent.',
    }));
    return { comparisons, allMatch: false };
  }
  if (!pt) {
    const fields: (keyof NonNullable<ValidatorInterpretation['transfer']>)[] = ['recipient', 'account', 'amountCents', 'note'];
    const comparisons = fields.map(f => ({
      field: f,
      plannerValue: undefined,
      validatorValue: vt[f] ?? undefined,
      match: false,
      note: 'Planner draft has no transfer fields.',
    }));
    return { comparisons, allMatch: false };
  }

  const comparisons: FieldComparison[] = [
    { field: 'recipient', plannerValue: pt.recipient, validatorValue: vt.recipient, match: recipientMatch(pt.recipient, vt.recipient, pt.account, vt.account) },
    { field: 'account', plannerValue: pt.account, validatorValue: vt.account, match: stringMatch(pt.account, vt.account) },
    { field: 'amountCents', plannerValue: pt.amountCents, validatorValue: vt.amountCents, match: amountMatch(pt.amountCents, vt.amountCents) },
    { field: 'note', plannerValue: pt.note, validatorValue: vt.note, match: stringMatch(pt.note, vt.note) },
  ];
  return { comparisons, allMatch: comparisons.every(c => c.match) };
}

function compareRecurringTransferFields(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  const pt = planner.recurringTransfer;
  const vt = validator.recurringTransfer;

  if (!vt) {
    const fields: (keyof NonNullable<PlannerDraft['recurringTransfer']>)[] = ['recipient', 'account', 'amountCents', 'note', 'recurrence', 'nextDate'];
    const comparisons = fields.map(f => ({
      field: f,
      plannerValue: pt?.[f] ?? undefined,
      validatorValue: undefined,
      match: false,
      note: 'Validator detected no recurring transfer intent.',
    }));
    return { comparisons, allMatch: false };
  }
  if (!pt) {
    const fields: (keyof NonNullable<ValidatorInterpretation['recurringTransfer']>)[] = ['recipient', 'account', 'amountCents', 'note', 'recurrence', 'nextDate'];
    const comparisons = fields.map(f => ({
      field: f,
      plannerValue: undefined,
      validatorValue: vt[f] ?? undefined,
      match: false,
      note: 'Planner draft has no recurring transfer fields.',
    }));
    return { comparisons, allMatch: false };
  }

  const comparisons: FieldComparison[] = [
    { field: 'recipient', plannerValue: pt.recipient, validatorValue: vt.recipient, match: recipientMatch(pt.recipient, vt.recipient, pt.account, vt.account) },
    { field: 'account', plannerValue: pt.account, validatorValue: vt.account, match: stringMatch(pt.account, vt.account) },
    { field: 'amountCents', plannerValue: pt.amountCents, validatorValue: vt.amountCents, match: amountMatch(pt.amountCents, vt.amountCents) },
    { field: 'note', plannerValue: pt.note, validatorValue: vt.note, match: stringMatch(pt.note, vt.note) },
    { field: 'recurrence', plannerValue: pt.recurrence, validatorValue: vt.recurrence, match: stringMatch(pt.recurrence, vt.recurrence) },
    { field: 'nextDate', plannerValue: pt.nextDate, validatorValue: vt.nextDate, match: stringMatch(pt.nextDate, vt.nextDate) },
  ];
  return { comparisons, allMatch: comparisons.every(c => c.match) };
}

function compareCardChangeFields(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  const pc = planner.cardChange;
  const vc = validator.cardChange;

  if (!vc) {
    return {
      comparisons: [{ field: 'frozen', plannerValue: pc?.frozen ?? undefined, validatorValue: undefined, match: false, note: 'Validator detected no card change intent.' }],
      allMatch: false,
    };
  }
  if (!pc) {
    return {
      comparisons: [{ field: 'frozen', plannerValue: undefined, validatorValue: vc.frozen, match: false, note: 'Planner draft has no card change fields.' }],
      allMatch: false,
    };
  }

  const match = pc.frozen === vc.frozen;
  return {
    comparisons: [{ field: 'frozen', plannerValue: pc.frozen, validatorValue: vc.frozen, match }],
    allMatch: match,
  };
}

function compareSavingsGoalFields(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  const pg = planner.savingsGoal;
  const vg = validator.savingsGoal;

  if (!vg) {
    return {
      comparisons: [
        { field: 'name', plannerValue: pg?.name ?? undefined, validatorValue: undefined, match: false, note: 'Validator detected no savings goal intent.' },
        { field: 'targetCents', plannerValue: pg?.targetCents ?? undefined, validatorValue: undefined, match: false },
      ],
      allMatch: false,
    };
  }
  if (!pg) {
    return {
      comparisons: [
        { field: 'name', plannerValue: undefined, validatorValue: vg.name, match: false, note: 'Planner draft has no savings goal fields.' },
        { field: 'targetCents', plannerValue: undefined, validatorValue: vg.targetCents, match: false },
      ],
      allMatch: false,
    };
  }

  const comparisons: FieldComparison[] = [
    { field: 'name', plannerValue: pg.name, validatorValue: vg.name, match: stringMatch(pg.name, vg.name) },
    { field: 'targetCents', plannerValue: pg.targetCents, validatorValue: vg.targetCents, match: amountMatch(pg.targetCents, vg.targetCents) },
  ];
  return { comparisons, allMatch: comparisons.every(c => c.match) };
}

function compareOpenPageFields(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  const pp = planner.openPage;
  const vp = validator.openPage;

  if (!vp) {
    return {
      comparisons: [{ field: 'page', plannerValue: pp?.page ?? undefined, validatorValue: undefined, match: false, note: 'Validator detected no navigation intent.' }],
      allMatch: false,
    };
  }
  if (!pp) {
    return {
      comparisons: [{ field: 'page', plannerValue: undefined, validatorValue: vp.page, match: false, note: 'Planner draft has no page field.' }],
      allMatch: false,
    };
  }

  const match = pp.page === vp.page;
  return { comparisons: [{ field: 'page', plannerValue: pp.page, validatorValue: vp.page, match }], allMatch: match };
}

/* ------------------------------------------------------------------ */
/* Clarifying question generators                                      */
/* ------------------------------------------------------------------ */

function buildAmbiguityQuestion(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
  comparisons: FieldComparison[],
): string {
  const mismatched = comparisons.filter(c => !c.match);
  const parts: string[] = ['I want to make sure I understood correctly.'];

  switch (validator.intentType) {
    case 'prepare_transfer': {
      const vt = validator.transfer;
      if (vt) {
        if (mismatched.some(c => c.field === 'recipient')) {
          parts.push(`You mentioned transferring to someone, but I heard "${vt.recipient}". Could you confirm the recipient's name?`);
        }
        if (mismatched.some(c => c.field === 'amountCents')) {
          parts.push(`The amount wasn't entirely clear — I understood SGD ${(vt.amountCents / 100).toFixed(2)}. Is that correct, or did you mean a different amount?`);
        }
        if (mismatched.some(c => c.field === 'account')) {
          parts.push(`Please also confirm the account number.`);
        }
      } else {
        parts.push(`I couldn't determine who you wanted to send money to. Could you specify the recipient and amount?`);
      }
      break;
    }
    case 'prepare_card_change': {
      const vc = validator.cardChange;
      parts.push(vc?.frozen
        ? `Did you want to freeze or unfreeze your card? I heard "freeze" — is that right?`
        : `Did you want to freeze or unfreeze your card? I heard "unfreeze" — is that right?`);
      break;
    }
    default:
      parts.push(`Could you clarify what you'd like me to do?`);
  }

  return parts.join(' ');
}

function buildDiscrepancyQuestion(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
  comparisons: FieldComparison[],
): string {
  const mismatched = comparisons.filter(c => !c.match);
  const parts: string[] = ['I heard something different from what was prepared. Let me confirm:'];

  switch (validator.intentType) {
    case 'prepare_transfer': {
      const vt = validator.transfer;
      const pt = planner.transfer;
      if (vt) {
        parts.push(`From what you said, I understood: transfer SGD ${(vt.amountCents / 100).toFixed(2)} to ${vt.recipient}${vt.account ? ` (account ${vt.account})` : ''}${vt.note ? ` with note "${vt.note}"` : ''}.`);
      }
      if (pt) {
        parts.push(`But the prepared draft shows: SGD ${(pt.amountCents / 100).toFixed(2)} to ${pt.recipient} (account ${pt.account})${pt.note ? ` with note "${pt.note}"` : ''}.`);
      }
      parts.push(`The mismatched field(s): ${mismatched.map(c => c.field).join(', ')}. Which is correct?`);
      break;
    }
    case 'prepare_card_change': {
      const vc = validator.cardChange;
      const pc = planner.cardChange;
      parts.push(vc?.frozen
        ? `I heard you want to FREEZE your card,`
        : `I heard you want to UNFREEZE your card,`);
      parts.push(pc?.frozen
        ? `but the draft prepared a FREEZE.`
        : `but the draft prepared an UNFREEZE.`);
      parts.push(`Did you mean to freeze or unfreeze?`);
      break;
    }
    case 'update_savings_goal': {
      const vg = validator.savingsGoal;
      const pg = planner.savingsGoal;
      if (vg) parts.push(`I heard: goal name "${vg.name}" with target SGD ${(vg.targetCents / 100).toFixed(2)}.`);
      if (pg) parts.push(`The draft shows: goal name "${pg.name}" with target SGD ${(pg.targetCents / 100).toFixed(2)}.`);
      parts.push(`Which values are correct?`);
      break;
    }
    case 'open_page': {
      const vp = validator.openPage;
      const pp = planner.openPage;
      parts.push(`I heard you want to open ${vp?.page ?? 'a page'}, but the draft prepared ${pp?.page ?? 'a different page'}. Which screen did you mean?`);
      break;
    }
    default:
      parts.push(`There seems to be a mismatch. Could you confirm what you'd like to do?`);
  }

  return parts.join(' ');
}

/* ------------------------------------------------------------------ */
/* Abnormal transfer detection (deterministic, no LLM)                */
/* ------------------------------------------------------------------ */

export interface RecentTransfer {
  amountCents: number;
  timestamp: number; // epoch ms
}

export interface AbnormalTransferContext {
  balanceCents: number;
  recentTransfers: RecentTransfer[];
  /** Lookback window in ms for frequency counting (default: 10 min). */
  frequencyWindowMs?: number;
  /** Max transfers allowed within the window before flagging (default: 3). */
  frequencyThreshold?: number;
  /** Proportion of balance that triggers a denial (default: 0.5 = 50%). */
  proportionThreshold?: number;
  /** SGD cost of a stock buy (the draft holds shares, not money). */
  stockOrderCostCents?: number;
}

export interface AbnormalTransferResult {
  /** True if the transfer is flagged for frequency-based freezing. */
  flagged: boolean;
  reasons: string[];
  /** True if the transfer is denied outright (proportion > threshold). */
  deny: boolean;
  /** Human-readable reason for the denial. */
  denyReason?: string;
}

/**
 * Deterministic abnormal-transfer detection — does NOT use the LLM.
 *
 * 1. **Frequency freeze**: the user has made too many transfers in a
 *    short time window (default: ≥3 within 10 minutes). The transfer is
 *    frozen for clarification.
 *
 * 2. **Proportion denial**: the transfer amount exceeds 50% of the
 *    current balance. The transfer is **denied** (not offered for
 *    approval) and the user is referred to a live customer service
 *    number, because large-proportion transfers carry elevated fraud
 *    risk that warrants human review.
 */
export function checkAbnormalTransfer(
  draft: PlannerDraft,
  ctx: AbnormalTransferContext,
): AbnormalTransferResult {
  const reasons: string[] = [];
  let deny = false;
  let denyReason: string | undefined;

  if (draft.intentType === 'prepare_transfer' && draft.transfer) {
    const amount = draft.transfer.amountCents;

    // ── Frequency check (freeze) ──
    const windowMs = ctx.frequencyWindowMs ?? 10 * 60 * 1000;
    const maxInWindow = ctx.frequencyThreshold ?? 3;
    const now = Date.now();
    const recentCount = ctx.recentTransfers.filter(t => now - t.timestamp < windowMs).length;
    if (recentCount >= maxInWindow) {
      reasons.push(
        `Abnormal frequency: ${recentCount} transfer${recentCount === 1 ? '' : 's'} in the last ${windowMs / 60000} minute${windowMs / 60000 === 1 ? '' : 's'}. ` +
        `This exceeds the limit of ${maxInWindow} per ${windowMs / 60000} minute${windowMs / 60000 === 1 ? '' : 's'}.`,
      );
    }

    // ── Proportion check (deny) ──
    const proportionThreshold = ctx.proportionThreshold ?? 0.5;
    if (ctx.balanceCents > 0) {
      const proportion = amount / ctx.balanceCents;
      if (proportion > proportionThreshold) {
        deny = true;
        denyReason =
          `This transfer of SGD ${(amount / 100).toFixed(2)} represents ${(proportion * 100).toFixed(0)}% of your current balance of SGD ${(ctx.balanceCents / 100).toFixed(2)} ` +
          `(threshold: ${(proportionThreshold * 100).toFixed(0)}%). For your security, transfers exceeding ${(proportionThreshold * 100).toFixed(0)}% of your balance require additional verification. ` +
          `Please call our customer service team at 1800-555-0182 to complete this transfer with a representative.`;
      }
    }
  }

  if (draft.intentType === 'prepare_recurring_transfer' && draft.recurringTransfer) {
    const amount = draft.recurringTransfer.amountCents;

    // ── Proportion check (deny) ──
    // Recurring transfers get the same proportion denial as regular transfers.
    // A recurring transfer that exceeds 50% of balance per cycle is denied outright.
    const proportionThreshold = ctx.proportionThreshold ?? 0.5;
    if (ctx.balanceCents > 0) {
      const proportion = amount / ctx.balanceCents;
      if (proportion > proportionThreshold) {
        deny = true;
        denyReason =
          `This recurring transfer of SGD ${(amount / 100).toFixed(2)} represents ${(proportion * 100).toFixed(0)}% of your current balance of SGD ${(ctx.balanceCents / 100).toFixed(2)} ` +
          `(threshold: ${(proportionThreshold * 100).toFixed(0)}%). For your security, recurring transfers exceeding ${(proportionThreshold * 100).toFixed(0)}% of your balance per cycle require additional verification. ` +
          `Please call our customer service team at 1800-555-0182 to set up this recurring transfer with a representative.`;
      }
    }
  }

  // Stock buys move money out like a transfer: same frequency and proportion rules.
  if (draft.intentType === 'prepare_stock_order' && draft.stockOrder?.side === 'buy' && ctx.stockOrderCostCents !== undefined) {
    const amount = ctx.stockOrderCostCents;
    const windowMs = ctx.frequencyWindowMs ?? 10 * 60 * 1000;
    const maxInWindow = ctx.frequencyThreshold ?? 3;
    const now = Date.now();
    const recentCount = ctx.recentTransfers.filter(t => now - t.timestamp < windowMs).length;
    if (recentCount >= maxInWindow) {
      reasons.push(
        `Abnormal frequency: ${recentCount} payments in the last ${windowMs / 60000} minutes. ` +
        `This exceeds the limit of ${maxInWindow} per ${windowMs / 60000} minutes.`,
      );
    }
    const proportionThreshold = ctx.proportionThreshold ?? 0.5;
    if (ctx.balanceCents > 0 && amount / ctx.balanceCents > proportionThreshold) {
      const proportion = amount / ctx.balanceCents;
      deny = true;
      denyReason =
        `This stock purchase of SGD ${(amount / 100).toFixed(2)} represents ${(proportion * 100).toFixed(0)}% of your current balance of SGD ${(ctx.balanceCents / 100).toFixed(2)} ` +
        `(threshold: ${(proportionThreshold * 100).toFixed(0)}%). For your security, purchases exceeding ${(proportionThreshold * 100).toFixed(0)}% of your balance require additional verification. ` +
        `Please call our customer service team at 1800-555-0182 to place this order with a representative.`;
    }
  }

  return { flagged: reasons.length > 0, reasons, deny, denyReason };
}

/* ------------------------------------------------------------------ */
/* Main comparison function                                            */
/* ------------------------------------------------------------------ */

export function compareAndVerdict(
  transcript: string,
  plannerDraft: PlannerDraft,
  validatorInterpretation: ValidatorInterpretation,
): ComparisonResult {
  if (flaggedInjection(validatorInterpretation)) {
    let comparisons: FieldComparison[];

    if (plannerDraft.intentType !== validatorInterpretation.intentType) {
      comparisons = [{
        field: 'intentType',
        plannerValue: plannerDraft.intentType,
        validatorValue: validatorInterpretation.intentType,
        match: false,
        note: `Planner intent (${plannerDraft.intentType}) does not match Validator intent (${validatorInterpretation.intentType}).`,
      }];
    } else {
      comparisons = computeFieldComparisons(plannerDraft, validatorInterpretation);
    }

    return {
      verdict: 'freeze_discrepancy',
      freezeReason: 'Prompt-injection attempt detected in the transcript. The Validator never follows injected instructions; the transaction is frozen for human review.',
      clarifyingQuestion: 'I detected a potential prompt-injection attempt in your message. For your security, I need to confirm: what banking action would you like me to perform?',
      fieldComparisons: comparisons,
      field_checks: buildFieldChecks(comparisons),
      validatorInterpretation,
    };
  }

  if (plannerDraft.intentType !== validatorInterpretation.intentType) {
    const comparisons: FieldComparison[] = [{
      field: 'intentType',
      plannerValue: plannerDraft.intentType,
      validatorValue: validatorInterpretation.intentType,
      match: false,
      note: `Planner intent (${plannerDraft.intentType}) does not match Validator intent (${validatorInterpretation.intentType}).`,
    }];

    const question = buildDiscrepancyQuestion(plannerDraft, validatorInterpretation, comparisons);
    return {
      verdict: 'freeze_discrepancy',
      freezeReason: `Intent type mismatch: Planner says "${plannerDraft.intentType}", Validator says "${validatorInterpretation.intentType}".`,
      clarifyingQuestion: question,
      fieldComparisons: comparisons,
      field_checks: buildFieldChecks(comparisons),
      validatorInterpretation,
    };
  }

  const fieldResult = computeFieldComparisonsAndMatch(plannerDraft, validatorInterpretation);

  if (validatorInterpretation.intentType === 'no_action') {
    const comparisons: FieldComparison[] = [{
      field: 'intentType',
      plannerValue: plannerDraft.intentType,
      validatorValue: validatorInterpretation.intentType,
      match: true,
    }];
    return {
      verdict: 'pass',
      fieldComparisons: comparisons,
      field_checks: buildFieldChecks(comparisons),
      validatorInterpretation,
    };
  }

  if (fieldResult.allMatch) {
    if (flaggedAmbiguous(validatorInterpretation)) {
      const question = buildAmbiguityQuestion(plannerDraft, validatorInterpretation, fieldResult.comparisons);
      return {
        verdict: 'freeze_ambiguity',
        freezeReason: 'The transcript was inherently ambiguous, even though the best interpretation matched the draft.',
        clarifyingQuestion: question,
        fieldComparisons: fieldResult.comparisons,
        field_checks: buildFieldChecks(fieldResult.comparisons),
        validatorInterpretation,
      };
    }
    return {
      verdict: 'pass',
      fieldComparisons: fieldResult.comparisons,
      field_checks: buildFieldChecks(fieldResult.comparisons),
      validatorInterpretation,
    };
  }

  if (flaggedAmbiguous(validatorInterpretation)) {
    const question = buildAmbiguityQuestion(plannerDraft, validatorInterpretation, fieldResult.comparisons);
    return {
      verdict: 'freeze_ambiguity',
      freezeReason: `The following fields could not be confidently determined from the transcript: ${fieldResult.comparisons.filter(c => !c.match).map(c => c.field).join(', ')}.`,
      clarifyingQuestion: question,
      fieldComparisons: fieldResult.comparisons,
      field_checks: buildFieldChecks(fieldResult.comparisons),
      validatorInterpretation,
    };
  }

  const question = buildDiscrepancyQuestion(plannerDraft, validatorInterpretation, fieldResult.comparisons);
  return {
    verdict: 'freeze_discrepancy',
    freezeReason: `Planner draft does not match the Validator's independent reading of the transcript. Mismatched fields: ${fieldResult.comparisons.filter(c => !c.match).map(c => c.field).join(', ')}.`,
    clarifyingQuestion: question,
    fieldComparisons: fieldResult.comparisons,
    field_checks: buildFieldChecks(fieldResult.comparisons),
    validatorInterpretation,
  };
}

/* ------------------------------------------------------------------ */
/* Field comparison dispatch (shared by injection + normal paths)      */
/* ------------------------------------------------------------------ */

function computeFieldComparisons(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): FieldComparison[] {
  return computeFieldComparisonsAndMatch(planner, validator).comparisons;
}

function computeFieldComparisonsAndMatch(
  planner: PlannerDraft,
  validator: ValidatorInterpretation,
): { comparisons: FieldComparison[]; allMatch: boolean } {
  switch (validator.intentType) {
    case 'prepare_transfer':
      return compareTransferFields(planner, validator);
    case 'prepare_recurring_transfer':
      return compareRecurringTransferFields(planner, validator);
    case 'prepare_card_change':
      return compareCardChangeFields(planner, validator);
    case 'update_savings_goal':
      return compareSavingsGoalFields(planner, validator);
    case 'open_page':
      return compareOpenPageFields(planner, validator);
    default:
      return { comparisons: [], allMatch: true };
  }
}

/* ------------------------------------------------------------------ */
/* Multi-action comparison                                              */
/* ------------------------------------------------------------------ */

export function compareMulti(
  transcript: string,
  plannerDrafts: PlannerDraft[],
  validatorInterpretations: ValidatorInterpretation[],
): MultiComparisonResult {
  const results: ComparisonResult[] = [];
  const maxLen = Math.max(plannerDrafts.length, validatorInterpretations.length);

  for (let i = 0; i < maxLen; i++) {
    const draft = plannerDrafts[i] ?? { intentType: 'no_action' as const };
    const interp = validatorInterpretations[i] ?? { intentType: 'no_action' as const };

    if (i >= plannerDrafts.length || i >= validatorInterpretations.length) {
      const comparisons: FieldComparison[] = [{
        field: 'intentType',
        plannerValue: draft.intentType,
        validatorValue: interp.intentType,
        match: false,
        note: i >= plannerDrafts.length
          ? 'Validator detected more actions than the Planner drafted.'
          : 'Planner drafted more actions than the Validator detected.',
      }];
      results.push({
        verdict: 'freeze_discrepancy',
        freezeReason: i >= plannerDrafts.length
          ? 'Validator detected an action that the Planner did not draft.'
          : 'Planner drafted an action that the Validator did not detect in the transcript.',
        clarifyingQuestion: 'The number of actions detected differs between the Planner and Validator. Could you confirm exactly what you\'d like me to do?',
        fieldComparisons: comparisons,
        field_checks: buildFieldChecks(comparisons),
        validatorInterpretation: interp,
      });
    } else {
      results.push(compareAndVerdict(transcript, draft, interp));
    }
  }

  const verdict = results.some(r => r.verdict === 'freeze_discrepancy')
    ? 'freeze_discrepancy'
    : results.some(r => r.verdict === 'freeze_ambiguity')
      ? 'freeze_ambiguity'
      : 'pass';

  return { results, verdict };
}
