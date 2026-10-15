# Known issues

Found in a code review on 2026-10-14. Remove entries as they are fixed.
Already fixed since that review: the failing typecheck, lint and tests; unauthenticated fingerprint
enrollment; replayable login challenges; unauthenticated gateway enroll/revoke; open paid
endpoints; in-memory auth sessions; `verifySession` returning the user ID as the display name;
biometric prompts failing open (web now needs an explicit "Confirm & sign" tap; native fails closed); follow-up chat answers refused as out of scope; the validator seeing only the newest message; and
neither model knowing today's date; recurring transfers from chat always being asked to restate (#27); and every Face ID signature failing on the live site (node:crypto verify() on Cloudflare Workers, now Web Crypto).

## Security

| # | Issue | Where |
|---|---|---|
| 26 | `/api/auth/request-code` returns the unfreeze code (`demoCode`) to anyone who asks, so anyone can unfreeze any frozen account. Anyone can also freeze any account with 3 wrong passwords. Acceptable only while the code stands in for an SMS in the demo | `AuthGateway.requestVerificationCode`, `src/server/auth/http.ts` |
| 6 | Passwords are hashed with a single SHA-256 pass; different errors for unknown user vs wrong password reveal valid user IDs | `src/server/auth/stores.ts`, `gateway.ts` |

## Broken or incorrect behaviour

| # | Issue | Where |
|---|---|---|
| 28 | A new device key is enrolled on every page load (the device ID is not persisted), so `dcta:device:<user>:*` keys pile up in Redis | `newDeviceId()` in `BiometricContext.tsx` |
| 7 | Fingerprint login always fails: a new key pair is generated on every login, so the signature never matches the enrolled key | `AuthContext.loginWithFingerprint` / `enrollBiometric` |
| 11 | The recurring form's default start date uses UTC, so before 08:00 SGT it pre-fills yesterday and then rejects it | `todayISO()` in `RecurringTransferModal.tsx` |
| 12 | Recurring transfers never recur: the first payment is taken immediately (even for a future start date), and nothing schedules later ones | `commitWithReceipt`; `computeNextRecurrenceDate` is unused |
| 13 | The login rate limiter and the per-route request limits are per server process, so they're weaker across EAS Hosting instances | `MemoryRateLimitStore`, chat / transcribe / TTS routes |
| 14 | Native session storage imports `@react-native-async-storage/async-storage`, which isn't installed, so the app logs in again on every launch | `AuthContext.tsx` |
| 15 | Android Keystore signer is a stub, and WebCrypto is probably unavailable in React Native, so critical actions are likely refused in the APK | `keystoreSigner.ts`, `BiometricContext.tsx` |
| 17 | `cancelRecurringTransfer` always returns `false` (the flag is set inside a deferred state updater) | `BankContext.tsx` |
| 18 | Cancelled schedules are listed under "Active recurring transfers" | `RecurringTransferModal.tsx` |
| 19 | Recurring transfers skip the frequency (≥ 3 in 10 min) check | `checkAbnormalTransfer` |
| 20 | `validateRecurringTransfer` doesn't check `recurrence`, and doesn't reliably reject impossible dates such as `2026-02-31` | `src/lib/banking.ts` |
| 21 | `computeNextRecurrenceDate` is off by one day in UTC+ time zones, and Jan 31 + 1 month gives Mar 3 | `src/lib/banking.ts` |
| 22 | `/api/validate` reads recurring drafts from `transfer` instead of `recurringTransfer` (latent: no route exposes it) | `normalisePlannerDraft` in `validate.ts` |
| 23 | `outcome: 'injection'` can be logged while the verdict, taken from the first interpretation only, is still `pass` | `runValidator` |
| 24 | Scope keywords match inside words ("pin" in "shopping", "card" in "discard") | `scopeEnforcer.ts` |
| 25 | `commitWithReceipt` redeems the receipt before its final balance re-check, so a failed re-check uses up the receipt | `BankContext.tsx` |
| 29 | Chinese chat messages are refused as off-topic: the scope check only knows English banking keywords. They reach the AI only as replies to the assistant's own question. Chinese jailbreak phrases are flagged | `scopeEnforcer.ts` |

## Housekeeping

- The voice errors mention `TENCENT_CLOUD_SECRET_KEY`, but `.env.example` only lists `TENCENT_SECRET_KEY`
  (both work; see `getTencentConfig`).
- The top-level README says voice transcription uses NanoGPT `whisper-1`. The code uses Tencent ASR.
- `dist2/` is a stale committed web export, and `src/lib/biometricCrypto.ts` and `validator-service/` are unused.
