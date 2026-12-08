/**
 * Simulated US stock market: exact money maths, market hours, signed quotes,
 * the HTTP routes, the gateway's quote/market checks, chat orders, the draft
 * reviewer (stock orders and recurring transfers) and the approval controller.
 */
process.env.BIOMETRIC_STORE = 'local';
// Most tests here cover real NYSE hours; the default 24/7 demo hours are tested at the end.
process.env.MARKET_HOURS = 'nyse';

import { MemoryConversationAuditStore } from '../src/server/conversationAudit';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatShares, isStockOrderPayload, parseShareUnits, sgdCentsForShares, sgdCentsForUsdCents, shareUnitsForAmount, usdCentsForShares,
  type StockOrderPayload,
} from '../src/lib/market';
import { marketStatus } from '../src/server/market/hours';
import { checkStockOrder, issueQuote, orderFromQuote, QUOTE_TTL_MS, verifyQuote } from '../src/server/market/quotes';
import { currentPrice, findCompany, marketSnapshot } from '../src/server/market/simulated';
import { createQuoteHandler, createStocksHandler } from '../src/server/market/http';
import { createBiometricGateway } from '../src/server/biometric/gateway';
import { MemoryAuditLog } from '../src/server/biometric/audit';
import { MemoryDeviceKeyStore, MemoryEphemeralStore } from '../src/server/biometric/stores';
import { SimulatedSigner } from '../src/server/biometric/simulatedSigner';
import { RECEIPT_TTL_MS, type GatewayDraft } from '../src/lib/biometric/protocol';
import { createChatHandler } from '../src/server/chat';
import { createApprovalController } from '../src/lib/approval';

const SECRET = 'test-quote-secret-0123456789abcdef0123456789abcdef';
// Wed 14 Oct 2026, 11:00 New York: open.  Sat 17 Oct: closed until Mon 19 Oct 9:30.
const OPEN = Date.parse('2026-10-14T15:00:00Z');
const WEEKEND = Date.parse('2026-10-17T15:00:00Z');
const signedIn = async () => ({ userId: 'demo-user' });

// ── Exact maths ──────────────────────────────────────────────────────────

test('conversions are exact integer maths, rounded once, and money amounts buy whole share units rounding down', () => {
  // 2.5 shares at USD 184.50 = USD 461.25; × 1.35 = SGD 622.6875 → 622.69.
  assert.equal(usdCentsForShares(18_450, 25_000), 46_125);
  assert.equal(sgdCentsForShares(18_450, 25_000, 1_350_000), 62_269);
  assert.equal(sgdCentsForUsdCents(10_000, 1_350_000), 13_500);
  // SGD 200 at USD 184.50 / 1.35 → 0.8029... shares, rounded DOWN so it never costs more than 200.
  const units = shareUnitsForAmount({ type: 'sgd', cents: 20_000 }, 18_450, 1_350_000);
  assert.equal(units, 8_029);
  assert.ok(sgdCentsForShares(18_450, units, 1_350_000) <= 20_000);
  assert.equal(shareUnitsForAmount({ type: 'usd', cents: 18_450 }, 18_450, 1_350_000), 10_000);
  // Huge values stay exact (the intermediate product exceeds 2^53).
  // 99,999,999 × 9,999,999,999 × 1,999,999 / 10^10 = 199,999,897,980,001.01… (checked with BigInt).
  assert.equal(sgdCentsForShares(99_999_999, 9_999_999_999, 1_999_999), 199_999_897_980_001);
});

test('share quantities parse to 4 decimals and format without trailing zeros', () => {
  assert.equal(parseShareUnits('0.3754'), 3_754);
  assert.equal(parseShareUnits('2'), 20_000);
  assert.equal(parseShareUnits('.5'), 5_000);
  for (const bad of ['', '1.23456', '-1', '1e3', '1,000', 'abc']) assert.equal(parseShareUnits(bad), null, bad);
  assert.equal(formatShares(3_754), '0.3754');
  assert.equal(formatShares(20_000), '2');
  assert.equal(formatShares(12_500), '1.25');
});

// ── Market hours ─────────────────────────────────────────────────────────

