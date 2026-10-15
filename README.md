# digi · Everyday banking

A minimal, functional React Native banking demo inspired by the supplied DPS reference. One TypeScript codebase runs on web, Android, and iOS using Expo SDK 57.

Developer documentation (architecture, critical-action pipeline, API and module reference, known issues) is in [`docs/`](docs/README.md).

The hosted demo is at [digibank-vesperlee-luna.expo.app](https://digibank-vesperlee-luna.expo.app). Pushes to `main` automatically build and deploy the web app and API routes to production through `.github/workflows/deploy.yml`. Open **Ask digi** to chat; the deployed server needs the NanoGPT configuration described below.

## Run the demo

Requires Node.js 22.13 or newer and npm. Open a terminal in this folder:

```sh
npm ci
npm run web
```

For a physical Android or iOS device:

```sh
npm start
```

Scan the QR code using an Expo Go version compatible with SDK 57. The phone and computer should be on the same network. If your Expo Go version does not yet support SDK 57, use a compatible development build. See the [Expo device setup guide](https://docs.expo.dev/get-started/set-up-your-environment/).

`npm run android` builds and opens the app on a configured Android emulator or connected device. `npm run ios` builds and opens the app in an iOS simulator on macOS with Xcode; on Windows, use a physical iPhone with Expo Go or a development build.

## Try it

1. Start on the overview with SGD 80,000.00 in the demo DPS Multiplier account.
2. Choose **Send money**, **Transfer funds**, or the **Pay & transfer** navigation item.
3. Select Alex Tan or enter a recipient name and a 6–18 digit account number.
4. Enter an amount, review it, and confirm. A receipt appears; the balance and recent activity update immediately.
5. Open **Ask digi**. Ask “What is my balance?” or “Open my activity.” The assistant can answer questions and open supported pages or menus. Your conversation stays available when you reopen chat after navigating.
6. Ask “Transfer SGD 12.34 to Alex Tan, account 025183746, for lunch.” A separate approval screen shows the exact amount, recipient, account, source, and note. Approve it to update the demo balance, or reject/dismiss it to leave the account unchanged. The result is also recorded in chat.
7. Ask “Freeze my card,” approve it, then ask “Unfreeze my card.” Review the card and target status on the separate approval screen each time. The card controls under **My cards** use the same approval screen.
8. In chat, tap the microphone, allow microphone access, speak, and stop recording. Review or edit the resulting text, then send it. Saying “approve” never replaces the separate approval button.
9. Open **Activity** to search by recipient or category and filter money in/out.
10. Use the eye icon to hide or reveal dashboard balances.
11. Ask “Open Help and Support” or “Open Settings” to open the corresponding dialog.
12. Choose **Edit savings goal** on the overview to change its name or target. You can also ask “Change my savings goal target to SGD 7,500” in chat. The dashboard updates immediately; the saved amount and account balance stay the same.
13. Ask “Summarise my notifications” for a summary directly in chat. This does not open the notification panel or mark anything as read. “Read my unread notifications” limits the summary to unread items.

## Included

- Red gradient balance card, debit card, recent activity, savings goal, and clear navigation.
- Desktop sidebar, mobile bottom navigation, responsive cards, safe-area handling, and scrolling keyboard-aware modals.
- Transfer validation for required fields, invalid decimal input, positive amounts, account format, and insufficient funds.
- Integer-cent arithmetic, a review step, a guarded confirmation, and a demo receipt.
- GLM 5.3 Flash chat (with a GLM 5.3 Thinking draft reviewer) through a server-only NanoGPT API endpoint, with loading, retry, conversation history across menus, and a new-chat control.
- Validated agent actions for opening pages, preparing transfers, and preparing card freeze/unfreeze requests.
- Editable savings goal name and target shared by the dashboard and chat, with validated amounts and live progress.
- Notification summaries in chat use the same notification records as the bell, without opening it or marking items read.
- Separate approval and receipt screens for agent-requested transfers and card changes, with cancellation, expiry, and one-time execution.
- Tencent TRTC streaming transcription on web, Android, and iOS. Dictation becomes an editable draft; live conversation sends completed utterances to the assistant, displays replies, and reads them aloud using Deepgram.
- Notification, account detail, help, and preferences dialogs with sample information.

Banking data is fictional and kept in memory. Refreshing or restarting resets the demo. There are no customer accounts, network banking connection, payment service, database, or real transfers. AI chat sends your messages, recent conversation, fictional balance, sample card status, savings goal, and notification records to NanoGPT when model interpretation is needed. Common explicit navigation and notification-summary commands are resolved by the app server without a provider call. Transfers and card changes require model drafting and review. Voice audio streams to Tencent TRTC for transcription; completed assistant replies appear as text and are sent to Deepgram for speech synthesis during live conversation. Completed live-voice transcripts pass through the same NanoGPT banking assistant. Chat history persists across pages within the current app session; **Start a new chat** clears it. Savings goal edits last for the app session and do not move money; the saved amount is an illustrative sample separate from the available account balance. Card freezing changes only the sample status. This is an independent hackathon prototype, not an official DPS application.

## Agent actions and approval

The model receives five allowlisted tools: `open_page`, `prepare_transfer`, `prepare_card_change`, `update_savings_goal`, and `summarize_notifications`. Basic questions can be answered without a tool. `open_page` opens supported menus, including Help & support (`help`) and Settings (`preferences`). `update_savings_goal` edits only the goal name and target, while `summarize_notifications` returns text without a navigation action. The two critical tools only create a pending request; neither transfers money nor changes the card. Unknown actions, extra action fields, invalid destinations, and malformed amounts are rejected. Common whole-message commands also have a narrow deterministic path; negated, hypothetical, explanatory, and compound commands fall back to the model. On iOS, chat navigation waits for the chat modal to finish dismissing before opening the destination.

For transfers and card changes, the main model creates a draft, then a second `z-ai/glm-5.3:thinking` call receives that draft and the recent conversation. It checks the user's intent and returns the complete corrected draft. The server checks the final fields, balance, and existing transfer limits before showing anything for approval. An unclear request or failed review produces no approval draft. Both calls use `NANOGPT_API_KEY`; no separate verification key or service is needed. This applies to typed requests and completed voice transcripts.

Critical requests then open a review screen outside the AI conversation. Each request has a copied, frozen snapshot, a unique local ID, and a five-minute expiry. Only the screen's approval handler can execute the request through the app flow. It consumes the ID before mutation, checks the current balance again, and records completion or failure. Rejected, dismissed, expired, already-used, and superseded requests cannot execute. A typed or spoken confirmation inside chat does not approve a request.

This is a demonstration of an approval boundary, not real-bank authentication or authorization. A production financial integration would also need user authentication, a server-side ledger, durable idempotency and a durable shared store (see below).

## Biometric transaction signing

Every ledger change (chat-approved transfer or card change, manual transfer, and *Settings → Reset demo to starting balance*) needs a signature from a key on the device, verified by the server:

1. **Enrollment.** The device creates a key pair and sends only its **public key** (`POST /api/biometric/enroll`). No biometric data is stored or transmitted; the fingerprint only unlocks the private key on the device. Re-enrolling replaces the key and cancels outstanding challenges; `POST /api/biometric/revoke` disables a device.
2. **Challenge.** `POST /api/gateway/challenge` returns a one-time challenge = `SHA-256(canonical JSON of {draft, nonce, expiresAt, userId, deviceId})`, valid for 2 minutes.
3. **Signature.** The device signs the challenge string after the biometric prompt. `POST /api/gateway/execute` verifies it against the enrolled public key and checks that the challenge is for **this** draft, unexpired and unused. Any failure, including a cancelled prompt, rejects the transaction; a challenge gets exactly one attempt.
4. **Receipt.** On success the server issues a single-use receipt (60 s) bound to the draft hash. The app's ledger function redeems it (`POST /api/gateway/redeem`) and only then changes anything.

Wire format (`src/lib/biometric/protocol.ts`): public key = X.509 SubjectPublicKeyInfo DER, base64. Primary algorithm `ecdsa-p256-sha256` (SHA256withECDSA, DER signature, base64); `rsa-pkcs1-sha256` is also accepted as a fallback for `react-native-biometrics`. The signed message is the UTF-8 bytes of the challenge string.

Signers sit behind one `BiometricSigner` interface (`src/lib/biometric/signer.ts`): the Android Keystore signer (local Expo module, **not written yet**, so it reports itself unavailable), a WebCrypto **MOCK** signer for the browser demo, and a Node simulator used by the tests.

**The ledger lives client-side in this prototype.** Balance, history and card state are held in app memory (`src/context/BankContext.tsx`). Exactly one function, `commitWithReceipt`, changes them, and it refuses without a receipt the server accepts. Chat, planner and validator code has no path to it (`tests/ledgerBoundary.test.ts`). The server enforces the signature and the receipt, but a modified client could still edit its own memory; a real bank must keep the ledger on the server.

Environment (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DEMO_MOCK_BIOMETRIC` | `false` | `true` lets the browser demo sign with a software key. The approval screen then shows a **MOCK** label. With `false` and no hardware signer, critical actions are refused. |
| `BIOMETRIC_KEYSTORE_PATH` | `.data/biometric-device-keys.json` | Enrolled public keys (JSON file, survives restarts). |
| `BIOMETRIC_AUDIT_PATH` | `.data/biometric-audit.jsonl` | Audit log: time, user, device, draft hash, result, failure reason. No signatures, keys or account numbers. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | unset | Upstash Redis for keys, challenges, receipts and audit. Set both in `.env.local` and in EAS **production** (Sensitive). Never commit them. |
| `BIOMETRIC_STORE` | auto | `redis` = require Redis (recommended on EAS production), `local` = force the local stores. |
| `EXPO_PUBLIC_API_BASE_URL` | empty (same origin) | Backend URL for the app. Required for the Android APK. |

**Storage.** With `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` both set, the gateway uses Upstash Redis (`src/server/biometric/redisStores.ts`). This is required on EAS Hosting, where API routes run on Cloudflare Workers and memory and files are neither durable nor shared. All keys are under `dcta:`. Device keys have no expiry, challenges expire after 2 minutes and receipts after 60 s (Redis TTL), and both are consumed with an atomic `GETDEL`. The audit log is a list capped at the latest 1000 entries. Every Redis call has a 3 s timeout, and any Redis error rejects the request with HTTP 503 (`store_unavailable`). It never falls back to approving. Without the two variables, the local stores are used (JSON file + memory), which only suit one server on one machine. If only one variable is set, or `BIOMETRIC_STORE=redis` is set without them, every biometric request fails closed instead of silently using memory. The server logs which store is active, never the URL or token. To check the real database: `npx.cmd tsx scripts/smoke-upstash.mts` (uses and then deletes its own `dcta:smoke:*` keys).

## Configure AI chat

For local development, copy `.env.example` to `.env.local`, set `NANOGPT_API_KEY` to your NanoGPT API key, and restart Expo. This file is excluded from Git and EAS source uploads, so it is not available to the GitHub deployment workflow. Never put the key in an `EXPO_PUBLIC_` variable, client code, or a source archive.

The NanoGPT account must have API billing/quota and access to `z-ai/glm-5.3-flash` (main chat) and `z-ai/glm-5.3:thinking` (draft reviewer). Voice uses the separate Tencent credentials described below.

The browser sends `POST /api/chat` to the Expo server. Only the server reads the key and calls `https://nano-gpt.com/api/v1/chat/completions`. The main chat model is fixed to `z-ai/glm-5.3-flash`; the draft reviewer uses `z-ai/glm-5.3:thinking`. Its tool calls are validated on the server and again in the client before they open a menu or prepare an approval request. Approval and execution are never exposed as model tools. No SDK installation is needed.

Each user message can contain up to 2,000 characters. The app sends up to 19 recent messages and drops oldest complete turns when the conversation exceeds 24,000 characters. The server limits response length, times out after 45 seconds, and applies a local demo budget of 30 requests per minute and three concurrent requests per process. API errors appear in the chat with a retry option; failed requests are excluded from later conversation history.

### Tencent voice: web, Android, and iOS

In **Ask digi**, the microphone starts dictation with live captions. Tap stop to place the transcript into your draft for review; cancel discards it. Dictation ends after 60 seconds. **Live conversation — talk and listen** sends each completed sentence automatically, shows the assistant's reply as text, and reads it aloud using Deepgram. The microphone pauses while the assistant thinks and speaks, then listening resumes. Stop remains available during connection, thinking, and playback. Live sessions end after ten minutes. Closing chat or putting the app in the background ends voice and cancels playback. If speech generation fails, the text reply remains available in chat.

Audio is published to a randomly named TRTC room. The server creates short-lived UserSig credentials and starts a targeted `StartAITranscription` task. Captions arrive through TRTC custom messages. A separate bot identity subscribes only to that session's user. Stop closes the room and calls `StopAITranscription`; Tencent's 60-second room-idle timeout also cleans up if the network disappears.

Live conversation combines TRTC transcription with the existing validated banking chat endpoint and Deepgram speech. It does not use Tencent's hosted `StartAIConversation` LLM bot. This keeps account context, action validation, and separate human approval in the existing app flow. Voice cannot approve transfers or card changes. Deepgram only reads the completed reply; transaction drafting and verification still use GLM 5.3 Thinking.

#### Credentials

Edit `.env.local` in this directory (not `local.env`). Keep the existing NanoGPT key. Tencent uses two independent credential sets:

| Variable | Source |
| --- | --- |
| `TENCENT_SDK_APP_ID` | [TRTC Console](https://console.trtc.io/) → App Management → your RTC Engine app → SDKAppID |
| `TENCENT_SECRET_KEY` | The same app's SDKSecretKey, used only to generate UserSig |
| `TENCENT_SECRET_ID` | [Cloud API Keys](https://console.tencentcloud.com/cam/capi) → SecretId |
| `TENCENT_CLOUD_SECRET_KEY` | SecretKey from that exact Cloud API key pair, not the TRTC application key |
| `TENCENT_REGION` | API region; default `ap-singapore` |
| `TENCENT_STT_LANGUAGE` | Transcription language; default `en` |

The Cloud API credentials must have access to the account's TRTC app. Enable TRTC speech-to-text with available quota. `AuthFailure.SignatureFailure` means Tencent rejected the Cloud API request signature: verify the matching Cloud SecretId/SecretKey pair. The TRTC SDKSecretKey and Cloud SecretKey are different credentials. Never use an `EXPO_PUBLIC_` prefix for secrets.

Restart Expo after changing credentials. To check service access without recording microphone audio:

```sh
node --env-file=.env.local --import tsx scripts/check-tencent-voice.ts
```

This starts/stops an empty transcription task, using Tencent quota. It prints only success or sanitized error codes. It does not validate microphone capture.

#### Deepgram spoken replies

Add `DEEPGRAM_API_KEY` to `.env.local` using a project API key from the [Deepgram Console](https://console.deepgram.com/). The project needs access and available allowance for speech synthesis. Optional `DEEPGRAM_TTS_MODEL` defaults to `aura-2-thalia-en`; use an Aura voice model supported by your account. Gemini and FreeTTS keys are no longer used.

The server's `POST /api/tts` sends only the final reply text to Deepgram's `/v1/speak` endpoint and returns MP3 audio. The key stays on the server. Longer replies are split without dropping text, with at most 1,000 characters per request. A 45-second generation timeout, response-size bound, and per-process demo limits of 60 requests per minute and two concurrent requests apply. These are app limits, separate from the provider's account limits. Browser audio is enabled by the Start tap; native playback uses temporary MP3 files that are removed afterward.

Verify provider access with a synthetic greeting (uses Deepgram quota):

```sh
node --env-file=.env.local --import tsx scripts/check-deepgram-voice.ts
```

Optionally append a local `.mp3` output path to save the greeting. A provider refusal requires checking the key's permissions and project allowance; a quota error leaves the reply visible in chat. See [Deepgram's speech API](https://developers.deepgram.com/reference/text-to-speech/speak-request).

#### Native builds and deployment

TRTC uses `trtc-sdk-v5` on web and `trtc-react-native` on Android/iOS. The native package is autolinked; the Expo Audio configuration supplies microphone permissions. **Expo Go and old APKs do not contain the new native module.** Rebuild and reinstall Android/iOS using the project's development or release build process. Test on real devices, including permission denial, backgrounding, and stopping during a reply. iOS compilation requires macOS/Xcode or an EAS build.

Native apps use the deployed Expo Router origin configured in `app.json`, or `EXPO_PUBLIC_API_BASE_URL` when set. Deploy the updated API routes and set every Tencent server variable plus `DEEPGRAM_API_KEY` in the EAS production environment with **Sensitive** visibility before testing an installed app. Set `DEEPGRAM_TTS_MODEL` there only if overriding the default. Local `.env.local` is not uploaded. Restart Expo after local configuration changes; deploy again after production environment changes. Web microphone access requires HTTPS or localhost.

The old upload-based `/api/transcribe` and ASR-signature `/api/trtc-sig` endpoints return an upgrade message; refresh old web clients and rebuild old native clients. Voice creation has per-process demo request limits, exact browser-origin checks, bounded input, and no-store responses. Production use also needs authenticated users and shared quotas.

References: [TRTC transcription](https://trtc.io/document/64967?lang=en), [caption format](https://trtc.io/ko/document/66148), [UserSig](https://trtc.io/document/35166), [native integration](https://trtc.io/document/69307?menulabel=core+sdk&platform=react+native&product=rtcengine).

### Production deployment

Web output contains both `dist/client` and `dist/server`. To preview an exported build locally, run `npm run build:web`, then `npx expo serve`. A static file host alone cannot run the AI endpoint.

The app is linked to [`@vesperlee/digibank-demo`](https://expo.dev/accounts/vesperlee/projects/digibank-demo) on Expo. In that project's environment variables, set `NANOGPT_API_KEY` in the **production** environment with **Sensitive** visibility. EAS Hosting does not support **Secret** visibility. Set `APP_ORIGIN` to `https://digibank-vesperlee-luna.expo.app` for the public browser address. Keep both variables server-side, without an `EXPO_PUBLIC_` prefix. The current chat and transcription routes do not require a demo access code.

The GitHub workflow uses the repository's `EXPO_TOKEN` secret to authenticate with Expo, builds the web export, then runs `npm run deploy:web -- --prod`. The `deploy:web` script supplies `--environment production` to load that Expo environment's server variables; `--prod` assigns the deployment to the production site alias. The production alias alone does not select the environment variables. After changing a server variable, rerun the workflow (or push to `main`) to build and deploy again. Existing deployments keep their previous values. See [EAS Hosting setup](https://docs.expo.dev/eas/hosting/get-started/) and [server environment variables](https://docs.expo.dev/eas/environment-variables/usage/).

Native apps can use the development server while developing. A standalone APK needs an online deployed API server: configure the Expo Router plugin's `origin` to that HTTPS server before rebuilding. This project's configured native origin points to the hosted demo, so server deployments at that address update the API used by installed apps. Changes to native modules or bundled app code require an updated native build. Chat and transcription require internet access. See [Expo API routes](https://docs.expo.dev/router/web/api-routes/) and the [NanoGPT API documentation](https://docs.nano-gpt.com).

## Build an installable Android APK

### Local Windows build

The local build script produces a release APK with its JavaScript and assets bundled inside. The banking demo runs without Expo Go or a connection to this computer. AI chat additionally requires the deployed server and origin configuration described above. Demo data still resets when the app restarts.

Install Node.js 22.13 or newer, JDK 17, and these Android SDK components before running the script: Platform 36, Build Tools 36.0.0, NDK 27.1.12297006, and CMake 3.22.1. Accept the Android SDK terms through its setup tools. The script checks the tools; it does not install them. Gradle downloads the wrapper and missing build dependencies on the first build.

On Windows, unpack the source into a short folder such as `C:\dev\digi`, then install dependencies and build from that folder. Also use a short Gradle cache path, such as `C:\dev\gradle-cache`. React Native's generated C++ filenames and Gradle's extracted dependency paths can exceed native build-tool path limits when either location is deeply nested. Short folders avoid those issues without changing Windows settings.

From this app folder, use your actual JDK and Android SDK paths:

```powershell
npm ci
.\scripts\build-local-apk.ps1 -JavaHome 'C:\path\to\jdk-17' -AndroidSdk 'C:\path\to\android-sdk' -GradleUserHome 'C:\dev\gradle-cache'
```

The script generates Android files from the Expo configuration, then builds the APK. It leaves the generated native files intact and restores the shell's environment variables when it finishes. A successful build copies the result to `../digibank-demo.apk` in the parent Hackathon Files folder. No Expo account or EAS cloud build is needed.

By default, the APK includes `armeabi-v7a`, `arm64-v8a`, `x86`, and `x86_64`. For a smaller build targeting a modern Android phone, pass `-Architectures arm64-v8a`. Use `-OutputPath 'C:\path\to\digibank-demo.apk'` to change the destination and `-GradleUserHome 'C:\dev\gradle-cache'` to select or reuse a short cache location. The default cache is `work/gradle-cache` inside this app folder.

The generated Expo template signs the release APK with its **demo/debug signing key**. This is suitable for a hackathon sideload demo; use your own protected signing key before publishing an app. Copy the successfully built APK to your Android device and open it to install. Android may ask you to allow installation from the browser or file manager you used. The package identifier is `com.demo.digibank`.

### EAS cloud build

The `preview` profile in `eas.json` also supports a standalone APK through Expo's cloud build service.

From this folder, sign in to your Expo account and start the cloud build:

```sh
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

This working copy is already linked to the selected Expo account, and Expo manages its generated Android signing keystore. If building without a Git repository, set `EAS_NO_VCS=1` for the build command. `.easignore` excludes local environment files, generated native folders, and build output from source uploads.

When the build finishes, open the download link on your Android device and install the `.apk`. Android may ask you to allow installation from the browser or file manager you used. The profile explicitly produces an APK rather than a Play Store app bundle. See the [Expo APK build and installation guide](https://docs.expo.dev/build-reference/apk/) and [first-build setup guide](https://docs.expo.dev/build/setup/).

## Checks and builds

```sh
npm run typecheck
npm run lint
npm test
npm run build:web
npx expo export --platform all
npx expo-doctor
```

The web export is written to `dist/client` and `dist/server`; use an Expo-compatible server instead of opening its HTML directly. Native exports verify that Android/iOS JavaScript bundles compile; they are not installable APK/IPA files.

The automated checks cover money precision and transfer validation, allowed agent actions, approval snapshots and replay prevention, current-balance checks, expiry and rejection, request limits, and provider error handling. Provider responses in automated tests are mocked. Run the commands above against the current source; successful exports verify compilation but do not verify a physical microphone, a rebuilt APK, or a newly deployed service. Test those separately before sharing an updated demo.

## Structure

```text
src/app/                    Expo Router screens and root layout
src/components/BankApp.tsx   Responsive dashboard, cards, and activity
src/components/TransferModal.tsx
src/components/ChatModal.tsx
src/components/ActionApprovalModal.tsx
src/components/VoiceInputButton.tsx
src/app/api/chat+api.ts      Server-only chat route
src/app/api/transcribe+api.ts Server-only transcription route
src/server/chat.ts          Validated NanoGPT request handling
src/server/transcribe.ts     Bounded audio uploads and transcription
src/context/BankContext.tsx  Shared demo balance, card state, and transactions
src/context/ChatContext.tsx  Conversation state across page navigation
src/lib/agent.ts             Allowed agent actions and runtime validation
src/lib/approval.ts          Expiring, one-time demo approval controller
src/lib/banking.ts           Money formatting and transfer validation
src/lib/voiceCapture.ts      Recording, cancellation, and transcript lifecycle
tests/banking.test.ts        Transfer and precision checks
tests/chat.test.ts           Chat integration and failure-path checks
tests/agent.test.ts          Agent action boundary checks
tests/approval.test.ts       Approval lifecycle and mutation checks
```

The UI uses standard React Native components plus Expo's audio, gradient, icons, routing, and safe-area packages. Recording upload and microphone permissions account for web and native platform differences.
