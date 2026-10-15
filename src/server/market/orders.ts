/**
 * Turning a requested stock order ("buy SGD 200 of MRLN", "sell 1.5 KOPI")
 * into an exact, quoted StockOrderPayload.  Used by the chat planner and by
 * the draft reviewer, so both size orders identically.
 */
import { formatMoney, parseAmountToCents } from '../../lib/banking';
import {
  formatShares, MAX_SHARE_UNITS, orderShareUnits, parseShareUnits, sgdCentsForShares,
  type AmountType, type Holding, type OrderSide, type StockOrderPayload,
} from '../../lib/market';
import { marketStatus } from './hours';
import { issueQuote, orderFromQuote } from './quotes';
import { findCompany } from './simulated';

export type StockOrderRequest = { side: OrderSide; symbol: string; amount: string; amountType: AmountType };

type Result<T> = { ok: true } & T | { ok: false; message: string };

/**
 * Share units for the requested amount at a given price and rate.  Money
 * amounts round down for buys and to the nearest unit for sells (see
 * orderShareUnits); `heldUnits` caps a sell's rounding at the holding.
 */
export function resolveShareUnits(request: StockOrderRequest, priceUsdCents: number, fxRateMicros: number, heldUnits?: number): Result<{ shareUnits: number }> {
  let shareUnits: number | null;
  if (request.amountType === 'shares') {
    shareUnits = parseShareUnits(request.amount);
    if (shareUnits === null) return { ok: false, message: 'Enter a number of shares with up to 4 decimal places.' };
  } else {
    const cents = parseAmountToCents(request.amount);
    if (cents === null) return { ok: false, message: 'Enter an amount with up to 2 decimal places.' };
    shareUnits = orderShareUnits(request.side, { type: request.amountType, cents }, priceUsdCents, fxRateMicros, heldUnits);
  }
  if (shareUnits <= 0) return { ok: false, message: 'That amount is too small to buy or sell any shares (the minimum is 0.0001 shares).' };
  if (shareUnits > MAX_SHARE_UNITS) return { ok: false, message: 'That order is too large for this demo.' };
  return { ok: true, shareUnits };
}

/**
 * Balance check for buys; holdings check for sells when holdings are known.
 * The ledger repeats both checks before anything changes.
 */
export function orderLimitProblem(order: Pick<StockOrderPayload, 'side' | 'symbol' | 'shareUnits' | 'priceUsdCents' | 'fxRateMicros'>, balanceCents: number, holdings?: Holding[]): string | null {
  if (order.side === 'buy') {
    const cost = sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros);
    return cost > balanceCents ? `This order costs SGD ${formatMoney(cost)}, which is more than your available balance of SGD ${formatMoney(balanceCents)}.` : null;
  }
  if (!holdings) return null;
  const held = holdings.find(h => h.symbol === order.symbol)?.shareUnits ?? 0;
  return order.shareUnits > held
    ? `You hold ${formatShares(held)} ${order.symbol} shares, so you cannot sell ${formatShares(order.shareUnits)}.`
    : null;
}

/** A fresh signed quote and the exact order, or a user-facing reason it cannot be prepared. */
export function prepareStockOrder(
  request: StockOrderRequest,
  context: { now: number; secret: string | null; balanceCents: number; holdings?: Holding[] },
): Result<{ order: StockOrderPayload }> {
  const company = findCompany(request.symbol);
  if (!company) return { ok: false, message: `${request.symbol.toUpperCase().slice(0, 10)} is not listed in this demo market.` };
  const status = marketStatus(context.now);
  if (!status.open) return { ok: false, message: status.message };
  if (!context.secret) return { ok: false, message: 'Stock prices are unavailable right now.' };
  const quote = issueQuote(company.symbol, context.now, context.secret);
  if (!quote) return { ok: false, message: 'Stock prices are unavailable right now.' };
  const held = context.holdings?.find(h => h.symbol === company.symbol)?.shareUnits;
  const sized = resolveShareUnits(request, quote.priceUsdCents, quote.fxRateMicros, held);
  if (!sized.ok) return sized;
  const order = orderFromQuote(quote, request.side, sized.shareUnits);
  const problem = orderLimitProblem(order, context.balanceCents, context.holdings);
  return problem ? { ok: false, message: problem } : { ok: true, order };
}