test('the market is open on weekday trading hours and closed outside them, with New York and Singapore reopening times', () => {
  assert.deepEqual(marketStatus(OPEN), { open: true, closesAt: Date.parse('2026-10-14T20:00:00Z') });
  const weekend = marketStatus(WEEKEND);
  assert.equal(weekend.open, false);
  assert.ok(!weekend.open);
  assert.equal(weekend.opensAt, Date.parse('2026-10-19T13:30:00Z'));
  assert.equal(weekend.message, 'The US stock market is closed. It reopens Mon, 19 Oct, 9:30 am New York time (Mon, 19 Oct, 9:30 pm Singapore time).');
  // Before the open on a trading day: later the same day.  At 16:00 sharp: closed.
  assert.equal((marketStatus(Date.parse('2026-10-14T13:29:00Z')) as { opensAt: number }).opensAt, Date.parse('2026-10-14T13:30:00Z'));
  assert.equal(marketStatus(Date.parse('2026-10-14T20:00:00Z')).open, false);
});

test('NYSE holidays and the standard-time switch are respected', () => {
  // Thanksgiving: closed all day; reopens Friday at 9:30 EST (14:30 UTC).
  const thanksgiving = marketStatus(Date.parse('2026-11-26T15:00:00Z'));
  assert.ok(!thanksgiving.open);
  assert.equal(thanksgiving.opensAt, Date.parse('2026-11-27T14:30:00Z'));
  assert.match(thanksgiving.message, /Fri, 27 Nov, 9:30 am New York time \(Fri, 27 Nov, 10:30 pm Singapore time\)/);
  // New Year's Eve after the close: skips the 1 Jan holiday and the weekend.
  const newYear = marketStatus(Date.parse('2026-12-31T21:00:00Z'));
  assert.ok(!newYear.open);
  assert.equal(newYear.opensAt, Date.parse('2027-01-04T14:30:00Z'));
});

// ── Simulated prices ─────────────────────────────────────────────────────

test('simulated prices are deterministic, move while open and stay at the last close while closed', () => {
  const mrln = findCompany('mrln')!;
  assert.equal(mrln.symbol, 'MRLN');
  assert.equal(currentPrice(mrln, OPEN), currentPrice(mrln, OPEN));
  assert.notEqual(currentPrice(mrln, OPEN), currentPrice(mrln, OPEN + 7 * 60_000));
  const friClose = Date.parse('2026-10-16T20:00:00Z');
  assert.equal(currentPrice(mrln, WEEKEND), currentPrice(mrln, friClose));
  assert.equal(currentPrice(mrln, WEEKEND + 3_600_000), currentPrice(mrln, friClose));
  const snapshot = marketSnapshot(OPEN);
  assert.equal(snapshot.stocks.length, 10);
  assert.ok(snapshot.stocks.every(s => s.priceUsdCents > 0 && s.sparkline.length === 12));
  assert.equal(findCompany('AAPL'), undefined, 'only fictional companies are listed');
});

// ── Signed quotes ────────────────────────────────────────────────────────

const order = (overrides: Partial<StockOrderPayload> = {}, at = OPEN): StockOrderPayload => ({
  ...orderFromQuote(issueQuote('MRLN', at, SECRET)!, 'buy', 10_000), ...overrides,
});

test('a quote verifies only with the right secret and unchanged contents', () => {
  const quote = issueQuote('MRLN', OPEN, SECRET)!;
  assert.equal(quote.expiresAt, OPEN + QUOTE_TTL_MS);
  assert.deepEqual(verifyQuote(quote.token, SECRET)?.priceUsdCents, quote.priceUsdCents);
  assert.equal(verifyQuote(quote.token, 'another-secret-another-secret-another-secret'), null);
  const [body, signature] = quote.token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), priceUsdCents: 1 })).toString('base64url');
  assert.equal(verifyQuote(`${forged}.${signature}`, SECRET), null);
  assert.equal(issueQuote('NOPE', OPEN, SECRET), null);
});

test('an order must match its signed quote, be within the quote time and be placed while the market is open', () => {
  const good = order();
  assert.ok(isStockOrderPayload(good));
  assert.equal(checkStockOrder(good, 'challenge', OPEN, SECRET), null);
  assert.equal(checkStockOrder({ ...good, priceUsdCents: 1 }, 'challenge', OPEN, SECRET), 'quote_invalid');
  assert.equal(checkStockOrder({ ...good, fxRateMicros: 1 }, 'challenge', OPEN, SECRET), 'quote_invalid');
  assert.equal(checkStockOrder({ ...good, symbol: 'KOPI' }, 'challenge', OPEN, SECRET), 'quote_invalid');
  assert.equal(checkStockOrder(good, 'challenge', OPEN, null), 'quote_invalid', 'no secret configured fails closed');
  // Expired at challenge, but a signed order may still settle within the receipt lifetime.
  assert.equal(checkStockOrder(good, 'challenge', good.quoteExpiresAt, SECRET), 'quote_expired');
  assert.equal(checkStockOrder(good, 'redeem', good.quoteExpiresAt + RECEIPT_TTL_MS - 1, SECRET), null);
  assert.equal(checkStockOrder(good, 'redeem', good.quoteExpiresAt + RECEIPT_TTL_MS, SECRET), 'quote_expired');
  // Quoted 30 s before the close; the market closes before it settles.
  const late = order({}, Date.parse('2026-10-14T19:59:30Z'));
  assert.equal(checkStockOrder(late, 'redeem', Date.parse('2026-10-14T20:00:10Z'), SECRET), 'market_closed');
});

