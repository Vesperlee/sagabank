# HTTP API reference

All routes are Expo Router API routes under `src/app/api/`. Each route file re-exports a
handler from `src/server/`. Unless noted, responses are JSON with `Cache-Control: no-store`.

**Sessions.** Every route except login, `biometric-challenge`, `biometric-login`, `verify-session`,
`logout` and `GET /api/biometric/config` requires the `X-Session-Token` header from a login.
Without a valid session, the route answers `401`; if the session store is unreachable, it answers `503`.
The shared check is `authenticateRequest` in `src/server/auth/http.ts`. On the client,
`src/lib/auth/sessionToken.ts` adds the header, and any `401` logs the user out.

## Chat

### `POST /api/chat` (`src/server/chat.ts`, `createChatHandler`)

Request (`Content-Type: application/json`):

```ts
{
  messages: { role: 'user' | 'assistant'; content: string }[]; // starts and ends with 'user', alternating, ≤ 19
  balanceCents: number;            // safe integer ≥ 0
  frozen?: boolean;                // current card state
  savingsGoal?: SavingsGoal;       // see src/lib/demoData.ts
  notifications?: BankNotification[];
  recentTransfers?: { amountCents: number; timestamp: number }[]; // for the frequency check
  transactions?: { name: string; category: string; date: string; cents: number }[]; // newest Home / Activity rows (max 30), for "what are my recent transactions?"
  inputMode?: 'text' | 'voice';    // 'voice' for a live speech transcript (audit trail only)
}
```

Response `200`:

```ts
{
  reply: string;
  action?: AgentAction;            // src/lib/agent.ts: open_page | update_savings_goal | prepare_*
  validation?: ValidatorResult;    // present when a critical action went through the validator
  category?: 'out_of_scope' | 'flagged';
  auditId?: string;                // set when the request was saved to the conversation audit trail
}
```

If the validator does not pass, `action` is left out and `reply` explains why
(`validation.verdict` is `freeze_ambiguity`, `freeze_discrepancy` or `deny`).

| Status | Meaning |
|---|---|
| 400 | Invalid body shape |
| 403 | `Origin` header is neither `APP_ORIGIN`, the request's own host, nor `*.expo.app`. Requests without an `Origin` header (native apps) are allowed |
| 405 / 415 | Not POST / not JSON |
| 413 | Conversation too long |
| 429 | More than 30 requests per minute or 3 concurrent requests (per server process) |
| 502 | Provider error, or the LLM output failed validation |
| 503 | `NANOGPT_API_KEY` missing or rejected, or no model access |
| 504 | Provider took longer than 45 s |

## Authentication (`src/server/auth/http.ts`)

