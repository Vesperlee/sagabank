// ── TEMP: Live-test validator integration ──
// This entire file is temporary. When the validator is wired server-side
// with a permanent API key, delete this file and remove all references
// (search for "TEMP_VALIDATOR" across the codebase).
//
// Provides:
// - useValidatorKey() — React context hook for the user-provided NanoGPT key
// - callValidator() — calls the validator service /validate endpoint
// - ValidatorVerdict type — the verdict shapes returned by the validator

import React, { createContext, useContext, useRef, useState } from 'react';
import type { AgentAction } from './agent';

// ── TEMP_VALIDATOR: env var for the validator service URL ──
// In .env.local: EXPO_PUBLIC_VALIDATOR_URL=http://localhost:3100
const VALIDATOR_URL = process.env.EXPO_PUBLIC_VALIDATOR_URL ?? 'http://localhost:3100';

export type ValidatorVerdict = 'pass' | 'freeze_ambiguity' | 'freeze_discrepancy';

export type ValidatorResult = {
  verdict: ValidatorVerdict;
  freezeReason?: string;
  clarifyingQuestion?: string;
  field_checks?: { field: string; match: boolean; plannerValue: unknown; validatorValue: unknown }[];
};

// ── TEMP_VALIDATOR: key context ──
type ValidatorKeyState = {
  key: string | null;
  setKey: (key: string | null) => void;
};

const ValidatorKeyContext = createContext<ValidatorKeyState | null>(null);

export function ValidatorKeyProvider({ children }: { children: React.ReactNode }) {
  const [key, setKey] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  // Keep ref in sync for use in non-render closures
  keyRef.current = key;
  return (
    <ValidatorKeyContext.Provider value={{ key, setKey }}>
      {children}
    </ValidatorKeyContext.Provider>
  );
}

export function useValidatorKey() {
  const value = useContext(ValidatorKeyContext);
  if (!value) throw new Error('useValidatorKey must be used inside ValidatorKeyProvider');
  return value;
}

// ── TEMP_VALIDATOR: call the validator service ──
// Sends the transcript + planner draft + user-provided key to the
// validator's POST /validate endpoint and returns the verdict.
export async function callValidator(
  transcript: string,
  action: AgentAction,
  apiKey: string,
): Promise<ValidatorResult> {
  // Convert webapp AgentAction to the shape the validator expects
  const draft = actionToValidatorDraft(action);

  const response = await fetch(`${VALIDATOR_URL}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript, plannerDraft: draft, validatorApiKey: apiKey }),
  });

  if (!response.ok) {
    // If the validator itself rejects (400 etc.), treat as freeze
    return {
      verdict: 'freeze_discrepancy',
      freezeReason: `validator_unavailable: Validator returned HTTP ${response.status}`,
    };
  }

  const data = await response.json() as ValidatorResult;
  return data;
}

/** Convert the webapp's AgentAction to the validator's expected draft shape. */
function actionToValidatorDraft(action: AgentAction): Record<string, unknown> {
  switch (action.type) {
    case 'prepare_transfer':
      return {
        type: 'prepare_transfer',
        transfer: {
          recipient: action.transfer.recipient,
          account: action.transfer.account,
          amountCents: action.transfer.amountCents,
          note: action.transfer.note,
        },
      };
    case 'prepare_card_change':
      return { type: 'prepare_card_change', frozen: action.frozen };
    case 'update_savings_goal':
      return {
        type: 'update_savings_goal',
        goal: { name: action.goal.name, targetCents: action.goal.targetCents },
      };
    case 'open_page':
      return { type: 'open_page', page: action.page };
    default:
      return { type: 'no_action' };
  }
}