// ── HTTP routes ──────────────────────────────────────────────────────────

const get = (token?: string) => new Request('http://localhost/api/market/stocks', { headers: token ? { 'X-Session-Token': token } : {} });
const postQuote = (symbol: unknown) => new Request('http://localhost/api/market/quote', { method: 'POST', body: JSON.stringify({ symbol }) });

test('market routes need a signed-in user', async () => {
  const stocks = await createStocksHandler()(get());
  assert.equal(stocks.status, 401);
  assert.equal(stocks.headers.get('WWW-Authenticate'), 'Session');
  assert.equal((await createQuoteHandler({ secret: () => SECRET })(postQuote('MRLN'))).status, 401);
});

test('quotes are refused while the market is closed, with the reopening time, and issued while open', async () => {
  const closed = await createQuoteHandler({ authenticate: signedIn, secret: () => SECRET, now: () => WEEKEND })(postQuote('MRLN'));
  assert.equal(closed.status, 409);
  const body = await closed.json();
  assert.equal(body.reason, 'market_closed');
  assert.match(body.error, /reopens Mon, 19 Oct, 9:30 am New York time/);

  const open = await createQuoteHandler({ authenticate: signedIn, secret: () => SECRET, now: () => OPEN })(postQuote('mrln'));
  assert.equal(open.status, 200);
  const { quote } = await open.json();
  assert.equal(quote.symbol, 'MRLN');
  assert.ok(verifyQuote(quote.token, SECRET));

  assert.equal((await createQuoteHandler({ authenticate: signedIn, secret: () => SECRET, now: () => OPEN })(postQuote('ZZZZ'))).status, 404);
  assert.equal((await createQuoteHandler({ authenticate: signedIn, secret: () => null, now: () => OPEN })(postQuote('MRLN'))).status, 503);
  const snapshot = await (await createStocksHandler({ authenticate: signedIn, now: () => WEEKEND })(get())).json();
  assert.equal(snapshot.status.open, false);
  assert.equal(snapshot.simulated, true);
});

// ── Gateway: quote and market checks around Face ID ──────────────────────

async function gatewayAt(clock: { now: number }) {
  const signer = new SimulatedSigner();
  const gateway = createBiometricGateway({
    keys: new MemoryDeviceKeyStore(), ephemeral: new MemoryEphemeralStore(), audit: new MemoryAuditLog(),
    allowSimulated: true, now: () => clock.now,
    checkDraft: (draft, phase, at) => draft.type === 'prepare_stock_order' ? checkStockOrder(draft.order, phase, at, SECRET) : null,
  });
  const key = await signer.enroll();
  assert.ok((await gateway.enroll({ userId: 'demo-user', deviceId: 'dev', ...key, signerKind: 'simulated' })).ok);
  const sign = async (draft: GatewayDraft) => {
    const c = await gateway.issueChallenge({ userId: 'demo-user', deviceId: 'dev', draft });
    if (!c.ok) return c;
    return gateway.execute({ challengeId: c.challengeId, userId: 'demo-user', deviceId: 'dev', draft, signature: await signer.sign(c.challenge) });
  };
  return { gateway, sign };
}

test('the gateway refuses a stock order with a forged price, and one that settles after the market closed', async () => {
  const clock = { now: OPEN };
  const { gateway, sign } = await gatewayAt(clock);
  assert.deepEqual(await sign({ type: 'prepare_stock_order', order: { ...order(), priceUsdCents: 1 } }), { ok: false, reason: 'quote_invalid' });

  clock.now = Date.parse('2026-10-14T19:59:30Z');
  const late = order({}, clock.now);
  const draft: GatewayDraft = { type: 'prepare_stock_order', order: late };
  const executed = await sign(draft);
  assert.ok(executed.ok, JSON.stringify(executed));
  clock.now = Date.parse('2026-10-14T20:00:05Z');
  assert.deepEqual(await gateway.redeem({ receiptId: executed.receipt.receiptId, userId: 'demo-user', deviceId: 'dev', draft }), { ok: false, reason: 'market_closed' });
});

