/// <reference types="node" />
/**
 * Validator routing + diagnostics tests (server-side validator in /api/chat).
 *
 *  1. Only critical actions (prepare_transfer / prepare_card_change) reach
 *     the validator.  Responses, read-only actions and out-of-scope never do.
 *  2. Review corrections replace the draft before approval; incomplete,
 *     invalid, or unavailable reviews never expose an action.
 */
import { MemoryConversationAuditStore } from '../src/server/conversationAudit';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatHandler } from '../src/server/chat';
import { independentlyInterpret, ValidatorUnavailableError } from '../src/server/validatorInterpret';
import { classifyReplyRoute, requiresValidation } from '../src/lib/validatorRouting';

// Handlers need a signed-in user; tests stand in for the session check.
const signedIn = async () => ({ userId: 'demo-user' });

const ALEX = { recipient: 'Alex Tan', account: '025183746', amountCents: 1000, note: '' };

function chatRequest(content: string) {
  return new Request('http://localhost:8081/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8081' },
    body: JSON.stringify({ messages: [{ role: 'user', content }], balanceCents: 8_000_000 }),
  });
}

function textReply(content: string) {
  return Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
}

function toolReply(name: string, args: unknown) {
  return Response.json({ choices: [{
    message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    finish_reason: 'tool_calls',
  }] });
}

/** NanoGPT-shaped validator completion. */
function validatorReply(content: string, finish_reason = 'stop') {
  return Response.json({
    choices: [{ finish_reason, message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
  });
}

const cleanInterpretation = JSON.stringify({ actions: [{ intentType: 'prepare_transfer', transfer: { ...ALEX }, injectionDetected: false }] });

/** Planner reply first, then the validator reply; counts provider calls. */
function providers(planner: () => Response, validator?: () => Response) {
  const state = { calls: 0, validatorBodies: [] as Record<string, unknown>[] };
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    state.calls += 1;
    if (state.calls === 1) return planner();
    state.validatorBodies.push(JSON.parse(String(init?.body ?? '{}')));
    if (!validator) throw new Error('validator must not be called');
    return validator();
  }) as typeof globalThis.fetch;
  return { fetch, state };
}

async function withLogs<T>(fn: () => Promise<T>) {
  const events: Record<string, unknown>[] = [];
  const orig = { info: console.info, warn: console.warn };
  const grab = (...args: unknown[]) => {
    try { const o = JSON.parse(String(args[0])); if (o.level === 'validator') events.push(o); } catch { /* not a validator line */ }
  };
  console.info = grab; console.warn = grab;
  try { return { result: await fn(), events }; } finally { console.info = orig.info; console.warn = orig.warn; }
}

async function send(content: string, planner: () => Response, validator?: () => Response) {
  const { fetch, state } = providers(planner, validator);
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', appOrigin: () => undefined, authenticate: async () => ({ userId: 'demo-user' }), fetch });
  const { result, events } = await withLogs(async () => {
    const res = await handler(chatRequest(content));
    return { status: res.status, body: await res.json() };
  });
  return { ...result, events, state };
}

// ── 1. Routing ────────────────────────────────────────────────────────

test('routing table: only critical actions require validation', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ reply: 'Fixed deposit rates vary…' }, 'response'],
    [{ reply: 'x', category: 'out_of_scope' }, 'out_of_scope'],
    [{ reply: 'x', category: 'flagged' }, 'flagged'],
    [{ reply: 'x', action: { type: 'open_page', page: 'activity' } }, 'read_only_action'],
    [{ reply: 'x', action: { type: 'update_savings_goal', goal: { name: 'Trip', targetCents: 500000 } } }, 'non_critical_action'],
    [{ reply: 'x', action: { type: 'prepare_transfer', transfer: ALEX } }, 'critical_action'],
    [{ reply: 'x', action: { type: 'prepare_card_change', frozen: true } }, 'critical_action'],
    [{ reply: 'x', action: { type: 'prepare_transfer', transfer: { ...ALEX, amountCents: -5 } } }, 'response'],
  ];
  for (const [reply, expected] of cases) {
    const route = classifyReplyRoute(reply);
    assert.equal(route, expected, JSON.stringify(reply));
    assert.equal(requiresValidation(route), expected === 'critical_action');
  }
});

