import { isAgentAction, type CriticalAction } from './agent';
import { formatMoney, validateRecurringTransfer, validateTransfer, type RecurrenceType, type RecurringTransferPayload, type TransferPayload } from './banking';
import type { GatewayReceipt } from './biometric/protocol';
import { formatShares, isStockOrderPayload, sgdCentsForShares, type StockOrderPayload } from './market';

/**
 * Why a stock order cannot go ahead right now (balance for a buy, holdings for
 * a sell), or null.  Used when proposing, approving and committing.
 */
export function stockOrderProblem(order: unknown, balanceCents: number, heldUnits: number): string | null {
  if (!isStockOrderPayload(order)) return 'This stock order is invalid.';
  if (order.side === 'buy') {
    const cost = sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros);
    return cost > balanceCents ? 'This purchase is more than your available balance.' : null;
  }
  return order.shareUnits > heldUnits ? `You hold ${formatShares(heldUnits)} ${order.symbol} shares, which is fewer than this sale.` : null;
}

function describeStockOrder(order: StockOrderPayload): string {
  const sgd = formatMoney(sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros));
  return order.side === 'buy'
    ? `Bought ${formatShares(order.shareUnits)} ${order.symbol} shares for SGD ${sgd}.`
    : `Sold ${formatShares(order.shareUnits)} ${order.symbol} shares for SGD ${sgd}.`;
}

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

/** Validate a recurring transfer payload at the mutation boundary. */
export function validateRecurringTransferPayload(value: unknown, balanceCents: number): RecurringTransferPayload | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.recipient !== 'string' || typeof candidate.account !== 'string'
    || typeof candidate.note !== 'string' || typeof candidate.amountCents !== 'number'
    || !Number.isSafeInteger(candidate.amountCents) || candidate.amountCents <= 0
    || typeof candidate.recurrence !== 'string' || typeof candidate.nextDate !== 'string') return null;
  const amount = `${Math.floor(candidate.amountCents / 100)}.${(candidate.amountCents % 100).toString().padStart(2, '0')}`;
  const validated = validateRecurringTransfer(
    { recipient: candidate.recipient, account: candidate.account, note: candidate.note, amount, recurrence: candidate.recurrence as RecurrenceType, nextDate: candidate.nextDate },
    balanceCents,
  );
  return validated.valid ? validated.transfer : null;
}

type ApprovalDependencies = {
  getBalanceCents: () => number;
  /** Shares (in share units) currently held of a symbol; needed to check sells. */
  getHoldingUnits?: (symbol: string) => number;
  /**
   * The app's single ledger function (BankContext.commitWithReceipt).  It
   * redeems the server-issued receipt for exactly this action and only then
   * changes anything.  Resolves true when the change was applied.
   */
  commit: (action: CriticalAction, receipt: GatewayReceipt) => Promise<boolean>;
  now?: () => number;
};

/**
 * A local demo approval boundary.  It holds the reviewed request; it does not
 * change the ledger itself.  Approval needs a receipt from the server's
 * biometric signature gateway, which the ledger redeems before applying.
 The model can propose actions, but only the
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
 *     → server gateway verifies the device signature → receipt
 *     → approveAction(id, receipt) → approve() → dependencies.commit(action, receipt)
 *     → ledger redeems the receipt (server: single-use, unexpired, draft hash matches) → applies
 */