test('the gateway signs and settles a genuine order while the market is open', async () => {
  const clock = { now: OPEN };
  const { gateway, sign } = await gatewayAt(clock);
  const draft: GatewayDraft = { type: 'prepare_stock_order', order: order() };
  const executed = await sign(draft);
  assert.ok(executed.ok);
  assert.deepEqual(await gateway.redeem({ receiptId: executed.receipt.receiptId, userId: 'demo-user', deviceId: 'dev', draft }), { ok: true });
});

// ── Chat: planner tool, market hours and the reviewer ────────────────────

const toolCall = (name: string, args: unknown) => Response.json({ choices: [{
  message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
  finish_reason: 'tool_calls',
}] });
const review = (action: unknown) => Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ actions: [action] }) } }] });

async function chat(content: string, planner: Response, reviewer: Response | null, nowMs: number, extra: Record<string, unknown> = {}) {
  let calls = 0;
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(),
    apiKey: () => 'k', appOrigin: () => undefined, authenticate: signedIn, quoteSecret: () => SECRET, now: () => nowMs,
    fetch: async () => { calls += 1; if (calls === 1) return planner; if (!reviewer) throw new Error('reviewer must not be called'); return reviewer; },
  });
  const res = await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content }], balanceCents: 8_000_000, ...extra }),
  }));
  return { status: res.status, body: await res.json(), calls };
}

test('chat prepares a quoted stock order from an SGD amount and the reviewer verifies it', async () => {
  const args = { side: 'buy', symbol: 'MRLN', amount: '200', amountType: 'sgd' };
  const r = await chat('Buy SGD 200 of MRLN', toolCall('prepare_stock_order', args), review({ intentType: 'prepare_stock_order', stockOrder: args, injectionDetected: false }), OPEN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.validation.outcome, 'verified');
  const o = r.body.action.order;
  assert.equal(r.body.action.type, 'prepare_stock_order');
  assert.ok(isStockOrderPayload(o));
  assert.equal(checkStockOrder(o, 'challenge', OPEN, SECRET), null, 'the order carries a genuine signed quote');
  assert.ok(sgdCentsForShares(o.priceUsdCents, o.shareUnits, o.fxRateMicros) <= 20_000);
  assert.match(r.body.reply, /separate approval screen/);
});

test('chat orders are refused while the market is closed, with the reopening time, before any review', async () => {
  const r = await chat('Buy 1 share of MRLN', toolCall('prepare_stock_order', { side: 'buy', symbol: 'MRLN', amount: '1', amountType: 'shares' }), null, WEEKEND);
  assert.equal(r.body.action, undefined);
  assert.match(r.body.reply, /market is closed\. It reopens Mon, 19 Oct, 9:30 am New York time \(Mon, 19 Oct, 9:30 pm Singapore time\)/);
});

test('chat cannot sell more than the user holds or buy unlisted companies', async () => {
  const holdings = [{ symbol: 'MRLN', shareUnits: 5_000, costSgdCents: 12_000 }];
  const sell = await chat('Sell 1 MRLN', toolCall('prepare_stock_order', { side: 'sell', symbol: 'MRLN', amount: '1', amountType: 'shares' }), null, OPEN, { holdings });
  assert.equal(sell.body.action, undefined);
  assert.match(sell.body.reply, /You hold 0\.5 MRLN shares/);
  const unlisted = await chat('Buy 1 share of AAPL', toolCall('prepare_stock_order', { side: 'buy', symbol: 'AAPL', amount: '1', amountType: 'shares' }), null, OPEN);
  assert.match(unlisted.body.reply, /AAPL is not listed/);
});

test('the reviewer can re-size an order at the same signed price but cannot switch it to another stock', async () => {
  const planner = { side: 'buy', symbol: 'MRLN', amount: '1', amountType: 'shares' };
  const corrected = await chat('Buy 2 shares of MRLN', toolCall('prepare_stock_order', planner),
    review({ intentType: 'prepare_stock_order', stockOrder: { ...planner, amount: '2' }, injectionDetected: false }), OPEN);
  assert.equal(corrected.body.validation.outcome, 'corrected');
  assert.equal(corrected.body.action.order.shareUnits, 20_000);
  assert.equal(checkStockOrder(corrected.body.action.order, 'challenge', OPEN, SECRET), null);

  const switched = await chat('Buy 1 share of MRLN', toolCall('prepare_stock_order', planner),
    review({ intentType: 'prepare_stock_order', stockOrder: { ...planner, symbol: 'KOPI' }, injectionDetected: false }), OPEN);
  assert.equal(switched.body.action, undefined);
  assert.equal(switched.body.validation.verdict, 'freeze_ambiguity');
});

