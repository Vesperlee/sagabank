# digi · Everyday banking

A minimal, functional React Native banking demo inspired by the supplied DBS reference. One TypeScript codebase runs on web, Android, and iOS using Expo SDK 57.

The previously deployed demo is at [digibank-vesperlee-luna.expo.app](https://digibank-vesperlee-luna.expo.app). The agent and voice features described below are changes in this local project; they require a new server deployment and, for existing native installations, a rebuilt app. No deployment is part of these local changes. Open **Ask digi**, send a message, and enter the private code from `demo-access.local.txt` when prompted. Only share that code with your testers.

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

1. Start on the overview with SGD 80,000.00 in the demo DBS Multiplier account.
2. Choose **Send money**, **Transfer funds**, or the **Pay & transfer** navigation item.
3. Select Alex Tan or enter a recipient name and a 6–18 digit account number.
4. Enter an amount, review it, and confirm. A receipt appears; the balance and recent activity update immediately.
5. Open **Ask digi**. Ask “What is my balance?” or “Open my activity.” The assistant can answer questions and open supported pages or menus. Your conversation stays available when you reopen chat after navigating.
6. Ask “Transfer SGD 12.34 to Alex Tan, account 025183746, for lunch.” A separate approval screen shows the exact amount, recipient, account, source, and note. Approve it to update the demo balance, or reject/dismiss it to leave the account unchanged. The result is also recorded in chat.
7. Ask “Freeze my card.” Review the card and target status on the separate approval screen. The card controls under **My cards** use the same approval screen.
8. In chat, tap the microphone, allow microphone access, speak, and stop recording. Review or edit the resulting text, then send it. Saying “approve” never replaces the separate approval button.
9. Open **Activity** to search by recipient or category and filter money in/out.
10. Use the eye icon to hide or reveal dashboard balances.

## Included

- Red gradient balance card, debit card, recent activity, savings goal, and clear navigation.
- Desktop sidebar, mobile bottom navigation, responsive cards, safe-area handling, and scrolling keyboard-aware modals.
- Transfer validation for required fields, invalid decimal input, positive amounts, account format, and insufficient funds.
- Integer-cent arithmetic, a review step, a guarded confirmation, and a demo receipt.
- GPT-6 Luna chat through a server-only OpenAI Responses API endpoint, with loading, retry, conversation history across menus, and a new-chat control.
- Validated agent actions for opening pages, preparing transfers, and preparing card freeze/unfreeze requests.
- Separate approval and receipt screens for agent-requested transfers and card changes, with cancellation, expiry, and one-time execution.
- Microphone input through Expo Audio and server-side transcription using the same OpenAI key. Transcripts become editable drafts.
- Notification, account detail, help, and preferences dialogs with sample information.

Banking data is fictional and kept in memory. Refreshing or restarting resets the demo. There are no customer accounts, network banking connection, payment service, database, or real transfers. AI chat uses a shared demo access code and sends your messages, recent conversation, fictional balance, and sample card status to OpenAI. The chat API request uses `store: false`; this is not a promise of zero retention by the provider. Voice input also sends the recording to OpenAI for transcription. Chat history persists across pages within the current app session; **Start a new chat** clears it. The savings goal is an illustrative sample separate from the available account balance. Card freezing changes only the sample status. This is an independent hackathon prototype, not an official DBS application.

## Agent actions and approval

The model receives three allowlisted tools: `open_page`, `prepare_transfer`, and `prepare_card_change`. Basic questions can be answered without a tool. `open_page` opens supported menus immediately. The two critical tools only create a pending request; neither transfers money nor changes the card. Unknown actions, extra action fields, invalid destinations, and malformed transfer details are rejected.

Critical requests open a review screen outside the AI conversation. Each request has a copied, frozen snapshot, a unique local ID, and a five-minute expiry. Only the screen's approval handler can execute the request through the app flow. It consumes the ID before mutation, checks the current balance again, and records completion or failure. Rejected, dismissed, expired, already-used, and superseded requests cannot execute. A typed or spoken confirmation inside chat does not approve a request.

This is a local demonstration of an approval boundary, not real-bank authentication or authorization. State and approvals live in the client and reset when the app restarts. A production financial integration would need server-enforced permissions, authenticated human approval bound to exact transaction details, durable idempotency, and an audit record.

## Configure AI chat

The supplied key is configured in the local `.env.local` file in this working copy. This file is excluded from Git and EAS uploads. Rotate any key shared in a conversation, then replace its value here and restart Expo. Never put the key in an `EXPO_PUBLIC_` variable, client code, or a source archive.

For a fresh copy, copy `.env.example` to `.env.local` and set `OPENAI_API_KEY` to your OpenAI project key. The project must have API billing/quota and access to `gpt-6-luna` for chat and `gpt-transcribe` for voice input. Both endpoints use this same server-side key.

The browser sends `POST /api/chat` to the Expo server. Only the server reads the key and calls `https://api.openai.com/v1/responses`. The model is fixed to `gpt-6-luna`. Its tool calls are validated on the server and again in the client before they open a menu or prepare an approval request. Approval and execution are never exposed as model tools. No OpenAI SDK installation is needed.

Each user message can contain up to 2,000 characters. The app sends up to 19 recent messages and drops oldest complete turns when the conversation exceeds 24,000 characters. The server limits response length, times out after 45 seconds, and applies a local demo budget of 30 requests per minute and three concurrent requests per process. API errors appear in the chat with a retry option; failed requests are excluded from later conversation history.

### Voice input

Tap the microphone in the chat composer to record, then stop to transcribe or cancel to discard the recording. Recording stops automatically after 60 seconds. The transcript is placed in the message draft for review and editing; it is never sent as a chat message or treated as an approval automatically. Closing chat or cancelling abandons the voice session.

The app uploads one audio file to `POST /api/transcribe`. That server route calls OpenAI's audio transcription endpoint using `gpt-transcribe`, the same `OPENAI_API_KEY`, and the same demo access-code check as chat. It accepts up to 5 MiB of audio, limits returned text to 2,000 characters, times out after 45 seconds, and applies a separate per-process allowance of 10 requests per minute with two concurrent requests. Provider and permission errors appear in the composer so the user can retry or type instead.

Microphone recording needs the user's browser or device permission. Web recording requires a secure context such as HTTPS or localhost. The `expo-audio` plugin configures the native microphone permission; existing APKs must be rebuilt and reinstalled to include the audio module and permission configuration. Test recording on the target device after installing the new build.

Web output contains both `dist/client` and `dist/server`. To preview an exported build locally, run `npm run build:web`, then `npx expo serve`. A static file host alone cannot run the AI endpoint. For hosting, deploy the Expo server and set `OPENAI_API_KEY` and `DEMO_ACCESS_CODE` as server-only environment variables. On EAS Hosting, choose **sensitive** visibility; its separate **secret** visibility is not supported by Hosting. Never prefix either value with `EXPO_PUBLIC_`.

Hosted chat refuses requests until a demo access code of at least 16 characters is configured. A random code has been generated for this working copy in `.env.local` and `demo-access.local.txt`; both are excluded from Git and EAS source uploads. Share the code privately with testers. The app prompts for it when a chat request needs access, and keeps it only in memory. It is not included in the APK. Unconfigured chat is allowed only for non-production localhost development. The shared code and per-process limits suit a small invite-only demo; wider distribution needs individual sign-in and a shared per-user rate limiter.

The app is linked to [`@vesperlee/digibank-demo`](https://expo.dev/accounts/vesperlee/projects/digibank-demo) on Expo. The production EAS Hosting environment stores `OPENAI_API_KEY` and `DEMO_ACCESS_CODE` with sensitive visibility. `APP_ORIGIN` is set to `https://digibank-vesperlee-luna.expo.app` so browser-origin checks use the public address behind Expo's reverse proxy. Expo Router's native `origin` points to that same HTTPS address. The APK build uses the separate preview environment without either server credential. Changes to EAS Hosting environment variables require a new deployment. See [EAS Hosting setup](https://docs.expo.dev/eas/hosting/get-started/) and [server environment variables](https://docs.expo.dev/eas/environment-variables/usage/).

Native apps can use the development server while developing. A standalone APK needs an online deployed API server: configure the Expo Router plugin's `origin` to that HTTPS server before rebuilding. This project's configured native origin still points to the hosted demo, so local server changes alone do not update the API used by an installed APK. Deploy both updated API routes to that origin, or deliberately point a development build at a reachable development server. Previously built APKs do not receive these source changes automatically, and chat/transcription require internet access. See [Expo API routes](https://docs.expo.dev/router/web/api-routes/) and the [GPT-6 Luna model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna).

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

This working copy is already linked to the selected Expo account, and Expo manages its generated Android signing keystore. If building without a Git repository, set `EAS_NO_VCS=1` for the build command. `.easignore` excludes local environment files, the tester code, generated native folders, and build output from source uploads.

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

The automated checks cover money precision and transfer validation, allowed agent actions, approval snapshots and replay prevention, current-balance checks, expiry and rejection, access-code gates, request limits, and provider error handling. Provider responses in automated tests are mocked. Run the commands above against the current source; successful exports verify compilation but do not verify a physical microphone, a rebuilt APK, or a newly deployed service. Test those separately before sharing an updated demo.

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
src/server/chat.ts          Validated OpenAI request handling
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