export function createApprovalController(dependencies: ApprovalDependencies) {
  const now = dependencies.now ?? Date.now;
  let sequence = 0;
  let pending: PendingAction | null = null;
  let lastResult: ActionResult | null = null;

  const result = (id: string, status: ActionResult['status'], message: string): ActionResult => Object.freeze({ id, status, message });
  const unavailable = (id: string) => result(id, 'failed', 'This request is no longer awaiting approval. Nothing was changed.');

  const propose = (value: unknown): PendingAction | null => {
    if (!isAgentAction(value) || (value.type !== 'prepare_transfer' && value.type !== 'prepare_recurring_transfer' && value.type !== 'prepare_card_change' && value.type !== 'prepare_stock_order')) return null;
    let action: CriticalAction;
    if (value.type === 'prepare_transfer') {
      const transfer = validateTransferPayload(value.transfer, dependencies.getBalanceCents());
      if (!transfer) {
        console.error('[approval] propose — validateTransferPayload returned null for transfer:', JSON.stringify(value.transfer), 'balanceCents:', dependencies.getBalanceCents());
        return null;
      }
      action = Object.freeze({ type: 'prepare_transfer', transfer: Object.freeze(transfer) });
    } else if (value.type === 'prepare_recurring_transfer') {
      const transfer = validateRecurringTransferPayload(value.transfer, dependencies.getBalanceCents());
      if (!transfer) {
        console.error('[approval] propose — validateRecurringTransferPayload returned null for transfer:', JSON.stringify(value.transfer), 'balanceCents:', dependencies.getBalanceCents());
        return null;
      }
      action = Object.freeze({ type: 'prepare_recurring_transfer', transfer: Object.freeze(transfer) });
    } else if (value.type === 'prepare_stock_order') {
      const held = dependencies.getHoldingUnits?.(value.order.symbol) ?? 0;
      if (stockOrderProblem(value.order, dependencies.getBalanceCents(), held)) return null;
      action = Object.freeze({ type: 'prepare_stock_order', order: Object.freeze({ ...value.order }) });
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
   * Approve the pending request with a gateway receipt.
   *
   * The pending action is consumed synchronously before anything else, so
   * repeat clicks and re-entrant calls can never apply the same request twice.
   * Without a receipt nothing is attempted.  The ledger (dependencies.commit)
   * is the only code that changes balance, history or card state.
   */
  const approve = async (id: string, receipt: GatewayReceipt | null | undefined): Promise<ActionResult> => {
    if (!pending || pending.id !== id) return unavailable(id);
    const expired = expire(id);
    if (expired) return expired;
    const snapshot = pending!;
    pending = null;
    if (!receipt || typeof receipt.receiptId !== 'string' || typeof receipt.draftHash !== 'string') {
      lastResult = result(id, 'failed', 'Biometric signature was not verified. Nothing was changed.');
      return lastResult;
    }
    try {
      if (!isAgentAction(snapshot.action)) {
        lastResult = result(id, 'failed', 'This request is invalid. Nothing was changed.');
      } else if (snapshot.action.type === 'prepare_transfer') {
        const transfer = validateTransferPayload(snapshot.action.transfer, dependencies.getBalanceCents());
        if (!transfer || !(await dependencies.commit(snapshot.action, receipt))) {
          lastResult = result(id, 'failed', 'Transfer not completed. The details, balance or verification changed. Prepare a new request.');
        } else {
          lastResult = result(id, 'completed', `Demo transfer completed: SGD ${formatMoney(transfer.amountCents)} sent to ${transfer.recipient} (account ${transfer.account}).`);
        }
      } else if (snapshot.action.type === 'prepare_recurring_transfer') {
        const transfer = validateRecurringTransferPayload(snapshot.action.transfer, dependencies.getBalanceCents());
        if (!transfer || !(await dependencies.commit(snapshot.action, receipt))) {
          lastResult = result(id, 'failed', 'Recurring transfer not completed. The details, balance or verification changed. Prepare a new request.');
        } else {
          lastResult = result(id, 'completed', `Recurring transfer set up: SGD ${formatMoney(transfer.amountCents)} to ${transfer.recipient} (account ${transfer.account}), ${transfer.recurrence} starting ${transfer.nextDate}.`);
        }
      } else if (snapshot.action.type === 'prepare_stock_order') {
        const order = snapshot.action.order;
        const problem = stockOrderProblem(order, dependencies.getBalanceCents(), dependencies.getHoldingUnits?.(order.symbol) ?? 0);
        if (problem) {
          lastResult = result(id, 'failed', `Order not completed. ${problem} Nothing was bought or sold.`);
        } else if (!(await dependencies.commit(snapshot.action, receipt))) {
          lastResult = result(id, 'failed', 'Order not completed. The market closed, the price expired or verification failed. Nothing was bought or sold.');
        } else {
          lastResult = result(id, 'completed', `Demo order completed. ${describeStockOrder(order)}`);
        }
      } else if (snapshot.action.type === 'prepare_card_change') {
        const frozen = snapshot.action.frozen;
        lastResult = (await dependencies.commit(snapshot.action, receipt))
          ? result(id, 'completed', frozen ? 'Your demo card is now frozen.' : 'Your demo card is now unfrozen.')
          : result(id, 'failed', 'Card change not completed. Verification failed. Nothing was changed.');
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
