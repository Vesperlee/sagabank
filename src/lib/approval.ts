import { isAgentAction, type CriticalAction } from './agent';
import { formatMoney, validateTransfer, type TransferPayload } from './banking';

export const APPROVAL_LIFETIME_MS = 5 * 60 * 1000;

export type PendingAction = Readonly<{
  id: string;
  action: CriticalAction;
  createdAt: number;
  expiresAt: number;
}>;

export type ActionResult = Readonly<{
  id: string;
  status: 'completed' | 'rejected' | 'expired' | 'failed';
  message: string;
}>;

/** Validate again at the mutation boundary, including callers outside the agent. */
export function validateTransferPayload(value: unknown, balanceCents: number): TransferPayload | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.recipient !== 'string' || typeof candidate.account !== 'string'
    || typeof candidate.note !== 'string' || typeof candidate.amountCents !== 'number'
    || !Number.isSafeInteger(candidate.amountCents) || candidate.amountCents <= 0) return null;
  const amount = `${Math.floor(candidate.amountCents / 100)}.${(candidate.amountCents % 100).toString().padStart(2, '0')}`;
  const validated = validateTransfer({ recipient: candidate.recipient, account: candidate.account, note: candidate.note, amount }, balanceCents);
  return validated.valid ? validated.transfer : null;
}

type ApprovalDependencies = {
  getBalanceCents: () => number;
  transfer: (transfer: TransferPayload) => boolean;
  setFrozen: (frozen: boolean) => void;
  now?: () => number;
};

/**
 * A local demo approval boundary. The model can propose actions, but only the
 * separate approval screen receives access to approve/reject through the UI.
 * This is not a substitute for server-side authorization in a real bank.
 *
 * ── LEAST PRIVILEGE BOUNDARY ──
 * This module is the SOLE entry point for executing critical banking actions
 * (transfers, card freeze/unfreeze).  The planner (chat.ts) and validator
 * (validatorInterpret.ts / validate.ts) CANNOT import or call this module —
 * they only return JSON drafts/verdicts.  Execution is reachable ONLY through
 * the confirmation + biometric signature path:
 *
 *   ChatReply.action → ChatModal → onAction → proposeAction() [stores, no mutation]
 *     → ActionApprovalModal → BiometricChallengeModal → [signature verified]
 *     → approveAction(id) → approve() → dependencies.transfer()/setFrozen()
 *
 * The `approve` function (below) is the single call site that invokes
 * `dependencies.transfer()` and `dependencies.setFrozen()`.  It is only
 * reachable after a biometric signature challenge succeeds.
 */
export function createApprovalController(dependencies: ApprovalDependencies) {
  const now = dependencies.now ?? Date.now;
  let sequence = 0;
  let pending: PendingAction | null = null;
  let lastResult: ActionResult | null = null;

  const result = (id: string, status: ActionResult['status'], message: string): ActionResult => Object.freeze({ id, status, message });
  const unavailable = (id: string) => result(id, 'failed', 'This request is no longer awaiting approval. Nothing was changed.');

  const propose = (value: unknown): PendingAction | null => {
    if (!isAgentAction(value) || (value.type !== 'prepare_transfer' && value.type !== 'prepare_card_change')) return null;
    let action: CriticalAction;
    if (value.type === 'prepare_transfer') {
      const transfer = validateTransferPayload(value.transfer, dependencies.getBalanceCents());
      if (!transfer) {
        console.error('[approval] propose — validateTransferPayload returned null for transfer:', JSON.stringify(value.transfer), 'balanceCents:', dependencies.getBalanceCents());
        return null;
      }
      action = Object.freeze({ type: 'prepare_transfer', transfer: Object.freeze(transfer) });
    } else {
      action = Object.freeze({ type: 'prepare_card_change', frozen: value.frozen });
    }
    const createdAt = now();
    if (pending) lastResult = result(pending.id, 'rejected', 'Replaced by a newer request. Nothing was changed for this request.');
    pending = Object.freeze({ id: `DEMO-APPROVAL-${createdAt}-${++sequence}`, action, createdAt, expiresAt: createdAt + APPROVAL_LIFETIME_MS });
    return pending;
  };

  const expire = (id: string): ActionResult | null => {
    if (!pending || pending.id !== id || now() < pending.expiresAt) return null;
    pending = null;
    lastResult = result(id, 'expired', 'Approval expired. Nothing was changed. Ask the assistant to prepare a new request.');
    return lastResult;
  };

  /**
   * SOLE EXECUTION ENTRY POINT for critical banking actions.
   *
   * This is the ONLY function in the entire codebase that calls
   * `dependencies.transfer()` (mutates balance) or
   * `dependencies.setFrozen()` (mutates card state).
   *
   * Reachable ONLY through the confirmation + biometric signature path —
   * never directly from the planner or validator.  The pending action is
   * consumed synchronously before any mutation, preventing double-execution.
   */
  const approve = (id: string): ActionResult => {
    if (!pending || pending.id !== id) return unavailable(id);
    const expired = expire(id);
    if (expired) return expired;
    const snapshot = pending!;
    // Consume synchronously before calling any mutation, so repeat clicks and
    // re-entrant calls can never execute the same approved request twice.
    pending = null;
    try {
      if (!isAgentAction(snapshot.action)) {
        lastResult = result(id, 'failed', 'This request is invalid. Nothing was changed.');
      } else if (snapshot.action.type === 'prepare_transfer') {
        const transfer = validateTransferPayload(snapshot.action.transfer, dependencies.getBalanceCents());
        if (!transfer || !dependencies.transfer(transfer)) {
          lastResult = result(id, 'failed', 'Transfer not completed. The details or available balance changed. Prepare a new request.');
        } else {
          lastResult = result(id, 'completed', `Demo transfer completed: SGD ${formatMoney(transfer.amountCents)} sent to ${transfer.recipient} (account ${transfer.account}).`);
        }
      } else if (snapshot.action.type === 'prepare_card_change') {
        dependencies.setFrozen(snapshot.action.frozen);
        lastResult = result(id, 'completed', snapshot.action.frozen ? 'Your demo card is now frozen.' : 'Your demo card is now unfrozen.');
      } else {
        lastResult = result(id, 'failed', 'This request is invalid. Nothing was changed.');
      }
    } catch (approveErr) {
      // Never report completion when a mutation failed, and never retry an
      // already-consumed action automatically.
      console.error('[approval] approve — caught error:', approveErr instanceof Error ? `${approveErr.message}\n${approveErr.stack}` : String(approveErr));
      lastResult = result(id, 'failed', 'The demo action could not be completed. Check your account before preparing another request.');
    }
    return lastResult;
  };

  const reject = (id: string): ActionResult => {
    if (!pending || pending.id !== id) {
      console.warn('[approval] reject — no pending action matching id:', id, 'pending:', pending?.id ?? 'none');
      return unavailable(id);
    }
    const expired = expire(id);
    if (expired) return expired;
    pending = null;
    console.warn('[approval] reject — action rejected:', id);
    lastResult = result(id, 'rejected', 'Request rejected. Nothing was changed.');
    return lastResult;
  };

  return { propose, approve, reject, expire, getPending: () => pending, getLastResult: () => lastResult };
}
