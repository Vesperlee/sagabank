/// <reference types="node" />
/**
 * Server-signed price quotes.
 *
 * A quote fixes the price and USD/SGD rate for QUOTE_TTL_MS.  It is an
 * HMAC-SHA256 token over its own contents, keyed with QUOTE_SIGNING_SECRET,
 * so nobody (the app, the AI, or a tampered client) can choose a price.
 * The order a user signs with Face ID includes the token; the biometric
 * gateway calls checkStockOrderDraft() before issuing a challenge and again
 * before the ledger redeems the receipt.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isStockOrderPayload, type StockOrderPayload } from '../../lib/market';
import { RECEIPT_TTL_MS } from '../../lib/biometric/protocol';
import { marketStatus } from './hours';
import { currentPrice, findCompany, fxRateMicros } from './simulated';

export const QUOTE_TTL_MS = 120_000;

export type QuotePayload = {
  v: 1;
  symbol: string;
  priceUsdCents: number;
  fxRateMicros: number;
  issuedAt: number;
  expiresAt: number;
};

export type Quote = QuotePayload & { token: string };

/** The signing secret, or null when it is missing or too short (fail closed). */
export function quoteSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = env.QUOTE_SIGNING_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

const mac = (body: string, secret: string) => createHmac('sha256', secret).update(`quote:${body}`).digest();

/** A signed quote for a symbol at `now`, or null for an unknown symbol. */
export function issueQuote(symbol: string, now: number, secret: string): Quote | null {
  const company = findCompany(symbol);
  if (!company) return null;
  const payload: QuotePayload = {
    v: 1,
    symbol: company.symbol,
    priceUsdCents: currentPrice(company, now),
    fxRateMicros: fxRateMicros(now),
    issuedAt: now,
    expiresAt: now + QUOTE_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { ...payload, token: `${body}.${mac(body, secret).toString('base64url')}` };
}

/** The signed payload if the token is genuine, otherwise null.  Expiry is checked by the caller. */
export function verifyQuote(token: string, secret: string): QuotePayload | null {
  if (typeof token !== 'string' || token.length > 1000) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const expected = mac(body, secret);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as QuotePayload;
    return p.v === 1 && typeof p.symbol === 'string' && Number.isSafeInteger(p.priceUsdCents) &&
      Number.isSafeInteger(p.fxRateMicros) && Number.isSafeInteger(p.expiresAt) ? p : null;
  } catch {
    return null;
  }
}

/** The payload fields of an order built from a quote. */
export function orderFromQuote(quote: Quote, side: StockOrderPayload['side'], shareUnits: number): StockOrderPayload {
  return {
    side, symbol: quote.symbol, shareUnits,
    priceUsdCents: quote.priceUsdCents, fxRateMicros: quote.fxRateMicros, quoteExpiresAt: quote.expiresAt, quote: quote.token,
  };
}

export type StockOrderFailure = 'quote_invalid' | 'quote_expired' | 'market_closed';

/**
 * Check a stock order before Face ID ('challenge') and before the ledger
 * applies it ('redeem').  The quote must be genuine and match the order's
 * symbol, price and rate, and the market must be open.  At redeem the quote
 * may have expired by at most the receipt lifetime, so an order signed just
 * before expiry can still settle at the price the user saw.
 */
export function checkStockOrder(order: unknown, phase: 'challenge' | 'redeem', now: number, secret: string | null): StockOrderFailure | null {
  if (!secret || !isStockOrderPayload(order)) return 'quote_invalid';
  const quote = verifyQuote(order.quote, secret);
  if (!quote || quote.symbol !== order.symbol || quote.priceUsdCents !== order.priceUsdCents ||
    quote.fxRateMicros !== order.fxRateMicros || quote.expiresAt !== order.quoteExpiresAt) return 'quote_invalid';
  const deadline = phase === 'challenge' ? quote.expiresAt : quote.expiresAt + RECEIPT_TTL_MS;
  if (now >= deadline) return 'quote_expired';
  if (!marketStatus(now).open) return 'market_closed';
  return null;
}
