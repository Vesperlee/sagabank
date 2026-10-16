/**
 * Demo bank state.
 *
 * ── PROTOTYPE LEDGER LIVES CLIENT-SIDE ──
 * Balance, transaction history and card state are kept in this React
 * context, in the user's browser/app memory.  The server does not hold a
 * ledger.  What the server DOES enforce: it only issues a receipt after
 * verifying a biometric signature over the exact draft, and a receipt can
 * be redeemed once, before it expires, for that draft only.
 *
 * `commitWithReceipt` below is the ONE function that changes balance,
 * history or card state, and it refuses to run without a receipt the server
 * accepts at redemption.  It is provided through LedgerContext, which only
 * the approval screen, the Transfer screen and the reset action use; the
 * chat UI, planner and validator have no path to it (see
 * tests/ledgerBoundary.test.ts).  A modified client could still edit its
 * own memory: a production system must keep the ledger on the server.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { CriticalAction } from '../lib/agent';
import { createApprovalController, stockOrderProblem, validateRecurringTransferPayload, validateTransferPayload, type ActionResult, type PendingAction } from '../lib/approval';
import { formatShares, sgdCentsForShares, type Holding } from '../lib/market';
import { isGatewayDraft, type GatewayDraft, type GatewayReceipt } from '../lib/biometric/protocol';
import { isReceipt, redeemReceipt } from '../lib/biometric/gatewayClient';
import { DEFAULT_SAVINGS_GOAL, INITIAL_NOTIFICATIONS, isSavingsGoalUpdate, type BankNotification, type SavingsGoal, type SavingsGoalUpdate } from '../lib/demoData';
import type { RecurringTransferPayload } from '../lib/banking';

export type Transaction = { id: string; name: string; category: string; date: string; cents: number; icon: 'bag-handle-outline' | 'arrow-down-outline' | 'arrow-up-outline' | 'cafe-outline' | 'train-outline' | 'trending-up-outline' | 'cash-outline' | 'film-outline' | 'flash-outline' | 'restaurant-outline'; color: string; background: string };
export type RecentTransfer = { amountCents: number; timestamp: number };
export type ScheduledRecurringTransfer = RecurringTransferPayload & { id: string; createdAt: number; active: boolean };
const initialTransactions: Transaction[] = [
  { id: '1', name: 'Salary credit', category: 'Income', date: 'Today, 9:41 AM', cents: 650000, icon: 'arrow-down-outline', color: '#28886a', background: '#eaf5ef' },
  { id: '2', name: 'The Daily Coffee', category: 'Food & drinks', date: 'Today, 8:30 AM', cents: -650, icon: 'cafe-outline', color: '#a8744c', background: '#faf0e5' },
  { id: '3', name: 'Uniqlo', category: 'Shopping', date: 'Yesterday, 6:24 PM', cents: -7990, icon: 'bag-handle-outline', color: '#8b6bac', background: '#f0eaf6' },
  { id: '4', name: 'SimplyGo', category: 'Transport', date: 'Yesterday, 9:15 AM', cents: -212, icon: 'train-outline', color: '#5a80aa', background: '#eaf0f8' },
  { id: '5', name: 'Golden Village', category: 'Entertainment', date: '2 days ago, 7:45 PM', cents: -2700, icon: 'film-outline', color: '#c0587e', background: '#fbecf2' },
  { id: 'transfer-seed-1', name: 'Sarah Lim', category: 'Bank transfer', date: '3 days ago, 1:15 PM', cents: -5000, icon: 'arrow-up-outline', color: '#e52032', background: '#fff0f1' },
  { id: '6', name: 'Din Tai Fung', category: 'Food & drinks', date: '4 days ago, 7:20 PM', cents: -4860, icon: 'restaurant-outline', color: '#a8744c', background: '#faf0e5' },
  { id: '7', name: 'SP Group', category: 'Bills & utilities', date: '5 days ago, 10:02 AM', cents: -11840, icon: 'flash-outline', color: '#b08a1e', background: '#fbf5e1' },
];

export const STARTING_BALANCE_CENTS = 8_000_000;

export type CommitOutcome = { ok: true } | { ok: false; reason: string };

/** Read-only bank state plus non-ledger actions.  Used by chat; cannot change the ledger. */
type BankState = {
  balanceCents: number; transactions: Transaction[]; hidden: boolean; setHidden: (value: boolean) => void;
  frozen: boolean;
  savingsGoal: SavingsGoal; updateSavingsGoal: (value: SavingsGoalUpdate) => boolean;
  notifications: BankNotification[]; markNotificationsRead: () => void;
  pendingAction: PendingAction | null; lastActionResult: ActionResult | null;
  proposeAction: (action: CriticalAction) => PendingAction | null;
  rejectAction: (id: string) => ActionResult;
  recentTransfers: RecentTransfer[];
  recurringTransfers: ScheduledRecurringTransfer[];
  cancelRecurringTransfer: (id: string) => boolean;
  /** Demo stock holdings (reset with the balance when the app restarts). */
  holdings: Holding[];
};