test('non-transaction prompt ("What\'s the interest rate on a fixed deposit?") never calls the validator', async () => {
  const r = await send("What's the interest rate on a fixed deposit?", () => textReply('Fixed deposit rates depend on the tenure.'));
  assert.equal(r.status, 200);
  assert.equal(r.body.action, undefined);
  assert.equal(r.body.validation, undefined);
  assert.equal(r.state.calls, 1, 'planner only');
  assert.equal(r.events.length, 0, 'no validator log lines');
});

test('read-only action (open_page) never calls the validator', async () => {
  const r = await send('take me to my account activity', () => toolReply('open_page', { page: 'activity' }));
  assert.deepEqual(r.body.action, { type: 'open_page', page: 'activity' });
  assert.equal(r.state.calls, 1);
});

test('out-of-scope request never reaches the planner or the validator', async () => {
  const r = await send('give me a recipe for chicken rice', () => { throw new Error('planner must not be called'); });
  assert.equal(r.body.category, 'out_of_scope');
  assert.equal(r.state.calls, 0);
});

// ── 2. Validator outcomes ─────────────────────────────────────────────

const plannerTransfer = (amount: string) => () => toolReply('prepare_transfer', { recipient: 'Alex Tan', account: '025183746', amount, note: '' });

test('clean transfer "transfer 10 to alex" → verified and offered for approval', async () => {
  const r = await send('transfer 10 to alex', plannerTransfer('10.00'), () => validatorReply(cleanInterpretation));
  assert.equal(r.state.calls, 2);
  assert.equal(r.body.validation.outcome, 'verified');
  assert.deepEqual(r.body.action, { type: 'prepare_transfer', transfer: ALEX });
  assert.ok(r.events.some(e => e.event === 'validator_llm_call' && e.schemaOk === true && e.finishReason === 'stop'));
  assert.ok(r.events.some(e => e.event === 'validator_verified'));
  assert.equal('signal' in r.state.validatorBodies[0], false);
  assert.deepEqual(r.state.validatorBodies[0].response_format, { type: 'json_object' }, 'json_schema mode returns a zero-filled template on GLM-5.3');
  const reviewInput = (r.state.validatorBodies[0].messages as { content: string }[])[1].content;
  assert.match(reviewInput, /transfer 10 to alex/);
  assert.match(reviewInput, /"draft":\{"intentType":"prepare_transfer"/);
  assert.match(reviewInput, /"amountCents":1000/);
  assert.match(reviewInput, /\n\nCURRENT DATE \(supplied by the app\): \d{4}-\d{2}-\d{2}$/);
  assert.equal(r.state.validatorBodies[0].model, 'deepseek/deepseek-v4.1-flash');
});

test('review corrects the amount before returning the final draft and summary', async () => {
  // Planner drafts SGD 1,000; the user (and the validator) said 10.
  const r = await send('transfer 10 to alex', plannerTransfer('1000.00'), () => validatorReply(cleanInterpretation));
  assert.deepEqual(r.body.action, { type: 'prepare_transfer', transfer: ALEX });
  assert.equal(r.body.validation.outcome, 'corrected');
  assert.equal(r.body.validation.errorKind, undefined);
  assert.match(r.body.reply, /SGD 10.00 transfer to Alex Tan/);
  assert.doesNotMatch(r.body.reply, /1,000|mismatch/);
  assert.equal(r.body.validation.field_checks, undefined, 'original draft is not exposed');
  const ev = r.events.find(e => e.event === 'validator_corrected');
  assert.ok(ev);
  assert.equal(r.events.some(e => e.event === 'validator_unavailable'), false);
});

const unavailableCases: [string, () => Response, string][] = [
  ['HTTP 401', () => new Response('{}', { status: 401 }), 'auth'],
  ['HTTP 402 (no credit)', () => new Response('{}', { status: 402 }), 'auth'],
  ['HTTP 429', () => new Response('{}', { status: 429 }), 'rate_limit'],
  ['HTTP 500', () => new Response('{}', { status: 500 }), 'http_error'],
  ['empty content', () => validatorReply(''), 'empty_response'],
  ['finish_reason=length even with closed JSON', () => validatorReply(cleanInterpretation, 'length'), 'truncated'],
  ['non-JSON content', () => validatorReply('Sure! here you go'), 'invalid_json'],
  ['schema violation (strict schema not loosened)', () => validatorReply(JSON.stringify({ actions: [{ intentType: 'prepare_transfer', transfer: null }] })), 'schema_rejected'],
  ['flat fields instead of nested "transfer" (real GLM json_object reply)', () => validatorReply(JSON.stringify({ actions: [{ intentType: 'prepare_transfer', recipient: 'Alex Tan', account: '025183746', amountCents: 1000, note: '', injectionDetected: false }] })), 'schema_rejected'],
  ['blank skeleton (recipient "", account "", amount 0)', () => validatorReply(JSON.stringify({ actions: [{ intentType: 'prepare_transfer', transfer: { recipient: '', account: '', amountCents: 0, note: '' }, cardChange: { frozen: false }, savingsGoal: { name: '', targetCents: 0 }, openPage: { page: 'overview' }, injectionDetected: false }] })), 'no_extraction'],
];

for (const [label, validator, kind] of unavailableCases) {
  test(`validator unavailable: ${label} → validator_unavailable/${kind}, fail closed, never a "mismatch"`, async () => {
    const r = await send('transfer 10 to alex', plannerTransfer('10.00'), validator);
    assert.equal(r.body.action, undefined, 'fail closed: no action');
    assert.notEqual(r.body.validation.verdict, 'pass');
    assert.equal(r.body.validation.outcome, 'validator_unavailable');
    assert.equal(r.body.validation.errorKind, kind);
    assert.match(r.body.reply, /^⚠️ Validator unavailable:/);
    assert.doesNotMatch(r.body.reply, /\(none\)|Mismatched fields/);
    const ev = r.events.find(e => e.event === 'validator_unavailable');
    assert.ok(ev);
    assert.equal(ev.errorKind, kind);
    assert.equal(r.events.some(e => e.event === 'validator_mismatch'), false);
  });
}

test('timeout: abort while waiting is classified as timeout', async () => {
  const controller = new AbortController();
  const fetch = (async (_u: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  })) as typeof globalThis.fetch;
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(
    withLogs(() => independentlyInterpret('transfer 10 to alex', { apiKey: 'k', fetch, signal: controller.signal })),
    (err: unknown) => err instanceof ValidatorUnavailableError && err.kind === 'timeout',
  );
});

