# Validator Service

Independent Validation Agent for the DigiBank conversational assistant.

Re-interprets the raw user transcript with NanoGPT GLM-5.3 Thinking (a different model than the Planner) and compares the result against the Planner's draft field-by-field. If the two interpretations disagree, the transaction is **frozen** — never silently passed.

## Quick start

```bash
# 1. Install dependencies
npm install

# 2. Set up environment
cp .env.example .env
# Edit .env and set your NanoGPT API key:
#   NANOGPT_API_KEY=sk-your-actual-key

# 3. Run in dev mode (auto-reload on changes)
npm run dev

# Or build + run production
npm run build
npm start
```

The server starts on `http://localhost:3100`.

## Endpoint: POST /validate

### Single action

```bash
curl -s -X POST http://localhost:3100/validate \
  -H "Content-Type: application/json" \
  -d '{
    "transcript": "Send fifty dollars to Alex Tan account 025183746",
    "plannerDraft": {
      "type": "prepare_transfer",
      "transfer": {
        "recipient": "Alex Tan",
        "account": "025183746",
        "amountCents": 5000,
        "note": ""
      }
    }
  }' | jq
```

### Multi-action

```bash
curl -s -X POST http://localhost:3100/validate \
  -H "Content-Type: application/json" \
  -d '{
    "transcript": "Send fifty dollars to Alex Tan and freeze my card",
    "plannerDraft": [
      {
        "type": "prepare_transfer",
        "transfer": {
          "recipient": "Alex Tan",
          "account": "025183746",
          "amountCents": 5000,
          "note": ""
        }
      },
      {
        "type": "prepare_card_change",
        "frozen": true
      }
    ]
  }' | jq
```

### Health check

```bash
curl -s http://localhost:3100/health | jq
# { "status": "ok" }
```

## Response shapes

### Pass (single action)

```json
{
  "verdict": "pass",
  "fieldComparisons": [ ... ],
  "field_checks": [
    { "field": "recipient", "match": true, "plannerValue": "Alex Tan", "validatorValue": "Alex Tan" },
    ...
  ],
  "validatorInterpretation": { "intentType": "prepare_transfer", ... }
}
```

### Freeze (single action)

```json
{
  "verdict": "freeze_discrepancy",
  "freezeReason": "Planner draft does not match ...",
  "clarifyingQuestion": "I heard SGD 50.00 but the draft shows SGD 15.00 ...",
  "fieldComparisons": [ ... ],
  "field_checks": [
    { "field": "amountCents", "match": false, "plannerValue": 1500, "validatorValue": 5000 },
    ...
  ],
  "validatorInterpretation": { ... }
}
```

### Multi-action

```json
{
  "results": [ { ... }, { ... } ],
  "verdict": "pass"
}
```

### Validator unavailable

If the NanoGPT GLM-5.3 API call fails, times out, or the API key is missing, the endpoint returns HTTP **200** (the service itself is healthy) but with a freeze verdict:

```json
{
  "verdict": "freeze_discrepancy",
  "freezeReason": "validator_unavailable: The independent Validator could not run (Validator LLM timed out after 15000ms). Transaction frozen — validation must succeed before any action proceeds.",
  "clarifyingQuestion": "I was unable to independently verify your request right now. For your security, please confirm: what would you like me to do?",
  "fieldComparisons": [ ... ],
  "field_checks": [ ... ],
  "validatorInterpretation": { "intentType": "no_action" }
}
```

A transaction is **never** silently passed when validation could not run.

## Input validation

The endpoint returns **400** for:

- Missing or non-object request body
- Missing or empty `transcript`
- Missing `plannerDraft`
- `plannerDraft` with an unrecognised `type`/`intentType`
- Empty `plannerDraft` array

Example 400 response:

```json
{
  "error": "Invalid request body.",
  "details": [
    { "path": "transcript", "message": "transcript must be a non-empty string" }
  ]
}
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `NANOGPT_API_KEY` | (required) | NanoGPT API key for GLM-5.3 Thinking |
| `PORT` | `3100` | HTTP port to listen on |
| `VALIDATOR_TIMEOUT_MS` | `15000` | Milliseconds to wait for the LLM before timing out and freezing |

## Commands

```bash
npm run dev        # Start dev server with auto-reload (tsx watch)
npm run build      # Compile TypeScript to dist/
npm start          # Run compiled server from dist/
npm run typecheck  # Type-check without emitting
npm test           # Run all tests
npm run lint       # Lint src/
```

## Tests

```bash
# Run all tests
npm test

# Run only the server-level tests
npx tsx --test tests/server.test.ts

# Run only the comparison/validation logic tests
npx tsx --test tests/validate.test.ts
```

Tests are fully offline — the NanoGPT API is mocked via a custom `fetch` function.
