import React, { createContext, useContext, useRef, useState } from 'react';
import { useBank } from './BankContext';
import type { ActionResult } from '../lib/approval';

export type ChatMessage = {
  id: number;
  role: 'assistant' | 'user';
  text: string;
  failed?: boolean;
  approvalId?: string;
  outcome?: string;
};

export const welcome: ChatMessage = {
  id: 0,
  role: 'assistant',
  text: 'Hi Clara! I can answer questions, open menus, and prepare a transfer or card change. Critical actions need your approval on a separate screen.',
};

type ChatState = {
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  accessCode: string;
  setAccessCode: (value: string) => void;
  nextId: () => number;
};

const ChatContext = createContext<ChatState | null>(null);

/** Keep the conversation when an agent action navigates to another screen. */
export function ChatProvider({ children }: { children: React.ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[]>([welcome]);
  const [accessCode, setAccessCode] = useState('');
  const sequence = useRef(1);
  const { lastActionResult } = useBank();
  const [recordedResult, setRecordedResult] = useState<ActionResult | null>(null);

  // Store each result once so later actions cannot erase earlier chat outcomes.
  if (lastActionResult && lastActionResult !== recordedResult) {
    setRecordedResult(lastActionResult);
    setMessages(current => current.map(message => message.approvalId === lastActionResult.id
      ? { ...message, outcome: lastActionResult.message }
      : message));
  }

  return <ChatContext.Provider value={{ messages, setMessages, accessCode, setAccessCode, nextId: () => sequence.current++ }}>{children}</ChatContext.Provider>;
}

export function useChat() {
  const value = useContext(ChatContext);
  if (!value) throw new Error('useChat must be used inside ChatProvider');
  return value;
}