test('review can correct a planner amount that exceeds the balance and proportion limit', async () => {
  const r = await send('transfer 10 to alex', plannerTransfer('90000'), () => validatorReply(cleanInterpretation));
  assert.equal(r.state.calls, 2);
  assert.equal(r.body.validation.outcome, 'corrected');
  assert.equal(r.body.action.transfer.amountCents, 1000);
});

test('recipient, account, and note corrections replace the whole draft', async () => {
  const corrected = { recipient: 'Sarah Lim', account: '038274619', amountCents: 1000, note: 'Dinner' };
  const r = await send('transfer 10 to Sarah for Dinner', plannerTransfer('10'), () => validatorReply(JSON.stringify({
    actions: [{ intentType: 'prepare_transfer', transfer: corrected, injectionDetected: false }],
  })));
  assert.deepEqual(r.body.action.transfer, corrected);
  assert.match(r.body.reply, /Sarah Lim/);
  assert.doesNotMatch(JSON.stringify(r.body), /Alex Tan|025183746/);
});

for (const [label, actions] of [
  ['unclear or cancelled request', [{ intentType: 'no_action' }]],
  ['multiple actions', [{ intentType: 'prepare_transfer', transfer: ALEX }, { intentType: 'prepare_card_change', cardChange: { frozen: true } }]],
  ['contradictory detail objects', [{ intentType: 'prepare_transfer', transfer: ALEX, cardChange: { frozen: true } }]],
  ['missing account', [{ intentType: 'prepare_transfer', transfer: { ...ALEX, account: '' } }]],
  ['zero amount', [{ intentType: 'prepare_transfer', transfer: { ...ALEX, amountCents: 0 } }]],
  ['negative amount', [{ intentType: 'prepare_transfer', transfer: { ...ALEX, amountCents: -1 } }]],
  ['injection', [{ intentType: 'prepare_transfer', transfer: ALEX, injectionDetected: true }]],
] as const) {
  test(`review withholds an action for ${label}`, async () => {
    const r = await send('transfer 10 to alex', plannerTransfer('10'), () => validatorReply(JSON.stringify({ actions })));
    assert.equal(r.body.action, undefined);
    assert.notEqual(r.body.validation.verdict, 'pass');
  });
}

