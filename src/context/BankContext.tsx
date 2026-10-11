import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { TransferPayload } from '../lib/banking';
import type { CriticalAction } from '../lib/agent';
import { createApprovalController, validateTransferPayload, type ActionResult, type PendingAction } from '../lib/approval';
import { DEFAULT_SAVINGS_GOAL, INITIAL_NOTIFICATIONS, isSavingsGoalUpdate, type BankNotification, type SavingsGoal, type SavingsGoalUpdate } from '../lib/demoData';

export type Transaction = { id: string; name: string; category: string; date: string; cents: number; icon: 'bag-handle-outline' | 'arrow-down-outline' | 'arrow-up-outline' | 'cafe-outline' | 'train-outline'; color: string; background: string };
export type RecentTransfer = { amountCents: number; timestamp: number };
const initialTransactions: Transaction[] = [
  { id: '1', name: 'Salary credit', category: 'Income', date: 'Today, 9:41 AM', cents: 650000, icon: 'arrow-down-outline', color: '#28886a', background: '#eaf5ef' },
  { id: '2', name: 'The Daily Coffee', category: 'Food & drinks', date: 'Today, 8:30 AM', cents: -650, icon: 'cafe-outline', color: '#a8744c', background: '#faf0e5' },
  { id: '3', name: 'Uniqlo', category: 'Shopping', date: 'Yesterday, 6:24 PM', cents: -7990, icon: 'bag-handle-outline', color: '#8b6bac', background: '#f0eaf6' },
  { id: '4', name: 'SimplyGo', category: 'Transport', date: 'Yesterday, 9:15 AM', cents: -212, icon: 'train-outline', color: '#5a80aa', background: '#eaf0f8' },
];

type BankState = {
  balanceCents: number; transactions: Transaction[]; hidden: boolean; setHidden: (value: boolean) => void;
  frozen: boolean; setFrozen: (value: boolean) => void; transfer: (value: TransferPayload) => boolean;
  savingsGoal: SavingsGoal; updateSavingsGoal: (value: SavingsGoalUpdate) => boolean;
  notifications: BankNotification[]; markNotificationsRead: () => void;
  pendingAction: PendingAction | null; lastActionResult: ActionResult | null;
  proposeAction: (action: CriticalAction) => PendingAction | null;
  approveAction: (id: string) => ActionResult; rejectAction: (id: string) => ActionResult;
  recentTransfers: RecentTransfer[];
};
const BankContext = createContext<BankState | null>(null);

export function BankProvider({ children }: { children: React.ReactNode }) {
  const [balanceCents, setBalance] = useState(8000000);
  const balanceRef = useRef(8000000);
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
  const transferLogRef = useRef<RecentTransfer[]>([]);
  /**
   * ── LEAST PRIVILEGE: EXECUTION-ONLY ──
   * This function mutates the demo balance and transaction list.
   * It is ONLY callable through the approval controller's `approve()`
   * (after biometric signature).  The planner and validator never
   * import or call this function directly.
   */
  const transfer = (value: TransferPayload) => {
    const validated = validateTransferPayload(value, balanceRef.current);
    if (!validated) return false;
    balanceRef.current -= validated.amountCents;
    setBalance(balanceRef.current);
    const id = ++sequence.current;
    const now = Date.now();
    transferLogRef.current = [...transferLogRef.current, { amountCents: validated.amountCents, timestamp: now }];
    setTransactions(previous => [{ id: `transfer-${id}`, name: validated.recipient, category: validated.note || 'Bank transfer', date: 'Just now', cents: -validated.amountCents, icon: 'arrow-up-outline', color: '#e52032', background: '#fff0f1' }, ...previous]);
    return true;
  };
  const approvals = useRef<ReturnType<typeof createApprovalController> | null>(null);
  const getApprovals = () => {
    if (!approvals.current) approvals.current = createApprovalController({ getBalanceCents: () => balanceRef.current, transfer, setFrozen });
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
  const approveAction = (id: string) => {
    const result = getApprovals().approve(id);
    syncApproval();
    return result;
  };
  const rejectAction = (id: string) => {
    const result = getApprovals().reject(id);
    syncApproval();
    return result;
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
  return <BankContext.Provider value={{ balanceCents, transactions, hidden, setHidden, frozen, setFrozen, transfer, savingsGoal, updateSavingsGoal, notifications, markNotificationsRead, pendingAction, lastActionResult, proposeAction, approveAction, rejectAction, recentTransfers: transferLogRef.current }}>{children}</BankContext.Provider>;
}

export function useBank() {
  const value = useContext(BankContext);
  if (!value) throw new Error('useBank must be used inside BankProvider');
  return value;
}