test('a recurring transfer from chat passes the reviewer instead of always asking to restate (#27)', async () => {
  // A start date 30 days ahead, so the test never falls into the past (the app refuses past start dates).
  const nextDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const transfer = { recipient: 'Alex Tan', account: '025183746', amount: '25.00', note: '', recurrence: 'monthly', nextDate };
  const r = await chat('Send Alex Tan $25 every month', toolCall('prepare_recurring_transfer', transfer),
    review({ intentType: 'prepare_recurring_transfer', recurringTransfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 2500, note: '', recurrence: 'monthly', nextDate }, injectionDetected: false }),
    OPEN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.validation.verdict, 'pass');
  assert.deepEqual(r.body.action, { type: 'prepare_recurring_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 2500, note: '', recurrence: 'monthly', nextDate } });
});

// ── Approval controller ──────────────────────────────────────────────────

test('stock orders need approval and a receipt, and sells are limited to holdings', async () => {
  let held = 0;
  let commits = 0;
  const controller = createApprovalController({
    now: () => OPEN, getBalanceCents: () => 8_000_000, getHoldingUnits: () => held,
    commit: async () => { commits += 1; return true; },
  });
  const sell = order({ side: 'sell' });
  assert.equal(controller.propose({ type: 'prepare_stock_order', order: sell }), null, 'cannot sell shares you do not hold');
  held = 10_000;
  const pending = controller.propose({ type: 'prepare_stock_order', order: sell });
  assert.ok(pending);
  assert.equal((await controller.approve(pending.id, null)).status, 'failed', 'no receipt, nothing happens');
  assert.equal(commits, 0);
  const again = controller.propose({ type: 'prepare_stock_order', order: order() })!;
  const receipt = { receiptId: 'rc', draftHash: 'h', userId: 'demo-user', deviceId: 'dev', signerKind: 'simulated' as const, issuedAt: OPEN, expiresAt: OPEN + 60_000 };
  const done = await controller.approve(again.id, receipt);
  assert.equal(done.status, 'completed');
  assert.match(done.message, /Bought 1 MRLN shares for SGD/);
  assert.equal(commits, 1);
});

// ── Follow-up fixes from the live test ───────────────────────────────────

test('sells by money round to the nearest share unit and never above the holding; buys still round down', async () => {
  const { orderShareUnits } = await import('../src/lib/market');
  // SGD 100 at USD 190.44 × 1.3548 = 0.38758… shares (checked with BigInt): a buy floors to 3875, a sell rounds to 3876.
  assert.equal(orderShareUnits('buy', { type: 'sgd', cents: 10_000 }, 19_044, 1_354_800), 3_875);
  assert.equal(orderShareUnits('sell', { type: 'sgd', cents: 10_000 }, 19_044, 1_354_800), 3_876);
  // The sell lands closer to SGD 100 than the buy rounding would.
  assert.ok(Math.abs(sgdCentsForShares(19_044, 3_876, 1_354_800) - 10_000) < Math.abs(sgdCentsForShares(19_044, 3_875, 1_354_800) - 10_000));
  // Selling "the whole value" whose nearest unit is one above the holding sells exactly the holding.
  assert.equal(orderShareUnits('sell', { type: 'sgd', cents: 10_000 }, 19_044, 1_354_800, 3_875), 3_875);
});

test('a 50% refusal of an amount the user typed is answered without waiting for the AI review', async () => {
  const transfer = await chat('Send Sarah Lim $50,000', toolCall('prepare_transfer', { recipient: 'Sarah Lim', account: '038274619', amount: '50000', note: '' }), null, OPEN);
  assert.equal(transfer.calls, 1, 'planner only: the reviewer was never called');
  assert.equal(transfer.body.validation.verdict, 'deny');
  assert.match(transfer.body.reply, /1800-555-0182/);
  // A stock order holds shares, not the typed amount, so its refusal comes after the review.
  const args = { side: 'buy', symbol: 'NOVA', amount: '50000', amountType: 'sgd' };
  const buy = await chat('Buy SGD 50000 of NOVA', toolCall('prepare_stock_order', args), review({ intentType: 'prepare_stock_order', stockOrder: args, injectionDetected: false }), OPEN);
  assert.equal(buy.calls, 2);
  assert.equal(buy.body.validation.verdict, 'deny');
  assert.match(buy.body.reply, /1800-555-0182/);
});

test('a chat stock order gets a fresh quote after the review, so the full price hold starts at the approval screen', async () => {
  let time = OPEN;
  let calls = 0;
  const args = { side: 'buy', symbol: 'MRLN', amount: '1', amountType: 'shares' };
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(),
    apiKey: () => 'k', appOrigin: () => undefined, authenticate: signedIn, quoteSecret: () => SECRET, now: () => time,
    fetch: async () => {
      calls += 1;
      if (calls === 1) return toolCall('prepare_stock_order', args);
      time += 40_000; // the review takes 40 s
      return review({ intentType: 'prepare_stock_order', stockOrder: args, injectionDetected: false });
    },
  });
  const res = await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Buy 1 MRLN' }], balanceCents: 8_000_000 }),
  }));
  const body = await res.json();
  assert.equal(body.validation.outcome, 'verified');
  assert.equal(body.action.order.quoteExpiresAt, OPEN + 40_000 + QUOTE_TTL_MS);
  assert.equal(checkStockOrder(body.action.order, 'challenge', time, SECRET), null);
});

