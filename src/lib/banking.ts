export type TransferPayload = {
  recipient: string;
  account: string;
  amountCents: number;
  note: string;
};

// ── Recurring transfers ──────────────────────────────────────────────

export const RECURRENCE_TYPES = ['weekly', 'biweekly', 'monthly'] as const;
export type RecurrenceType = (typeof RECURRENCE_TYPES)[number];

export const RECURRENCE_LABELS: Record<RecurrenceType, string> = {
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  monthly: 'Every month',
};

export type RecurringTransferPayload = TransferPayload & {
  recurrence: RecurrenceType;
  nextDate: string; // ISO date string (YYYY-MM-DD)
};

export type RecurringTransferDraft = {
  recipient: string;
  account: string;
  amount: string;
  note: string;
  recurrence: RecurrenceType;
  nextDate: string;
};

export type RecurringTransferErrors = Partial<Record<keyof RecurringTransferDraft, string>>;

export type RecurringTransferValidation =
  | { valid: true; transfer: RecurringTransferPayload }
  | { valid: false; errors: RecurringTransferErrors };

/** Validate a recurring transfer draft. Reuses transfer validation + recurrence checks. */
export function validateRecurringTransfer(draft: RecurringTransferDraft, balanceCents: number): RecurringTransferValidation {
  const base = validateTransfer(draft, balanceCents);
  if (!base.valid) return { valid: false, errors: base.errors };
  const errors: RecurringTransferErrors = {};

  // Validate nextDate: must be a valid YYYY-MM-DD date, and not in the past.
  if (!draft.nextDate) {
    errors.nextDate = 'Choose a start date for the recurring transfer.';
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.nextDate) || Number.isNaN(Date.parse(draft.nextDate))) {
    errors.nextDate = 'Enter a valid date in YYYY-MM-DD format.';
  } else {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const next = new Date(draft.nextDate + 'T00:00:00');
    if (next < today) {
      errors.nextDate = 'The start date cannot be in the past.';
    }
  }

  if (Object.keys(errors).length) return { valid: false, errors };
  return { valid: true, transfer: { ...base.transfer, recurrence: draft.recurrence, nextDate: draft.nextDate } };
}

/** Compute the next date for a recurring transfer, given the current date. */
export function computeNextRecurrenceDate(recurrence: RecurrenceType, fromDate: string): string {
  const date = new Date(fromDate + 'T00:00:00');
  switch (recurrence) {
    case 'weekly':
      date.setDate(date.getDate() + 7);
      break;
    case 'biweekly':
      date.setDate(date.getDate() + 14);
      break;
    case 'monthly':
      date.setMonth(date.getMonth() + 1);
      break;
  }
  return date.toISOString().slice(0, 10);
}

export type TransferDraft = {
  recipient: string;
  account: string;
  amount: string;
  note: string;
};

export type TransferErrors = Partial<Record<keyof TransferDraft, string>>;

export type TransferValidation =
  | { valid: true; transfer: TransferPayload }
  | { valid: false; errors: TransferErrors };

/** Parse decimal input directly into whole cents, without floating-point rounding. */
export function parseAmountToCents(value: string): number | null {
  const normalized = value.trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(normalized)) return null;
  const [whole = '0', fraction = ''] = normalized.split('.');
  const cents = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function formatMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('Money must be stored as safe integer cents.');
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const whole = Math.floor(absolute / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (absolute % 100).toString().padStart(2, '0');
  return `${sign}${whole}.${fraction}`;
}

export function validateTransfer(draft: TransferDraft, balanceCents: number): TransferValidation {
  const errors: TransferErrors = {};
  const recipient = draft.recipient.trim();
  const account = draft.account.trim();
  const amountCents = parseAmountToCents(draft.amount);

  if (!recipient) errors.recipient = 'Enter the recipient’s name.';
  else if (recipient.length > 60) errors.recipient = 'Use a name with 60 characters or fewer.';
  if (!/^\d{6,18}$/.test(account)) errors.account = 'Enter an account number with 6–18 digits.';
  if (amountCents === null) errors.amount = 'Enter a valid amount with up to 2 decimal places.';
  else if (amountCents <= 0) errors.amount = 'Enter an amount greater than SGD 0.00.';
  else if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) errors.amount = 'Your balance is unavailable. Please try again.';
  else if (amountCents > balanceCents) errors.amount = 'This amount is more than your available balance.';
  if (draft.note.trim().length > 120) errors.note = 'Keep your note to 120 characters or fewer.';

  if (Object.keys(errors).length) return { valid: false, errors };
  return { valid: true, transfer: { recipient, account, amountCents: amountCents!, note: draft.note.trim() } };
}