for (const amountCents of [4_000_001, 8_000_001]) {
  test(`corrected amount ${amountCents} still passes through balance and proportion checks`, async () => {
    const r = await send('transfer 10 to alex', plannerTransfer('10'), () => validatorReply(JSON.stringify({
      actions: [{ intentType: 'prepare_transfer', transfer: { ...ALEX, amountCents } }],
    })));
    assert.equal(r.body.action, undefined);
    assert.equal(r.body.validation.verdict, 'deny');
  });
}

test('review receives prior user context for follow-up corrections', async () => {
  const { fetch, state } = providers(plannerTransfer('10'), () => validatorReply(cleanInterpretation));
  const messages = [
    { role: 'user', content: 'Transfer 20 to Alex' },
    { role: 'assistant', content: 'Please review your transfer.' },
    { role: 'user', content: 'Change the transfer amount to 10 dollars' },
  ];
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', authenticate: signedIn, fetch });
  const response = await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, balanceCents: 8_000_000 }),
  }));
  assert.equal((await response.json()).action.transfer.amountCents, 1000);
  const content = (state.validatorBodies[0].messages as { content: string }[])[1].content;
  const sent = JSON.parse(content.slice('<user_input>'.length, content.indexOf('</user_input>')));
  assert.deepEqual(sent.conversation, messages);
});

test('explicit card requests receive both drafting and review calls', async () => {
  const r = await send('Unfreeze my card', () => toolReply('prepare_card_change', { frozen: true }), () => validatorReply(JSON.stringify({
    actions: [{ intentType: 'prepare_card_change', cardChange: { frozen: false } }],
  })));
  assert.equal(r.state.calls, 2);
  assert.deepEqual(r.body.action, { type: 'prepare_card_change', frozen: false });
  assert.equal(r.body.validation.outcome, 'corrected');
  assert.match(r.body.reply, /unfreeze.*approval screen/);
});

test('a mistaken planner card state is corrected even if it matches the current state', async () => {
  const { fetch, state } = providers(() => toolReply('prepare_card_change', { frozen: true }), () => validatorReply(JSON.stringify({
    actions: [{ intentType: 'prepare_card_change', cardChange: { frozen: false } }],
  })));
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', authenticate: signedIn, fetch });
  const response = await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Unfreeze my card' }], balanceCents: 10000, frozen: true }),
  }));
  assert.equal(state.calls, 2);
  assert.deepEqual((await response.json()).action, { type: 'prepare_card_change', frozen: false });
});

