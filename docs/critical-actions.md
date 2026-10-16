# Critical-action pipeline

A **critical action** changes money or card state:

| Type | Payload |
|---|---|
| `prepare_transfer` | `{ recipient, account, amountCents, note }` |
| `prepare_recurring_transfer` | transfer fields + `recurrence` (`weekly` / `biweekly` / `monthly`) + `nextDate` (`YYYY-MM-DD`) |
| `prepare_card_change` | `{ frozen: boolean }` |
| `prepare_stock_order` | `{ side, symbol, shareUnits, priceUsdCents, fxRateMicros, quoteExpiresAt, quote }`: a buy or sell at a server-signed price (see below) |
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
3. **Scope check** (`src/lib/security/scopeEnforcer.ts`): keyword classifier with English and Chinese
   (simplified and traditional) banking keywords, including spending, expense and statement words
   (spend, expenses, 开销, 消费, 话费, 总结…); non-banking input gets a fixed refusal, in Chinese when
   the message is in Chinese (`OUT_OF_SCOPE_MESSAGE_ZH`, traditional `_ZH_HANT`). If the
   assistant's previous message asked a question (`?` or `？`), it's classified together with the reply,
   so short answers like "25" stay in scope. A bare yes/no ("yes", "是的", "取消") answering the assistant
   is in scope too; it can never approve anything.
4. **Deterministic commands** (`resolveChatCommand`, `src/lib/chatCommands.ts`): common requests
   (open a page, unfreeze, summarise notifications) are answered without calling the LLM.
5. **Planner LLM**: NanoGPT `deepseek/deepseek-v4.1-flash` with strict function tools (`AGENT_TOOLS`).
   The newest user message is wrapped in `<user_input>` delimiters (instruction isolation), and the
   current demo data, including today's date in Singapore, is appended after it, together with a reply-language
   note (English, Simplified or Traditional Chinese) the server picks from the newest message. The system prompt
   stays static so it can be cached. If a provider call (planner or validator) has not answered after 5 s,
   an identical backup request is sent and the first answer wins (`src/server/providerFetch.ts`), within the 45 s
   overall limit.
6. **Output validation** (`getReply` → `interpretCall`): exactly one tool call with exact keys,
   re-validated with `validateTransfer` / `validateRecurringTransfer` / zod schemas
   (`src/lib/security/outputValidator.ts`). Anything malformed becomes a 502, never a guess.
7. **Independent validator** (critical actions only, `runValidator`):
   - `checkAbnormalTransfer` (`src/server/validatorCompare.ts`): no LLM. A transfer over 50 %
     of the balance is **denied**. Three or more transfers in 10 minutes **freezes** the request
     (only applied to regular transfers, see [known issues](known-issues.md)).
   - `reviewPlannerDraft` (`src/server/validatorInterpret.ts`): a second DeepSeek V4.1 Flash call that reads the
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
- **Web face check (demo):** in a browser the Face ID window first turns on the webcam (`src/lib/biometric/webCamera.ts`). Once a live camera stream is granted, it shows a 5-second "scanning" preview (`WEB_FACE_SCAN_MS`, for show only), then the request is signed and the camera is switched off when signing ends or the window closes. It is a presence check only: no face recognition, and no frames are captured, stored or sent. A blocked or missing camera signs nothing. On a phone, the system Face ID / fingerprint prompt is used instead, and it fails closed.
- Signers implement `BiometricSigner` (`src/lib/biometric/signer.ts`): `keystore` (Android
  Keystore, **not implemented yet**), `mock` (WebCrypto software key, only accepted when
  the server sets `DEMO_MOCK_BIOMETRIC=true`), and `simulated` (tests only).
- Every gateway step writes an audit entry (`src/server/biometric/audit.ts`). The audit log stores no
  keys, signatures or account numbers.

## Conversation audit trail (`src/server/conversationAudit.ts`)

Every critical-action request (transfer, recurring transfer, card change, stock order) and
every blocked input is saved by `/api/chat` with a random `auditId`, which is returned with
the draft. The approval screen sends the user's decision back under the same `auditId`
(`POST /api/conversation-audit`), so one id gives the whole story:

