/// <reference types="node" />
/**
 * HTTP handlers for the simulated US market (Expo Router API routes).
 * Both need a signed-in user (X-Session-Token).
 *
 *   GET  /api/market/stocks   -> MarketSnapshot (status, USD/SGD rate, fictional stocks with prices)
 *   POST /api/market/quote    { symbol } -> { ok: true, quote } | { ok: false, reason, error }
 *
 * A quote is only issued while the market is open; otherwise the reply is
 * `market_closed` with the reopening time.  The quote is what the user later
 * signs with Face ID (see ./quotes.ts).
 */
import { authenticateRequest, sessionCheckUnavailable, unauthenticated, type Authenticated } from '../auth/http';
import { marketStatus } from './hours';
import { issueQuote, quoteSecret } from './quotes';
import { marketSnapshot } from './simulated';

type Options = {
  now?: () => number;
  secret?: () => string | null;
  authenticate?: (request: Request) => Promise<Authenticated | null>;
};

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

/** Session check shared by both routes: a Response to return, or null to continue. */
async function requireSession(request: Request, options: Options): Promise<Response | null> {
  try {
    return (await (options.authenticate ?? authenticateRequest)(request)) ? null : unauthenticated();
  } catch {
    return sessionCheckUnavailable();
  }
}

export function createStocksHandler(options: Options = {}) {
  return async function GET(request: Request): Promise<Response> {
    if (request.method !== 'GET') return json({ ok: false, reason: 'invalid_request' }, 405);
    const denied = await requireSession(request, options);
    if (denied) return denied;
    return json({ ok: true, ...marketSnapshot((options.now ?? Date.now)()) });
  };
}

export function createQuoteHandler(options: Options = {}) {
  return async function POST(request: Request): Promise<Response> {
    if (request.method !== 'POST') return json({ ok: false, reason: 'invalid_request' }, 405);
    const denied = await requireSession(request, options);
    if (denied) return denied;
    let symbol: unknown;
    try {
      const text = await request.text();
      if (text.length > 1024) throw new RangeError('size');
      symbol = (JSON.parse(text) as { symbol?: unknown }).symbol;
    } catch {
      return json({ ok: false, reason: 'invalid_request', error: 'Send a JSON body with a stock symbol.' }, 400);
    }
    if (typeof symbol !== 'string') return json({ ok: false, reason: 'invalid_request', error: 'Send a stock symbol.' }, 400);
    const secret = (options.secret ?? quoteSecret)();
    if (!secret) return json({ ok: false, reason: 'quote_unavailable', error: 'Stock prices are unavailable: QUOTE_SIGNING_SECRET is not configured on the server.' }, 503);
    const now = (options.now ?? Date.now)();
    const status = marketStatus(now);
    if (!status.open) return json({ ok: false, reason: 'market_closed', error: status.message, opensAt: status.opensAt }, 409);
    const quote = issueQuote(symbol, now, secret);
    if (!quote) return json({ ok: false, reason: 'unknown_symbol', error: `There is no stock with the symbol ${symbol.toUpperCase().slice(0, 10)} in this demo market.` }, 404);
    return json({ ok: true, quote });
  };
}
