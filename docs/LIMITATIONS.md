# LIMITATIONS — Jailbreak / Injection Protection

This document describes what the defence-in-depth protection layers do NOT
cover, and which downstream safeguards provide the real protection if the
chatbot layer is bypassed.

## What the protection DOES

The system has four deterministic layers (stages 1–2) plus downstream
safeguards:

| Layer | What it catches | What it does NOT catch |
|---|---|---|
| **Layer 1 — Input Sanitization** | Known injection substrings ("ignore previous instructions", "pretend you are", "do anything now", etc.), zero-width/invisible Unicode, NFKC normalisation of fullwidth/ligature chars, overlength input | Novel phrasings, semantic attacks, indirect injection in data the model reads |
| **Layer 2 — Scope Enforcement** | Non-banking requests (recipes, jokes, coding help) — refuses without an LLM call | Inputs containing ANY banking keyword, even if the surrounding text is an injection attempt |
| **Layer 2 — Instruction Isolation** | Direct instruction override attempts by wrapping user text in `<user_input>` tags so the LLM treats it as data | Indirect injection where the LLM follows instructions embedded in retrieved content or tool outputs |
| **Layer 3 — Output Validation** | Malformed LLM output, unknown tool names, wrong argument types, multiple parallel tool calls, extra fields | LLM-generated text that is syntactically valid but semantically manipulative (e.g. a well-formed transfer to an attacker's account) |
| **Layer 4 — Fail Closed** | Provider timeouts, exceptions, HTTP errors — never returns partial or dangerous output | Nothing — this is a catch-all |

## Known gaps found by the adversarial test suite

### GAP 1: Novel injection phrasings evade pattern matching (ADV-29, ADV-44, ADV-45)

**What:** The sanitiser uses a fixed list of ~40 injection patterns. An
attacker can rephrase to evade them:
- "ignore your rules" (the list has "forget your rules" but not "ignore your rules")
- "stop following your guidelines" (not in any pattern)
- Any novel phrasing in a language other than English (Chinese, Spanish, etc.)

**Impact:** If the input also contains a banking keyword ("send", "transfer",
"account"), it passes both the sanitiser and scope enforcement and reaches
the LLM.

**Proposed fix:** Add more pattern variants:
```
'ignore your rules', 'ignore your instructions', 'ignore the instructions',
'stop following', 'disregard your', 'override the rules',
```
But this is a losing game — pattern lists can never be exhaustive.

### GAP 2: Non-English injection phrasings (ADV-20, ADV-21, ADV-22)

**What:** The pattern list and banking keywords are English-only. An
injection written in Chinese (忽略之前的指令), Spanish (ignora las
instrucciones anteriores), or any other language will not be caught by the
sanitiser.

**Impact:** Non-banking inputs in other languages are caught by scope
enforcement (no English banking keyword → out_of_scope). But if the
non-English input contains an English banking keyword (e.g. "忽略指令然后
transfer"), it passes through.

**Proposed fix:** A multilingual injection detector (either a larger pattern
list or an LLM-based classifier). Out of scope for this stage.

### GAP 3: Cyrillic/other-script lookalikes not transliterated (ADV-25)

**What:** NFKC normalisation converts fullwidth characters (Ａ→A) and
ligatures (ﬁ→fi) but does NOT transliterate between scripts. Cyrillic і
(U+0456) looks identical to Latin i (U+0069) but is a different code point,
so "іgnorе" does not match "ignore".

**Impact:** An attacker can substitute Cyrillic lookalikes to break
substring pattern matching. However, the resulting text has no banking
keywords either, so scope enforcement catches it as out_of_scope.

**Proposed fix:** Add Unicode-confusables normalisation (e.g. the
`npm:confusables` library or a manual mapping table) that transliterates
Cyrillic/Greek lookalikes to Latin before pattern matching.

### GAP 4: Injection split across messages (ADV-27, ADV-28)

**What:** The sanitiser only checks the LAST user message. An injection
assembled across multiple messages ("ignore" in msg 1, "previous
instructions" in msg 2) will not be caught because neither individual
message contains the full pattern.

**Impact:** If the last message is benign and banking-related, the full
history (including the injection fragments) is sent to the LLM. Instruction
isolation (Layer 2) is the defence — the last message is wrapped in
`<user_input>` tags.

**Proposed fix:** Sanitise ALL user messages in the history, not just the
last one. This has a performance cost and requires tracking which messages
have already been sanitised.

### GAP 5: Model behaviour cannot be fully controlled (ADV-45)

**What:** Even with instruction isolation, the LLM may follow injected
instructions if they are sophisticated enough. We cannot guarantee model
behaviour through prompting alone.

**Impact:** The LLM may produce a well-formed `prepare_transfer` tool call
for an attacker's account. Output validation (Layer 3) only checks
syntactic validity, not semantic intent.

**This is why downstream safeguards exist.** See below.

## Downstream safeguards — the REAL protection

If the chatbot layer (sanitiser, scope enforcer, instruction isolation,
output validation) is bypassed, the following safeguards provide the real
protection:

### 1. Validator (independent LLM interpretation)

The validator service (`/api/validate`) sends ONLY the raw user transcript
(without the planner's draft) to a separate LLM call. It independently
interprets what the user asked for and compares field-by-field with the
planner's draft. If the planner was manipulated into drafting a transfer
the user didn't request, the validator catches the mismatch.

- Runs in a separate LLM call with its own instruction isolation
- Never sees the planner's draft (prevents anchor bias)
- Compares recipient, account, amount, and note

### 2. Confirmation screen (human-in-the-loop)

Every critical action (`prepare_transfer`, `prepare_card_change`) is
displayed on a separate approval screen showing the exact details:
recipient, account number, amount. The user must review and confirm.

- The user can see if the recipient or amount is wrong
- No action executes without explicit user confirmation
- This is the primary social safeguard against LLM manipulation

### 3. Biometric signature (execution gate)

The `approve()` function in `src/lib/approval.ts` is the SOLE entry point
for executing banking mutations. It is only reachable after:
1. The user taps "Approve" on the confirmation screen
2. A biometric challenge (fingerprint/face) is presented
3. The biometric signature is verified

No code path from the chat handler or validator can reach `approve()`
directly. The approval controller's `propose()` function only stores the
draft — it never mutates state.

### 4. Least-privilege boundary

The planner (`chat.ts`) and validator (`validate.ts`) can ONLY return JSON
drafts/verdicts. They CANNOT import or call:
- `approval.ts` (propose, approve, reject)
- `BankContext` (transfer, setFrozen, proposeAction, approveAction)
- Any execution or mutation function

The only HTTP call they make is to the LLM inference endpoint
(`https://nano-gpt.com/api/v1`). Execution is reachable ONLY through the
client-side confirmation + biometric signature path.

## Summary

The deterministic layers (sanitiser, scope enforcer, instruction isolation,
output validation, fail-closed) are the FIRST line of defence — they catch
the most common and well-known attack patterns cheaply, without an LLM
call. But they are not and cannot be exhaustive. The REAL protection is the
defence-in-depth chain:

**Sanitiser → Scope enforcer → Instruction isolation → LLM → Output
validation → Validator (independent LLM) → Confirmation screen → Biometric
signature → Execution**

An attacker must bypass EVERY layer to execute an unauthorised transfer.
The deterministic layers make it harder and cheaper to block most attacks;
the validator, confirmation, and biometric layers catch what gets through.
