# Module reference

What each source file is for. Most files also have a header comment with more detail.

## `src/app/`: routes (Expo Router)

| File | Purpose |
|---|---|
| `_layout.tsx` | Root layout: provider tree and `AuthGate` (redirects to `/login` or `/`) |
| `index.tsx`, `activity.tsx`, `cards.tsx` | Re-export `BankApp`, which renders the view for the current route |
| `login.tsx` | Re-exports `LoginScreen` |
| `api/**/*+api.ts` | One-line re-exports of server handlers. See [api.md](api.md) |

## `src/components/`: UI

| File | Purpose |
|---|---|
| `BankApp.tsx` | Main shell: overview, activity, cards, navigation, info dialogs, settings. Hosts every modal and turns chat actions into navigation or `proposeAction` (`handleAgentAction`) |
| `LoginScreen.tsx` | Password and fingerprint login |
| `TransferModal.tsx` | One-off transfer: form → review → biometric → `commitWithReceipt` → receipt |
| `RecurringTransferModal.tsx` | Same flow for weekly / biweekly / monthly transfers, plus a list of existing schedules with a Cancel button |
| `InvestModal.tsx` | Invest: market status, portfolio, fictional stock list, buy/sell in SGD, USD or shares with live conversion, signed-quote review with countdown, Face ID, `commitWithReceipt` |
| `ActionApprovalModal.tsx` | The separate approval screen for chat-prepared critical actions. Shows the exact request, a countdown, and Approve / Reject |
| `AuditLogModal.tsx` | Web only, Settings → "(Admin show logs)": read-only viewer of the signed-in user's conversation audit trail, grouped by auditId, for reviewers |
| `SpendingChart.tsx` | Activity page ("View all"): donut chart of money out by type with each share, amount and count (`react-native-svg`) |
| `BiometricChallengeModal.tsx` | Face ID / fingerprint step. Calls `useBiometric().authenticate(label, draft)` and returns `{ success, reason, receipt }` |
| `ChatModal.tsx` | "Ask digi" chat: sends history and demo context to `/api/chat`, renders replies, passes actions to `onAction`, and handles voice |
| `SavingsGoalModal.tsx` | Edit savings goal name and target (metadata only, no money moves) |
| `VoiceInputButton.tsx` | Record → `/api/transcribe` → put the text in the input box (uses `expo-audio` on native, `MediaRecorder` on web) |
| `LiveSpeechButton.tsx` | Button and status display for live (streaming) speech mode |

## `src/context/`: state providers

| File | Exposes | Notes |
|---|---|---|
| `AuthContext.tsx` | `useAuth()` → `status`, `userId`, `displayName`, `token`, `login`, `loginWithFingerprint`, `enrollBiometric`, `logout` | Restores a saved session on start via `/api/auth/verify-session` |
| `BankContext.tsx` | `useBank()`: read-only state, `proposeAction`, `rejectAction`, `updateSavingsGoal`, `cancelRecurringTransfer`. `useLedger()`: `commitWithReceipt`, `approveAction` | `commitWithReceipt` is the **only** function that changes balance, history or card state. `useLedger` is restricted (see `tests/ledgerBoundary.test.ts`) |
| `ChatContext.tsx` | `useChat()` → `messages`, `setMessages`, `nextId` | Keeps the conversation across navigation, and records approval outcomes onto the matching chat message |
| `BiometricContext.tsx` | `useBiometric()` → `authenticate(label, draft)`, `mode` | Picks a signer (keystore → mock → none), enrolls the device, and runs challenge → sign → execute |

## `src/lib/`: shared logic (client and server)

| File | Purpose |
|---|---|
| `market.ts` | Stock order types (`StockOrderPayload`, `Holding`), strict validators, exact BigInt conversions (share units, USD cents, SGD cents, FX micros), share parsing/formatting |
| `marketClient.ts` | `fetch` wrappers for `/api/market/stocks` and `/api/market/quote` |
| `banking.ts` | Money helpers (`parseAmountToCents`, `formatMoney`), `validateTransfer`, `validateRecurringTransfer`, recurrence types and labels |
| `agent.ts` | `AgentAction` union, `AGENT_PAGES`, `isAgentAction` (strict runtime check of every action shape) |
| `approval.ts` | `createApprovalController`: holds the single pending request; `propose` / `approve` / `reject` / `expire`. Also has `validateTransferPayload` / `validateRecurringTransferPayload` |
| `validatorRouting.ts` | Sorts replies into `out_of_scope` / `flagged` / `response` / `read_only_action` / `non_critical_action` / `critical_action`. Only the last one is validated |
| `validatorClient.tsx` | Client-side types for the `validation` field of a chat reply |
| `chatCommands.ts` | Deterministic answers for common chat requests (no LLM): navigation, unfreeze, notification summaries |
| `demoData.ts` | Savings goal, notification and chat transaction types, default data and validators (`toChatTransactions` trims the Activity list sent to chat) |
| `spending.ts` | Activity pie chart data: money out grouped by type (transfers, stocks, food and beverages, shopping, transport, entertainment, bills, other), percentages summing to 100 |
| `apiBase.ts` | `apiUrl(path)`: adds `EXPO_PUBLIC_API_BASE_URL` in front of a path (empty means same origin) |
| `auth/authClient.ts` | `fetch` wrappers for `/api/auth/*`, plus `describeAuthFailure` for user-facing messages |
| `biometric/protocol.ts` | Shared wire format: `GatewayDraft`, request/response types, `isGatewayDraft`, `canonicalJson` (stable key order for hashing) |
| `biometric/gatewayClient.ts` | `fetch` wrappers for `/api/biometric/*` and `/api/gateway/*`, plus `describeGatewayFailure` |
| `biometric/signer.ts` | `BiometricSigner` interface and `BiometricSignError` |
| `biometric/keystoreSigner.ts` | Android Keystore signer. **Stub**: always reports unavailable |
| `biometric/webCryptoMockSigner.ts` | Software ECDSA P-256 key via WebCrypto, for the browser demo (`signerKind: 'mock'`) |
| `biometricCrypto.ts` | Older challenge-response implementation. **Not imported anywhere**; superseded by `biometric/` |
| `security/` | Chat defence layers, re-exported from `security/index.ts`. See below |
| `voiceCapture.ts` | Recording state machine (idle → preparing → recording → transcribing) shared by native and web recorders |
| `webVoiceRecorder.ts` | `MediaRecorder` implementation for web |
| `useTencentLiveSpeech.ts` | Live streaming speech using Tencent real-time ASR (used by `ChatModal`) |
| `useLiveSpeech.ts` | Browser Web Speech API version of live speech. Only its types are used now (by `LiveSpeechButton`) |

