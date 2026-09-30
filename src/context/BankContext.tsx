import React, { createContext, useContext, useRef, useState } from 'react';
import type { TransferPayload } from '../lib/banking';

export type Transaction = { id: string; name: string; category: string; date: string; cents: number; icon: 'bag-handle-outline' | 'arrow-down-outline' | 'arrow-up-outline' | 'cafe-outline' | 'train-outline'; color: string; background: string };
const initialTransactions: Transaction[] = [
  { id: '1', name: 'Salary credit', category: 'Income', date: 'Today, 9:41 AM', cents: 650000, icon: 'arrow-down-outline', color: '#28886a', background: '#eaf5ef' },
  { id: '2', name: 'The Daily Coffee', category: 'Food & drinks', date: 'Today, 8:30 AM', cents: -650, icon: 'cafe-outline', color: '#a8744c', background: '#faf0e5' },
  { id: '3', name: 'Uniqlo', category: 'Shopping', date: 'Yesterday, 6:24 PM', cents: -7990, icon: 'bag-handle-outline', color: '#8b6bac', background: '#f0eaf6' },
  { id: '4', name: 'SimplyGo', category: 'Transport', date: 'Yesterday, 9:15 AM', cents: -212, icon: 'train-outline', color: '#5a80aa', background: '#eaf0f8' },
];

type BankState = {
  balanceCents: number; transactions: Transaction[]; hidden: boolean; setHidden: (value: boolean) => void;
  frozen: boolean; setFrozen: (value: boolean) => void; transfer: (value: TransferPayload) => boolean;
};
const BankContext = createContext<BankState | null>(null);

export function BankProvider({ children }: { children: React.ReactNode }) {
  const [balanceCents, setBalance] = useState(8000000);
  const balanceRef = useRef(8000000);
  const sequence = useRef(0);
  const [transactions, setTransactions] = useState(initialTransactions);
  const [hidden, setHidden] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const transfer = (value: TransferPayload) => {
    if (!Number.isSafeInteger(value.amountCents) || value.amountCents <= 0 || value.amountCents > balanceRef.current) return false;
    balanceRef.current -= value.amountCents;
    setBalance(balanceRef.current);
    const id = ++sequence.current;
    setTransactions(previous => [{ id: `transfer-${id}`, name: value.recipient, category: value.note || 'Bank transfer', date: 'Just now', cents: -value.amountCents, icon: 'arrow-up-outline', color: '#e52032', background: '#fff0f1' }, ...previous]);
    return true;
  };
  return <BankContext.Provider value={{ balanceCents, transactions, hidden, setHidden, frozen, setFrozen, transfer }}>{children}</BankContext.Provider>;
}

export function useBank() {
  const value = useContext(BankContext);
  if (!value) throw new Error('useBank must be used inside BankProvider');
  return value;
}