| Entry | Saved when | Contents |
|---|---|---|
| `critical_action` | the planner calls a critical tool | timestamp, sessionId, userId, text or voice, raw text / transcript, the planner's tool call (JSON draft), validator verdict, outcome and field checks (planner draft vs the reviewer's reading), the reviewer's reading, final draft, result (`awaiting_approval`, `refused`, `already_applied`, `rejected_by_checks`, `invalid_planner_output`, `timed_out`) and the reply shown |
| `blocked_input` | stage 1 (sanitiser) or scope enforcement refuses the input | raw text, layer, reason, matched patterns |
| `approval_decision` | the user approves, rejects or lets the draft expire | decision and the ledger result (`completed`, `failed`, `expired`, `rejected`) |

- Storage: the Upstash list `dcta:conversation-audit` (newest first, capped at 1000 entries),
  or `.data/conversation-audit.jsonl` (`CONVERSATION_AUDIT_PATH`) when Redis is not configured.
- Every string goes through `redactSensitive`, so account and card numbers and key-like strings
  are masked. Amounts (numbers, in cents) are kept. Signed stock quotes, signatures, tokens and
  keys are dropped. No audio is stored, only the transcript.
- Auditing never decides anything: a failed write logs `conversation_audit_write_failed` and
  chat and approval carry on unchanged.
- Read one trail with `npm run audit:trail -- <auditId>`. It warns if a decision was recorded by a
  different user than the one who made the request.
- On the web site, **Settings → (Admin show logs)** (`src/components/AuditLogModal.tsx`) lists the
  signed-in user's recent entries (`GET /api/conversation-audit`), one card per auditId with the
  planner draft, validator field checks, result and decision, plus the raw JSON. It is a reviewer
  convenience for judging and is not part of the product.

## Stage 4: Ledger commit (`BankContext.commitWithReceipt`)

`commitWithReceipt` is **the only function that changes balance, history or card state**
(enforced by `tests/ledgerBoundary.test.ts`). It:

1. rejects a missing or expired receipt, or an invalid draft;
2. re-validates the transfer against the current balance;
3. calls `/api/gateway/redeem`: the server confirms the receipt is genuine, unused, unexpired
   and was issued for this draft hash;
4. re-checks the balance again (it may have changed while waiting), then applies the change.

Only these components may call `useLedger()`: `ActionApprovalModal`, `TransferModal`,
`RecurringTransferModal`, `InvestModal`, and `BankApp` (for reset).

## Stock orders: what's different

Stock orders follow the same four stages, with one addition: **the price is fixed by the server**.

- **Signed quote.** `/api/market/quote` (or the chat planner) issues a quote with the symbol, USD price,
  USD/SGD rate and a 2-minute expiry, signed with HMAC-SHA256 using `QUOTE_SIGNING_SECRET`
  (`src/server/market/quotes.ts`). The order carries the token plus the same values for display.
- **Checked twice by the gateway.** The `checkDraft` hook in `createBiometricGateway` runs
  `checkStockOrder` before issuing the Face ID challenge and again at redeem. The token must be genuine
  and match the order's symbol, price and rate. The quote must be unexpired (at redeem, up to the receipt
  lifetime later), and the US market must be open (`src/server/market/hours.ts`). Failures are
  `quote_invalid`, `quote_expired` or `market_closed`, and the ledger changes nothing.
- **Sizing.** "SGD 200 of MRLN" becomes whole 1/10,000-share units, rounded down so the cost never exceeds
  the amount entered (`src/lib/market.ts`, exact BigInt maths). The reviewer may re-size an order at the
  *same* signed price, but may not switch it to another stock.
- **Limits.** Buys can't exceed the balance and are subject to the same 50% denial and frequency freeze as
  transfers. Sells can't exceed holdings; the ledger, approval controller and chat each check this.
- **Market hours.** The demo market is open 24/7 by default, so orders can be tried at any time.
  With `MARKET_HOURS=nyse` on the server it follows real NYSE hours: orders are refused with the
  reopening time in New York and Singapore time. NYSE holidays are listed through 2027; early 1 pm
  closes are treated as full days.