test('the reviewer is told that a stated purpose such as "for lunch" is the transfer note', async () => {
  const transfer = { recipient: 'Alex Tan', account: '025183746', amount: '25', note: 'lunch' };
  let reviewPrompt = '';
  const handler = createChatHandler({ audit: new MemoryConversationAuditStore(),
    apiKey: () => 'k', appOrigin: () => undefined, authenticate: signedIn, quoteSecret: () => SECRET, now: () => OPEN,
    fetch: async (_url, init) => {
      const payload = JSON.parse(String(init?.body));
      if (payload.tools) return toolCall('prepare_transfer', transfer);
      reviewPrompt = payload.messages[0].content;
      return review({ intentType: 'prepare_transfer', transfer: { recipient: 'Alex Tan', account: '025183746', amountCents: 2500, note: 'lunch' }, injectionDetected: false });
    },
  });
  const body = await (await handler(new Request('http://localhost:8081/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Send Alex Tan $25 for lunch' }], balanceCents: 8_000_000 }),
  }))).json();
  assert.match(reviewPrompt, /"for lunch" → "lunch"/);
  assert.equal(body.action.transfer.note, 'lunch');
  assert.equal(body.validation.outcome, 'verified');
});

// ── Default 24/7 demo hours ──────────────────────────────────────────────

test('by default the demo market is open 24/7: weekends, holidays and nights, with prices moving and quotes issued', async () => {
  delete process.env.MARKET_HOURS;
  try {
    const thanksgiving = Date.parse('2026-11-26T15:00:00Z');
    const night = Date.parse('2026-10-14T06:00:00Z'); // 02:00 New York
    for (const at of [WEEKEND, thanksgiving, night, OPEN]) {
      const status = marketStatus(at);
      assert.equal(status.open, true);
      assert.equal((status as { alwaysOpen?: true }).alwaysOpen, true);
    }
    const mrln = findCompany('MRLN')!;
    assert.notEqual(currentPrice(mrln, WEEKEND), currentPrice(mrln, WEEKEND + 7 * 60_000), 'prices move on weekends');
    // "Today" starts at midnight New York time (04:00 UTC in October).
    const snapshot = marketSnapshot(WEEKEND);
    assert.ok(snapshot.status.open);
    const stock = snapshot.stocks.find(s => s.symbol === 'MRLN')!;
    assert.equal(stock.priceUsdCents, currentPrice(mrln, WEEKEND));
    assert.equal(stock.sparkline[0], currentPrice(mrln, Date.parse('2026-10-17T04:00:00Z')));
    const quote = await createQuoteHandler({ authenticate: signedIn, secret: () => SECRET, now: () => WEEKEND })(postQuote('MRLN'));
    assert.equal(quote.status, 200);
    assert.equal(checkStockOrder(order({}, WEEKEND), 'redeem', WEEKEND + 10_000, SECRET), null);
    process.env.MARKET_HOURS = ' NYSE ';
    assert.equal(marketStatus(WEEKEND).open, false, 'MARKET_HOURS=nyse restores real hours');
  } finally {
    process.env.MARKET_HOURS = 'nyse';
  }
});
