# Critical-action pipeline

A **critical action** changes money or card state:

| Type | Payload |
|---|---|
| `prepare_transfer` | `{ recipient, account, amountCents, note }` |
| `prepare_recurring_transfer` | transfer fields + `recurrence` (`weekly` / `biweekly` / `monthly`) + `nextDate` (`YYYY-MM-DD`) |
| `prepare_card_change` | `{ frozen: boolean }` |
| `reset_demo` | none (gateway-only; resets the demo account) |

The list lives in `CRITICAL_ACTION_TYPES` (`src/lib/validatorRouting.ts`) and in the
`GatewayDraft` union (`src/lib/biometric/protocol.ts`). **Adding a new critical action
means updating every layer below**, as well as `isAgentAction`, `isGatewayDraft`,
`createApprovalController` and `commitWithReceipt`.

Non-critical tools (`open_page`, `update_savings_goal`, `summarize_notifications`) skip
the validator, the approval screen and the biometric gateway.

## Stage 1: Chat server (`/api/chat`, `src/server/chat.ts`)

Applies only when the action starts in chat. Each step can end the request:

1. **Request validation** (`isChatInput`): strict shape, alternating user/assistant roles, at most
   19 messages, 2,000 characters per user message, 24,000 characters in total.
2. **Input sanitisation** (`src/lib/security/inputSanitizer.ts`): Unicode NFKC normalisation, invisible
   and control characters stripped, known prompt-injection patterns flagged. Flagged input
   gets a fixed refusal and never reaches the LLM.
3. **Scope check** (`src/lib/security/scopeEnforcer.ts`): keyword classifier; non-banking input
   gets a fixed refusal. If the assistant's previous message asked a question, it's classified
   together with the reply, so short answers like "25" stay in scope.
4. **Deterministic commands** (`resolveChatCommand`, `src/lib/chatCommands.ts`): common requests
   (open a page, unfreeze, summarise notifications) are answered without calling the LLM.
5. **Planner LLM**: NanoGPT `z-ai/glm-5.3:thinking` with strict function tools (`AGENT_TOOLS`).
   The newest user message is wrapped in `<user_input>` delimiters (instruction isolation), and the
   current demo data, including today's date in Singapore, is appended after it. The system prompt
   stays static so it can be cached.
6. **Output validation** (`getReply` → `interpretCall`): exactly one tool call with exact keys,
   re-validated with `validateTransfer` / `validateRecurringTransfer` / zod schemas
   (`src/lib/security/outputValidator.ts`). Anything malformed becomes a 502, never a guess.
7. **Independent validator** (critical actions only, `runValidator`):
   - `checkAbnormalTransfer` (`src/server/validatorCompare.ts`): no LLM. A transfer over 50 %
     of the balance is **denied**. Three or more transfers in 10 minutes **freezes** the request
     (only applied to regular transfers, see [known issues](known-issues.md)).
   - `reviewPlannerDraft` (`src/server/validatorInterpret.ts`): a second GLM call that reads the
     whole conversation plus the planner's draft (and the same date the planner got) and returns the
     corrected draft as strict JSON. Ambiguous, incomplete or multi-action requests come back as `no_action`.
   - `runValidator` (`src/server/chat.ts`) checks that result. A different intent or extra fields get a
     clarifying question (`freeze_ambiguity`); injection gives `freeze_discrepancy`; an amount over the
     balance, or failing `checkAbnormalTransfer`, gives `deny` or a freeze. Otherwise it passes, with
     outcome `verified` (unchanged) or `corrected`, and the **reviewed** action is what reaches the UI.
     If the review can't run, the result is `validator_unavailable`, treated as a freeze.
   - Anything except `pass` returns an explanation and **no action**.

The response is `{ reply, action, validation }`. The server never executes anything.

## Stage 2: Proposal (`src/lib/approval.ts`)

`BankApp.handleAgentAction` calls `proposeAction(action)`. `createApprovalController.propose`:
- re-checks the action with `isAgentAction` and re-validates the amount against the current balance;
- freezes the object and stores it as the single pending request (a newer one replaces it);
- gives it a 5-minute lifetime (`APPROVAL_LIFETIME_MS`).

Nothing has changed yet. Chat text such as "yes, approve" cannot approve it; only the
approval screen can.

## Stage 3: Human approval + biometric signature

`ActionApprovalModal` shows the exact request. On **Approve**, `BiometricChallengeModal` calls
`BiometricContext.authenticate(label, draft)`:

```
device                                    server (src/server/biometric/gateway.ts)
──────                                    ──────
enroll(publicKey) ───────────────────────► store key (userId, deviceId, keyVersion)
challenge(draft) ────────────────────────► challenge = sha256(canonicalJson({v, purpose,
                                            userId, deviceId, draft, nonce, expiresAt}))
                  ◄──────────────────────── challengeId, challenge   (TTL 2 min)
biometric prompt → sign(challenge)
execute(challengeId, draft, signature) ──► take challenge (single use), check device,
                                            expiry, draft hash, key version, signature
                  ◄──────────────────────── receipt { receiptId, draftHash, … } (TTL 60 s)
```

- The challenge is bound to the **exact draft**: changing one cent after signing gives `draft_mismatch`.
- Challenges and receipts are consumed atomically (`GETDEL` in Redis), so each can be used once.
- Signers implement `BiometricSigner` (`src/lib/biometric/signer.ts`): `keystore` (Android
  Keystore, **not implemented yet**), `mock` (WebCrypto software key, only accepted when
  the server sets `DEMO_MOCK_BIOMETRIC=true`), and `simulated` (tests only).
- Every gateway step writes an audit entry (`src/server/biometric/audit.ts`). The audit log stores no
  keys, signatures or account numbers.

## Stage 4: Ledger commit (`BankContext.commitWithReceipt`)

`commitWithReceipt` is **the only function that changes balance, history or card state**
(enforced by `tests/ledgerBoundary.test.ts`). It:

1. rejects a missing or expired receipt, or an invalid draft;
2. re-validates the transfer against the current balance;
3. calls `/api/gateway/redeem`: the server confirms the receipt is genuine, unused, unexpired
   and was issued for this draft hash;
4. re-checks the balance again (it may have changed while waiting), then applies the change.

Only these components may call `useLedger()`: `ActionApprovalModal`, `TransferModal`,
`RecurringTransferModal`, and `BankApp` (for reset).