### `src/lib/security/`

| File | Layer |
|---|---|
| `config.ts` | Limits (`MAX_INPUT_LENGTH`, `MAX_TRANSFER_AMOUNT_CENTS`, …), injection patterns, fixed refusal messages |
| `inputSanitizer.ts` | Layer 1: normalise text, strip invisible characters, detect injection patterns |
| `instructionIsolation.ts` | Layer 2: `<user_input>` delimiters and the isolation instruction for the system prompt |
| `outputValidator.ts` | Layer 3: zod schemas for every tool call (`validateToolCall`) and text replies |
| `scopeEnforcer.ts` | Keyword-based banking / out-of-scope classifier |
| `failClosed.ts` | `failClosed(fn)` helper: errors, timeouts and null results become a `SecurityRejection` |
| `logger.ts` | Structured JSON logs for security and validator events, with sensitive values redacted |

## `src/server/`: server-only code

| File | Purpose |
|---|---|
| `chat.ts` | `/api/chat` handler: planner tools and system prompt, tool-call interpretation, validator orchestration (reviewer for transfers, recurring transfers, card changes and stock orders), rate limit |
| `conversationAudit.ts` | Conversation audit trail for critical actions, blocked inputs and approval decisions (`dcta:conversation-audit`, or a local JSONL file), redaction, and the `/api/conversation-audit` handlers (POST decision, GET recent entries) |
| `market/hours.ts` | Demo market hours: 24/7 by default; with `MARKET_HOURS=nyse`, US hours in New York time, NYSE holidays through 2027, "closed, reopens at…" message |
| `market/simulated.ts` | The 10 fictional companies, deterministic prices, demo USD/SGD rate, market snapshot |
| `market/quotes.ts` | Signed quotes (`issueQuote`, `verifyQuote`) and `checkStockOrder`, used by the gateway before Face ID and at redeem |
| `market/orders.ts` | Sizes a requested order at a quote and checks balance / holdings (shared by planner and reviewer) |
| `market/http.ts` | `/api/market/stocks` and `/api/market/quote` handlers |
| `validatorInterpret.ts` | Independent validator LLM call (sees only the user text) and error classification |
| `validatorCompare.ts` | `checkAbnormalTransfer` (deterministic deny/freeze), `compareAndVerdict` (field-by-field comparison) |
| `validatorSchemas.ts` | `ValidatorInterpretation` / `PlannerDraft` types and the zod schemas for validator output |
| `validate.ts` | Standalone `/api/validate` handler. **No route file currently exposes it** |
| `transcribe.ts` | `/api/transcribe` handler (multipart upload → Tencent ASR) |
| `tencentAsr.ts`, `tencentTts.ts`, `tencentSig.ts` | Tencent Cloud ASR / TTS clients and request signing; `getTencentConfig` reads env |
| `auth/gateway.ts` | `AuthGateway`: password and fingerprint login, sessions, enrollment; `seedDemoUser` |
| `auth/stores.ts` | In-memory user, session and rate-limit stores; password hashing helpers |
| `auth/http.ts` | Request handlers for `/api/auth/*` |
| `biometric/gateway.ts` | `createBiometricGateway`: `enroll`, `revoke`, `issueChallenge`, `execute`, `redeem` |
| `biometric/http.ts` | Handlers for `/api/biometric/*` and `/api/gateway/*`; `selectStores` picks Redis / local / unavailable |
| `biometric/stores.ts` | Store interfaces and the memory and JSON-file implementations |
| `biometric/redisStores.ts` | Upstash Redis implementations (`dcta:` key prefix, TTLs, atomic `GETDEL`, capped audit list) |
| `biometric/upstashClient.ts` | Creates the Upstash REST client |
| `biometric/audit.ts` | Audit log interface plus memory and console/JSONL implementations |
| `biometric/simulatedSigner.ts` | Node key pair used by tests (`signerKind: 'simulated'`) |

## Other folders

| Path | Purpose |
|---|---|
| `tests/` | Node test runner suites (`npm test`); one file per area, including architecture-boundary tests |
| `scripts/` | `build-local-apk.ps1`, `verify-apk.ps1`, Upstash smoke test, `print-audit-trail.mts` (`npm run audit:trail -- <auditId>`), TTS / WebSocket test scripts |
| `validator-service/` | Older standalone Express validator (`POST /validate`). Not used by the app |
| `dist2/` | Stale committed web export. Not used by the build |