/** Ledger-changing operations.  Every one needs a gateway receipt. */
type LedgerState = {
  /** THE ledger function (see header). */
  commitWithReceipt: (receipt: GatewayReceipt | null, draft: GatewayDraft) => Promise<CommitOutcome>;
  /** Approve the pending chat request; delegates to commitWithReceipt. */
  approveAction: (id: string, receipt: GatewayReceipt | null) => Promise<ActionResult>;
};

const BankContext = createContext<BankState | null>(null);
const LedgerContext = createContext<LedgerState | null>(null);

export function BankProvider({ children }: { children: React.ReactNode }) {
  const [balanceCents, setBalance] = useState(STARTING_BALANCE_CENTS);
  const balanceRef = useRef(STARTING_BALANCE_CENTS);
  const sequence = useRef(0);
  const [transactions, setTransactions] = useState(initialTransactions);
  const [hidden, setHidden] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [savingsGoal, setSavingsGoal] = useState<SavingsGoal>(() => ({ ...DEFAULT_SAVINGS_GOAL }));
  const [notifications, setNotifications] = useState(() => INITIAL_NOTIFICATIONS.map(notification => ({ ...notification })));
  const updateSavingsGoal = (value: SavingsGoalUpdate) => {
    if (!isSavingsGoalUpdate(value)) return false;
    setSavingsGoal(previous => ({ ...previous, name: value.name, targetCents: value.targetCents }));
    return true;
  };
  const markNotificationsRead = () => setNotifications(previous => previous.map(notification => ({ ...notification, read: true })));
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [lastActionResult, setLastActionResult] = useState<ActionResult | null>(null);
  const [recentTransfers, setRecentTransfers] = useState<RecentTransfer[]>([]);
  const [recurringTransfers, setRecurringTransfers] = useState<ScheduledRecurringTransfer[]>([]);
  const recurringSeq = useRef(0);
  // Holdings live in a ref (read synchronously by the ledger) mirrored to state for rendering.
  const holdingsRef = useRef<Record<string, Holding>>({});
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const publishHoldings = () => setHoldings(Object.values(holdingsRef.current).sort((a, b) => a.symbol.localeCompare(b.symbol)));
  const heldUnits = (symbol: string) => holdingsRef.current[symbol]?.shareUnits ?? 0;
  /**
   * ── THE ONLY FUNCTION THAT CHANGES BALANCE, HISTORY OR CARD STATE ──
   *
   * Refuses without a receipt.  Checks the draft locally first (so a doomed
   * transfer does not burn the receipt), then redeems the receipt with the
   * server, which confirms it is genuine, unexpired, unused and issued for
   * this exact draft.  Only after the server says ok does anything change.
   */
  const commitWithReceipt = async (receipt: GatewayReceipt | null, draft: GatewayDraft): Promise<CommitOutcome> => {
    if (!isReceipt(receipt)) return { ok: false, reason: 'missing_receipt' };
    if (Date.now() >= receipt.expiresAt) return { ok: false, reason: 'receipt_expired' };
    if (!isGatewayDraft(draft)) return { ok: false, reason: 'invalid_draft' };
    const transfer = draft.type === 'prepare_transfer' ? validateTransferPayload(draft.transfer, balanceRef.current) : null;
    if (draft.type === 'prepare_transfer' && !transfer) return { ok: false, reason: 'insufficient_balance_or_invalid' };

    // Validate recurring transfer at the commit boundary.
    const recurringTransfer = draft.type === 'prepare_recurring_transfer' ? validateRecurringTransferPayload(draft.transfer, balanceRef.current) : null;
    if (draft.type === 'prepare_recurring_transfer' && !recurringTransfer) return { ok: false, reason: 'insufficient_balance_or_invalid' };

    // Stock order: balance for a buy, holdings for a sell.  The server's redeem
    // also re-checks the signed quote and that the market is still open.
    if (draft.type === 'prepare_stock_order' && stockOrderProblem(draft.order, balanceRef.current, heldUnits(draft.order.symbol))) {
      return { ok: false, reason: 'insufficient_balance_or_invalid' };
    }

    const redeemed = await redeemReceipt({ receiptId: receipt.receiptId, userId: receipt.userId, deviceId: receipt.deviceId, draft });
    if (!redeemed.ok) return { ok: false, reason: redeemed.reason };

    if (draft.type === 'prepare_transfer' && transfer) {
      // Re-check: the balance may have changed while the server answered.
      if (validateTransferPayload(transfer, balanceRef.current) === null) return { ok: false, reason: 'insufficient_balance_or_invalid' };
      balanceRef.current -= transfer.amountCents;
      setBalance(balanceRef.current);
      const id = ++sequence.current;
      const now = Date.now();
      setRecentTransfers(previous => [...previous, { amountCents: transfer.amountCents, timestamp: now }]);
      setTransactions(previous => [{ id: `transfer-${id}`, name: transfer.recipient, category: transfer.note || 'Bank transfer', date: 'Just now', cents: -transfer.amountCents, icon: 'arrow-up-outline', color: '#e52032', background: '#fff0f1' }, ...previous]);
    } else if (draft.type === 'prepare_recurring_transfer' && recurringTransfer) {
      // Re-check: the balance may have changed while the server answered.
      if (validateRecurringTransferPayload(recurringTransfer, balanceRef.current) === null) return { ok: false, reason: 'insufficient_balance_or_invalid' };
      // The first payment is deducted immediately, just like a regular transfer.
      balanceRef.current -= recurringTransfer.amountCents;
      setBalance(balanceRef.current);
      const id = ++sequence.current;
      const now = Date.now();
      setRecentTransfers(previous => [...previous, { amountCents: recurringTransfer.amountCents, timestamp: now }]);
      setTransactions(previous => [{ id: `transfer-${id}`, name: recurringTransfer.recipient, category: recurringTransfer.note || 'Recurring transfer', date: 'Just now', cents: -recurringTransfer.amountCents, icon: 'arrow-up-outline', color: '#e52032', background: '#fff0f1' }, ...previous]);
      // Store the scheduled recurring transfer for display.
      setRecurringTransfers(previous => [...previous, {
        ...recurringTransfer,
        id: `recurring-${++recurringSeq.current}`,
        createdAt: now,
        active: true,
      }]);
    } else if (draft.type === 'prepare_stock_order') {
      const order = draft.order;
      // Re-check: balance or holdings may have changed while the server answered.
      if (stockOrderProblem(order, balanceRef.current, heldUnits(order.symbol))) return { ok: false, reason: 'insufficient_balance_or_invalid' };
      const sgdCents = sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros);
      const current = holdingsRef.current[order.symbol] ?? { symbol: order.symbol, shareUnits: 0, costSgdCents: 0 };
      const id = ++sequence.current;
      const now = Date.now();
      if (order.side === 'buy') {
        balanceRef.current -= sgdCents;
        holdingsRef.current = { ...holdingsRef.current, [order.symbol]: { symbol: order.symbol, shareUnits: current.shareUnits + order.shareUnits, costSgdCents: current.costSgdCents + sgdCents } };
        setRecentTransfers(previous => [...previous, { amountCents: sgdCents, timestamp: now }]);
      } else {
        balanceRef.current += sgdCents;
        const remaining = current.shareUnits - order.shareUnits;
        // The cost of the shares sold leaves the position in proportion.
        const remainingCost = Math.round(current.costSgdCents * remaining / current.shareUnits);
        const next = { ...holdingsRef.current };
        if (remaining > 0) next[order.symbol] = { symbol: order.symbol, shareUnits: remaining, costSgdCents: remainingCost };
        else delete next[order.symbol];
        holdingsRef.current = next;
      }
      setBalance(balanceRef.current);
      publishHoldings();
      setTransactions(previous => [{
        id: `stock-${id}`,
        name: `${order.side === 'buy' ? 'Bought' : 'Sold'} ${order.symbol}`,
        category: `Investing · ${formatShares(order.shareUnits)} shares`,
        date: 'Just now',
        cents: order.side === 'buy' ? -sgdCents : sgdCents,
        icon: order.side === 'buy' ? 'trending-up-outline' : 'cash-outline',
        color: order.side === 'buy' ? '#e52032' : '#28886a',
        background: order.side === 'buy' ? '#fff0f1' : '#eaf5ef',
      }, ...previous]);
    } else if (draft.type === 'prepare_card_change') {
      setFrozen(draft.frozen);
    } else if (draft.type === 'reset_demo') {
      balanceRef.current = STARTING_BALANCE_CENTS;
      setBalance(STARTING_BALANCE_CENTS);
      setTransactions(initialTransactions);
      setRecentTransfers([]);
      setRecurringTransfers([]);
      holdingsRef.current = {};
      publishHoldings();
      setFrozen(false);
    }
    return { ok: true };
  };
  const approvals = useRef<ReturnType<typeof createApprovalController> | null>(null);
  const getApprovals = () => {
    if (!approvals.current) {
      approvals.current = createApprovalController({
        getBalanceCents: () => balanceRef.current,
        getHoldingUnits: heldUnits,
        commit: async (action, receipt) => (await commitWithReceipt(receipt, action)).ok,
      });
    }
    return approvals.current;
  };
  const syncApproval = () => {
    setPendingAction(approvals.current!.getPending());
    setLastActionResult(approvals.current!.getLastResult());
  };
  const proposeAction = (action: CriticalAction) => {
    const proposed = getApprovals().propose(action);
    if (!proposed) console.warn('[BankContext] proposeAction — propose returned null for action:', JSON.stringify(action));
    syncApproval();
    return proposed;
  };
  const approveAction = async (id: string, receipt: GatewayReceipt | null) => {
    const pendingApproval = getApprovals().approve(id, receipt);
    syncApproval(); // the request is consumed immediately
    const result = await pendingApproval;
    syncApproval();
    return result;
  };
  const rejectAction = (id: string) => {
    const result = getApprovals().reject(id);
    syncApproval();
    return result;
  };
  const cancelRecurringTransfer = (id: string): boolean => {
    let found = false;
    setRecurringTransfers(previous => previous.map(rt => {
      if (rt.id === id && rt.active) { found = true; return { ...rt, active: false }; }
      return rt;
    }));
    return found;
  };
  useEffect(() => {
    if (!pendingAction) return;
    const timeout = setTimeout(() => {
      approvals.current!.expire(pendingAction.id);
      setPendingAction(approvals.current!.getPending());
      setLastActionResult(approvals.current!.getLastResult());
    }, Math.max(0, pendingAction.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [pendingAction]);
  return (
    <BankContext.Provider value={{ balanceCents, transactions, hidden, setHidden, frozen, savingsGoal, updateSavingsGoal, notifications, markNotificationsRead, pendingAction, lastActionResult, proposeAction, rejectAction, recentTransfers, recurringTransfers, cancelRecurringTransfer, holdings }}>
      <LedgerContext.Provider value={{ commitWithReceipt, approveAction }}>{children}</LedgerContext.Provider>
    </BankContext.Provider>
  );
}

/**
 * Ledger access.  Only for the approval screen, the Transfer and Recurring
 * transfer screens and the reset action.  Never use from chat, planner or
 * validator code.
 */
export function useLedger() {
  const value = useContext(LedgerContext);
  if (!value) throw new Error('useLedger must be used inside BankProvider');
  return value;
}

export function useBank() {
  const value = useContext(BankContext);
  if (!value) throw new Error('useBank must be used inside BankProvider');
  return value;
}
