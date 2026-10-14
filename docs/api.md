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
}
```

Response `200`:

```ts
{
  reply: string;
  action?: AgentAction;            // src/lib/agent.ts: open_page | update_savings_goal | prepare_*
  validation?: ValidatorResult;    // present when a critical action went through the validator
  category?: 'out_of_scope' | 'flagged';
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

## Voice

### `POST /api/transcribe` (`src/server/transcribe.ts`)
Multipart form with one `file` field (mp3, mp4, mpeg, mpga, m4a, wav or webm; at most 5 MB).
Returns `{ text }` (at most 2,000 characters). It uses Tencent ASR (`src/server/tencentAsr.ts`). Statuses:
`400` no file, `403` origin, `413` too large, `415` wrong type, `422` transcript too long,
`429` busy, `502` no speech / provider error, `503` Tencent not configured, `504` timeout.

### `POST /api/tts` (`src/app/api/tts+api.ts`)
`{ text }` (1–2,000 characters) → `{ audio: string[] }`, an array of base64 MP3 chunks to play in order.
Limit: 20 requests per minute per server process.

### `POST /api/trtc-sig` (`src/app/api/trtc-sig+api.ts`)
Returns 60-second Tencent real-time ASR credentials:
`{ sdkAppId, secretId, timestamp, expired, signature, voiceId }`. The secret key never leaves the server.
Limit: 10 requests per minute per server process.

## Server environment variables

| Variable | Used by |
|---|---|
| `NANOGPT_API_KEY` | `/api/chat` (planner and validator) |
| `APP_ORIGIN` | Origin check for `/api/chat` and `/api/transcribe` |
| `TENCENT_SDK_APP_ID`, `TENCENT_SECRET_ID`, `TENCENT_SECRET_KEY` (or `TENCENT_CLOUD_SECRET_KEY`), `TENCENT_REGION`, `TENCENT_TTS_VOICE_TYPE` | Voice routes (`src/server/tencentSig.ts`) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `BIOMETRIC_STORE` | Gateway storage (`selectStores`) |
| `DEMO_MOCK_BIOMETRIC` | Allows the WebCrypto mock signer |
| `BIOMETRIC_KEYSTORE_PATH`, `BIOMETRIC_AUDIT_PATH` | Local (non-Redis) gateway storage |

Client-side: `EXPO_PUBLIC_API_BASE_URL` (`src/lib/apiBase.ts`) is inlined at build time
and must be set for native builds. Never put a secret in an `EXPO_PUBLIC_` variable.