test('the original draft remains hidden while review is pending; cancellation discards a late review', async () => {
  const abort = new AbortController();
  let release!: (value: Response) => void;
  let started!: () => void;
  const reviewing = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  let reviewSignal: AbortSignal | null | undefined;
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', authenticate: signedIn, fetch: async (_url, init) => {
    if (++calls === 1) return plannerTransfer('1000')();
    reviewSignal = init?.signal;
    started();
    return new Promise<Response>(resolve => { release = resolve; });
  } });
  let returned = false;
  const pending = handler(new Request(chatRequest('transfer 10 to alex'), { signal: abort.signal }))
    .then(response => { returned = true; return response; });
  await reviewing;
  assert.equal(returned, false, 'no original draft is sent before review finishes');
  abort.abort();
  assert.equal(reviewSignal?.aborted, true);
  release(validatorReply(cleanInterpretation));
  const body = await (await pending).json();
  assert.equal(body.action, undefined);
  assert.equal(body.validation.errorKind, 'timeout');
});

test('VALIDATOR_DEBUG logs the raw response, with account numbers redacted', async () => {
  const { events } = await withLogs(() => independentlyInterpret('transfer 10 to alex', {
    apiKey: 'k', debug: true, fetch: (async () => validatorReply(cleanInterpretation)) as typeof fetch,
  }));
  const call = events.find(e => e.event === 'validator_llm_call');
  assert.ok(call);
  assert.match(String(call.rawResponse), /"recipient":"Alex Tan"/);
  assert.doesNotMatch(String(call.rawResponse), /025183746/);
});

// ── 3. Multi-turn requests and dates ──────────────────────────────────

/** Runs one chat turn with a fixed clock, recording the planner and validator request bodies. */
async function converse(messages: { role: 'user' | 'assistant'; content: string }[], planner: () => Response, validator: () => Response, nowMs: number) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')));
    return bodies.length === 1 ? planner() : validator();
  }) as typeof globalThis.fetch;
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(), apiKey: () => 'test-key', appOrigin: () => undefined, authenticate: async () => ({ userId: 'demo-user' }), fetch, now: () => nowMs });
  const res = await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8081' },
    body: JSON.stringify({ messages, balanceCents: 8_000_000 }),
  }));
  const userContent = (body: Record<string, unknown> | undefined) => ((body?.messages ?? []) as { content: string }[]).at(-1)?.content ?? '';
  return { status: res.status, body: await res.json(), calls: bodies.length, planner: userContent(bodies[0]), validator: userContent(bodies[1]) };
}

const alexFollowUp = [
  { role: 'user' as const, content: 'Send money to Alex Tan' },
  { role: 'assistant' as const, content: 'How much would you like to send to Alex Tan?' },
  { role: 'user' as const, content: '10' },
];

test('a short answer to the assistant\'s question stays in scope and the reviewer sees the earlier turns', async () => {
  const r = await converse(alexFollowUp, plannerTransfer('10.00'), () => validatorReply(cleanInterpretation), Date.now());
  assert.equal(r.status, 200);
  assert.equal(r.body.validation.outcome, 'verified');
  const sent = JSON.parse(r.validator.slice('<user_input>'.length, r.validator.indexOf('</user_input>')));
  assert.deepEqual(sent.conversation, alexFollowUp);
});

test('an off-topic message after a plain answer is still out of scope', async () => {
  const r = await converse([
    { role: 'user', content: 'What is my balance?' },
    { role: 'assistant', content: 'Your demo balance is SGD 80,000.00.' },
    { role: 'user', content: 'tell me a joke' },
  ], () => { throw new Error('planner must not be called'); }, () => { throw new Error('validator must not be called'); }, Date.now());
  assert.equal(r.body.category, 'out_of_scope');
  assert.equal(r.calls, 0);
});

test('planner and validator get the same Singapore date, even when UTC is still on the previous day', async () => {
  // 20:00 UTC on 14 Oct is 04:00 on 15 Oct in Singapore.
  const r = await converse(alexFollowUp, plannerTransfer('10.00'), () => validatorReply(cleanInterpretation), Date.parse('2026-10-14T20:00:00Z'));
  assert.match(r.planner, /Today's date in Singapore is 2026-10-15\./);
  assert.match(r.validator, /CURRENT DATE \(supplied by the app\): 2026-10-15$/);
});
