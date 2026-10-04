// ── TEMP: Live-test validator integration ──
// This entire file is temporary. When the validator is wired server-side
// with a permanent API key, delete this file and remove all references
// (search for "TEMP_VALIDATOR" across the codebase).
//
// Provides:
// - useValidatorKey() — React context hook for the user-provided NanoGPT key
// - callValidator() — calls the validator service /validate endpoint
// - ValidatorVerdict type — the verdict shapes returned by the validator

import React, { createContext, useContext, useState } from 'react';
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

// ── TEMP_VALIDATOR: health check + auto-start ──
// Checks if the validator service is reachable on /health.
// Returns true if the service is up, false otherwise.
async function isValidatorUp(): Promise<boolean> {
  try {
    const res = await fetch(`${VALIDATOR_URL}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Attempts to start the validator service by calling the /health endpoint
// a few times with delays, giving it time to boot up if something is
// spinning it up in the background.
// In a local dev environment, this relies on the dev:all script having
// started the validator alongside the webapp.  In production, the
// validator should already be running.
async function waitForValidator(maxAttempts = 5): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    if (await isValidatorUp()) return true;
    // Wait 1s between attempts (progressive: 1s, 2s, 3s...)
    await new Promise(resolve => setTimeout(resolve, 1000 * (i + 1)));
  }
  return false;
}

// ── TEMP_VALIDATOR: call the validator service ──
// Sends the transcript + planner draft + user-provided key to the
// validator's POST /validate endpoint and returns the verdict.
// If the validator is unreachable, it retries a few times before
// returning a freeze_discrepancy (validator_unavailable).
export async function callValidator(
  transcript: string,
  action: AgentAction,
  apiKey: string,
): Promise<ValidatorResult> {
  // Convert webapp AgentAction to the shape the validator expects
  const draft = actionToValidatorDraft(action);

  // Pre-flight: check if the validator service is up
  const up = await isValidatorUp();
  if (!up) {
    // Try waiting for it to come up (maybe it's still booting)
    const recovered = await waitForValidator(3);
    if (!recovered) {
      return {
        verdict: 'freeze_discrepancy',
        freezeReason: 'validator_unavailable: The validator service is not running. Start it with "npm run validator" or "npm run dev:all".',
      };
    }
  }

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