| Route | Body | Success |
|---|---|---|
| `POST /api/auth/login` | `{ userId, password }` | `{ ok: true, token, userId, displayName, expiresAt }` |
| `POST /api/auth/biometric-challenge` | `{}` | `{ ok: true, challenge, expiresAt }` |
| `POST /api/auth/biometric-login` | `{ userId, challenge, signature, algorithm }` | same as login |
| `POST /api/auth/enroll-biometric` | session + `{ publicKey, algorithm }` (enrolls the session's user) | `{ ok: true }` |
| `GET /api/auth/verify-session` | header `X-Session-Token` | `{ ok: true, userId, displayName }` |
| `POST /api/auth/logout` | header `X-Session-Token` | `{ ok: true }` |

Failures are `{ ok: false, reason, retryAfterMs? }`. `reason` is one of `invalid_request`,
`user_not_found`, `wrong_password`, `rate_limited` (429), `biometric_not_enrolled` (404),
`biometric_verification_failed`, `session_invalid`, `session_expired`.
Login challenges are stored server-side and accepted once, within 60 s.
Users, sessions and login challenges use Upstash Redis when it's configured (`src/server/auth/redisStores.ts`), otherwise memory.
Sessions last 30 minutes. After 5 failed attempts, each further failure locks the user ID
with an exponential backoff (30 s, 60 s, … up to 15 min).
The demo user `demo-user` is seeded on first use.

`algorithm` is `ecdsa-p256-sha256` or `rsa-pkcs1-sha256`. Public keys are base64 SPKI DER,
and signatures are base64 over the UTF-8 challenge.

## Biometric transaction gateway (`src/server/biometric/http.ts`)

Types are in `src/lib/biometric/protocol.ts`. The flow is explained in
[critical-actions.md](critical-actions.md#stage-3-human-approval--biometric-signature).

| Route | Body | Success |
|---|---|---|
| `GET /api/biometric/config` | none | `{ mockBiometric: boolean }` |
| `POST /api/biometric/enroll` | `EnrollRequest { userId, deviceId, publicKey, algorithm, signerKind }` | `{ ok: true, keyVersion }` |
| `POST /api/biometric/revoke` | `{ userId, deviceId }` | `{ ok: true }` |
| `POST /api/gateway/challenge` | `ChallengeRequest { userId, deviceId, draft }` | `{ ok: true, challengeId, challenge, expiresAt, draftHash }` |
| `POST /api/gateway/execute` | `ExecuteRequest { challengeId, userId, deviceId, draft, signature }` | `{ ok: true, receipt: GatewayReceipt }` |
| `POST /api/gateway/redeem` | `RedeemRequest { receiptId, userId, deviceId, draft }` | `{ ok: true }` |

All POST routes need a session, and the body's `userId` must be the session's user:
otherwise they return `401 unauthenticated` or `403 session_user_mismatch`.

Failures are `{ ok: false, reason: GatewayFailure }`. Status codes:
`400` for `invalid_request` / `invalid_draft` / `invalid_public_key`, `503` for `store_unavailable`,
`500` for `internal_error`, and `403` for everything else (`signature_invalid`, `draft_mismatch`,
`challenge_expired`, `receipt_already_used`, …). Identifiers must match `^[A-Za-z0-9_-]{1,64}$`.

## Market (simulated US stocks)

Both routes need a session. The market lists 10 fictional companies (`src/server/market/simulated.ts`);
prices are deterministic, move only while the market is open (24/7 by default; real US trading hours with
`MARKET_HOURS=nyse`), and the USD/SGD rate is a demo rate.

### `GET /api/market/stocks` (`src/server/market/http.ts`)
Returns `{ ok: true, status, fxRateMicros, simulated: true, stocks }`:
- `status` is `{ open: true, closesAt }` or `{ open: false, opensAt, message }`; the message gives the
  reopening time in New York and Singapore time;
- each stock has `symbol`, `name`, `sector`, `priceUsdCents`, `changeBps` (since the session opened) and a
  12-point `sparkline`.

### `POST /api/market/quote`
`{ symbol }` → `{ ok: true, quote: { symbol, priceUsdCents, fxRateMicros, issuedAt, expiresAt, token } }`.
The quote is valid for 2 minutes and is what the user signs (see
[critical-actions.md](critical-actions.md#stock-orders-whats-different)). Statuses: `409 market_closed`
(with `error` giving the reopening time), `404 unknown_symbol`, `503 quote_unavailable`
(`QUOTE_SIGNING_SECRET` missing).

The biometric gateway can also refuse stock orders with `quote_invalid`, `quote_expired` or
`market_closed` (403).

## Voice

Speech is streamed through Tencent TRTC (speech-to-text) on every platform, and spoken replies come
from Deepgram. Both routes need a session.

### `POST /api/trtc-session` (`src/server/trtcSession.ts`)
`{ action: 'credentials' }` returns TRTC room credentials plus a signed voice-session `token`;
`{ action: 'start' | 'stop', token }` starts or stops transcription for that room. An expired voice
token gives `401` *without* `WWW-Authenticate: Session`, so it doesn't log the user out.
Limit: 30 requests per minute, 3 concurrent, per server process.

### `POST /api/tts` (`src/server/deepgramTts.ts`)
`{ text }` (1–1,000 characters) → spoken audio from Deepgram (`DEEPGRAM_API_KEY`, `DEEPGRAM_TTS_MODEL`).
Limit: 60 requests per minute, 2 concurrent, per server process.

### Retired: `POST /api/transcribe`, `POST /api/trtc-sig`
Both return `410` asking old clients to update.

## Conversation audit trail (`src/server/conversationAudit.ts`)

### `POST /api/conversation-audit`

Sent by the approval screen (fire and forget) to record the user's decision on a draft.
Needs `X-Session-Token`.

```ts
{ auditId: string; decision: 'approved' | 'rejected' | 'expired'; status: 'completed' | 'failed' | 'expired' | 'rejected' }
```

Response `200 { recorded: boolean }` (`false` when the store could not be written; the
decision itself is never affected). `400` for an unknown auditId format or a status that
does not fit the decision, `401` without a session.

### `GET /api/conversation-audit?limit=100`

Used by the web log viewer (Settings, "(Admin show logs)"). Needs `X-Session-Token`.
Returns only the signed-in user's own entries, newest first.

Response `200 { entries: ConversationAuditEntry[] }`. `limit` defaults to 100, at most 200.
`401` without a session, `503` when the audit store cannot be read.

## Server environment variables

| Variable | Used by |
|---|---|
| `NANOGPT_API_KEY` | `/api/chat` (planner and validator) |
| `APP_ORIGIN` | Origin check for `/api/chat` and `/api/transcribe` |
| `TENCENT_SDK_APP_ID`, `TENCENT_SECRET_ID`, `TENCENT_SECRET_KEY` (or `TENCENT_CLOUD_SECRET_KEY`), `TENCENT_REGION`, `TENCENT_TTS_VOICE_TYPE` | Voice routes (`src/server/tencentSig.ts`) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `BIOMETRIC_STORE` | Gateway storage (`selectStores`) |
| `DEMO_MOCK_BIOMETRIC` | Allows the WebCrypto mock signer |
| `QUOTE_SIGNING_SECRET` | Signs stock quotes (≥ 32 random characters). Without it, quotes and stock orders are refused |
| `BIOMETRIC_KEYSTORE_PATH`, `BIOMETRIC_AUDIT_PATH` | Local (non-Redis) gateway storage |
| `MARKET_HOURS` | Unset (default): the demo market is open 24/7. `nyse`: real NYSE hours and holidays |
| `CONVERSATION_AUDIT_PATH` | Local (non-Redis) conversation audit file (default `.data/conversation-audit.jsonl`) |

Client-side: `EXPO_PUBLIC_API_BASE_URL` (`src/lib/apiBase.ts`) is inlined at build time
and must be set for native builds. Never put a secret in an `EXPO_PUBLIC_` variable.
