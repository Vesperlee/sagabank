# Architecture

digibank is a single Expo (SDK 57) / React Native codebase that runs as a web app
and as an Android/iOS app. The same project also contains the backend: Expo Router
**API routes** (`src/app/api/**/*+api.ts`), deployed to EAS Hosting together with the web build.

```
┌──────────────────────── Client (web / Android / iOS) ─────────────────────────┐
│  src/app/            Expo Router screens (/, /activity, /cards, /login)        │
│  src/components/     BankApp + modals (Transfer, Recurring, Chat, Approval…)   │
│  src/context/        Auth, Bank (ledger), Chat, Biometric providers            │
│  src/lib/            Shared logic: validation, approval, protocol, security    │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │ fetch(apiUrl('/api/...'))   (EXPO_PUBLIC_API_BASE_URL on native)
┌───────────────▼──────────────── Server (Expo API routes) ──────────────────────┐
│  /api/chat           planner LLM + independent validator LLM  (src/server/chat.ts)
│  /api/auth/*         password / fingerprint login, sessions   (src/server/auth/)
│  /api/biometric/*    device-key enrollment                     (src/server/biometric/)
│  /api/gateway/*      challenge → signed execute → receipt → redeem
│  /api/market/*       simulated US stocks: snapshot + signed quotes  (src/server/market/)
│  /api/trtc-session   live speech (Tencent TRTC)   /api/tts   spoken replies (Deepgram)
└───────┬──────────────────────┬──────────────────────────┬──────────────────────┘
        │                      │                          │
   NanoGPT API           Upstash Redis              Tencent Cloud
   (DeepSeek planner,     (device keys, challenges,  (ASR / TTS)
    and reviewer)         receipts, audit log)
```

## Provider tree

`src/app/_layout.tsx` wraps every screen in this order:

```
SafeAreaProvider
└─ AuthProvider          session status, login / logout           (src/context/AuthContext.tsx)
   └─ AuthGate           redirects to /login or / based on status
      └─ BankProvider    balance, transactions, card, goal, approvals, ledger (BankContext.tsx)
         └─ ChatProvider conversation that survives navigation   (ChatContext.tsx)
            └─ BiometricProvider  device signer + gateway calls   (BiometricContext.tsx)
               └─ <Stack/>  screens
```

`/`, `/activity` and `/cards` all render `BankApp`, which switches its view based on
the route. `/login` renders `LoginScreen`.

## Where state lives

| State | Location | Survives restart? |
|---|---|---|
| Balance, transactions, card frozen, savings goal, notifications, recurring transfers, stock holdings | `BankProvider` (React state in the client) | No: resets to demo data (holdings reset with the cash, so a restart can't keep both) |
| Pending approval request | `createApprovalController` (`src/lib/approval.ts`) inside `BankProvider` | No |
| Chat history | `ChatProvider` | No |
| Session token | `localStorage` on web (see [known issues](known-issues.md) for native) | Web only |
| Users, sessions, login challenges | Upstash Redis when configured, else server memory (`src/server/auth/`) | Yes (Redis) |
| Login rate limits, per-route request limits | Server memory, per instance | No |
| Device public keys, challenges, receipts, audit log | Upstash Redis when configured, else JSON file + memory (`src/server/biometric/`) | Yes (Redis) |
| Conversation audit trail (critical actions, blocked inputs, approval decisions) | Upstash Redis `dcta:conversation-audit` when configured, else `.data/conversation-audit.jsonl` (`src/server/conversationAudit.ts`) | Yes |

> The ledger is deliberately client-side in this prototype. The server enforces the
> signature and the single-use receipt, but a modified client could still edit its own
> memory. A real bank must keep the ledger on the server.

## Main flows

**Manual transfer** (`TransferModal` / `RecurringTransferModal`)
1. The form is validated with `validateTransfer` / `validateRecurringTransfer`.
2. The user reviews the details, then `BiometricChallengeModal` gets a gateway receipt (see below).
3. `commitWithReceipt(receipt, draft)` redeems the receipt with the server and applies the change.

**Chat-initiated action** (`ChatModal`)
1. The client posts the conversation plus demo context to `/api/chat`.
2. The server sanitises the text, checks scope, calls the planner LLM, validates its tool call,
   and for a *critical* action runs the independent validator.
3. The client receives `{ reply, action?, validation? }`. A critical action is only
   *proposed* (`proposeAction`); the user approves it in `ActionApprovalModal`, which
   runs the same biometric → receipt → ledger path.

Both flows are described in detail in [critical-actions.md](critical-actions.md).

**Voice**
- *Dictation*: `VoiceInputButton` records audio (`voiceCapture` / `webVoiceRecorder`) and
  uploads it to `/api/transcribe` (Tencent ASR). The transcript lands in the text box for
  the user to review before sending.
- *Live speech*: `useTencentLiveSpeech` gets short-lived credentials from `/api/trtc-sig` and
  streams to Tencent's real-time ASR. Replies can be spoken with `/api/tts`.

## Deployment

- **Web + API**: pushing to `main` runs `.github/workflows/deploy.yml`, which runs
  typecheck → lint → tests → `expo export` → `eas deploy --prod`. A failing check blocks the deploy.
- **Android APK**: `scripts/build-local-apk.ps1` (local) or `npm run build:apk` (EAS cloud).
  The APK calls the hosted API, so `EXPO_PUBLIC_API_BASE_URL` must be set when it is built.
- `validator-service/` is an older standalone Express version of the validator. The app
  now runs the validator inside `/api/chat` and does not call this service.
