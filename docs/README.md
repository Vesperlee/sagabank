# digibank developer documentation

These pages explain how the code is put together. For setup, running the app,
environment variables and building an APK, see the top-level [README](../README.md).

| Page | What it covers |
|---|---|
| [Architecture](architecture.md) | The big picture: client, server, external services, and how a request flows through them |
| [Critical-action pipeline](critical-actions.md) | How a transfer or card change goes from a chat message to a ledger change, layer by layer |
| [HTTP API reference](api.md) | Every `/api/*` route: request, response and failure codes |
| [Module reference](modules.md) | What each source file is for, grouped by folder |
| [Known issues](known-issues.md) | Bugs found in the October 2026 review that are not fixed yet |

## Conventions used in the code

- **Money is integer cents.** Never use floating-point amounts. Parse user input with
  `parseAmountToCents` and display with `formatMoney` (`src/lib/banking.ts`).
- **Validate at every boundary.** Payloads are re-checked wherever they cross a trust
  boundary (LLM output → server, server → client, client → ledger). Validators use
  exact-key checks (`hasExactKeys`), so an extra field is a rejection, not something ignored.
- **Fail closed.** If a check can't run (provider down, Redis down, timeout), the action
  is refused, never allowed.
- **Server code lives in `src/server/`.** API route files in `src/app/api/` are one-line
  re-exports, so the handlers can be unit-tested without Expo Router.
- **Tests** are in `tests/` and run with `npm test` (Node's built-in test runner via `tsx`).
  Some tests enforce architecture rules, e.g. `tests/ledgerBoundary.test.ts` fails if
  chat or validator code imports the ledger.
