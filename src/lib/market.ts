/**
 * Stock orders: shared types and exact money maths (client and server).
 *
 * Units, all safe integers (never floating point):
 *   shareUnits     1/10,000 of a share (fractional shares, 4 decimal places)
 *   priceUsdCents  USD cents per whole share
 *   fxRateMicros   SGD per USD × 1,000,000 (1.35 SGD/USD = 1_350_000)
 *   *SgdCents      SGD cents
 *
 * Products of these can exceed 2^53, so the maths runs in BigInt and rounds
 * once at the end.  The account is in SGD; a buy's SGD cost is
 * price × shares × rate, and a sell's proceeds are converted back the same way.
 */

export const SHARE_UNITS_PER_SHARE = 10_000;
/** Largest order: 1,000,000 shares. */
export const MAX_SHARE_UNITS = 1_000_000 * SHARE_UNITS_PER_SHARE;

export const ORDER_SIDES = ['buy', 'sell'] as const;
export type OrderSide = typeof ORDER_SIDES[number];
export const AMOUNT_TYPES = ['sgd', 'usd', 'shares'] as const;
export type AmountType = typeof AMOUNT_TYPES[number];

/**
 * A stock order exactly as it is approved and signed.  `quote` is the
 * server-signed price token; price, rate and expiry repeat its contents so the
 * app can show them, and the server checks they match the signed values.
 */
export type StockOrderPayload = {
  side: OrderSide;
  symbol: string;
  shareUnits: number;
  priceUsdCents: number;
  fxRateMicros: number;
  quoteExpiresAt: number;
  quote: string;
};

/** A position in the demo portfolio. */
export type Holding = { symbol: string; shareUnits: number; costSgdCents: number };

const SYMBOL = /^[A-Z]{1,5}$/;
const isPositiveInt = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= max;

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

const ORDER_KEYS = ['side', 'symbol', 'shareUnits', 'priceUsdCents', 'fxRateMicros', 'quoteExpiresAt', 'quote'] as const;

/** Strict shape check used at every boundary (agent action, gateway draft, ledger). */
export function isStockOrderPayload(value: unknown): value is StockOrderPayload {
  return hasExactKeys(value, ORDER_KEYS) &&
    (ORDER_SIDES as readonly unknown[]).includes(value.side) &&
    typeof value.symbol === 'string' && SYMBOL.test(value.symbol) &&
    isPositiveInt(value.shareUnits, MAX_SHARE_UNITS) &&
    isPositiveInt(value.priceUsdCents) && isPositiveInt(value.fxRateMicros) && isPositiveInt(value.quoteExpiresAt) &&
    typeof value.quote === 'string' && value.quote.length > 0 && value.quote.length <= 1000;
}

export function isHolding(value: unknown): value is Holding {
  return hasExactKeys(value, ['symbol', 'shareUnits', 'costSgdCents']) &&
    typeof value.symbol === 'string' && SYMBOL.test(value.symbol) &&
    isPositiveInt(value.shareUnits, MAX_SHARE_UNITS) &&
    typeof value.costSgdCents === 'number' && Number.isSafeInteger(value.costSgdCents) && value.costSgdCents >= 0;
}

// ── Exact conversions ────────────────────────────────────────────────────

const SHARE = BigInt(SHARE_UNITS_PER_SHARE);
const MICRO = 1_000_000n;

/** Round a non-negative BigInt quotient half up. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function toSafe(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError('Amount is too large.');
  return n;
}

/** USD cents for a number of shares at a price. */
export function usdCentsForShares(priceUsdCents: number, shareUnits: number): number {
  return toSafe(divRound(BigInt(priceUsdCents) * BigInt(shareUnits), SHARE));
}

/** SGD cents for an order: price × shares × rate, rounded once. */
export function sgdCentsForShares(priceUsdCents: number, shareUnits: number, fxRateMicros: number): number {
  return toSafe(divRound(BigInt(priceUsdCents) * BigInt(shareUnits) * BigInt(fxRateMicros), SHARE * MICRO));
}

/** SGD cents for a USD amount. */
export function sgdCentsForUsdCents(usdCents: number, fxRateMicros: number): number {
  return toSafe(divRound(BigInt(usdCents) * BigInt(fxRateMicros), MICRO));
}

/** USD cents for an SGD amount. */
export function usdCentsForSgdCents(sgdCents: number, fxRateMicros: number): number {
  return toSafe(divRound(BigInt(sgdCents) * MICRO, BigInt(fxRateMicros)));
}

/**
 * Whole share units for an amount of money.  'down' (for buys) never costs
 * more than the amount entered; 'nearest' (for sells) gets as close to the
 * amount as possible.
 */
export function shareUnitsForAmount(
  amount: { type: 'sgd' | 'usd'; cents: number }, priceUsdCents: number, fxRateMicros: number, rounding: 'down' | 'nearest' = 'down',
): number {
  const cents = BigInt(amount.cents);
  const [numerator, denominator] = amount.type === 'usd'
    ? [cents * SHARE, BigInt(priceUsdCents)]
    : [cents * SHARE * MICRO, BigInt(priceUsdCents) * BigInt(fxRateMicros)];
  return toSafe(rounding === 'nearest' ? divRound(numerator, denominator) : numerator / denominator);
}

/**
 * Share units for a requested order amount: buys round down, sells round to
 * the nearest unit and never above what is held (a one-unit rounding excess
 * when selling "the whole value" becomes the whole holding).
 */
export function orderShareUnits(
  side: OrderSide, amount: { type: 'sgd' | 'usd'; cents: number }, priceUsdCents: number, fxRateMicros: number, heldUnits?: number,
): number {
  if (side === 'buy') return shareUnitsForAmount(amount, priceUsdCents, fxRateMicros, 'down');
  const units = shareUnitsForAmount(amount, priceUsdCents, fxRateMicros, 'nearest');
  return heldUnits !== undefined && units === heldUnits + 1 ? heldUnits : units;
}

// ── Parsing and formatting ───────────────────────────────────────────────

/** "0.3754" → 3754 share units; null if invalid or more than 4 decimals. */
export function parseShareUnits(value: string): number | null {
  const normalized = value.trim();
  if (!/^(?:\d+(?:\.\d{1,4})?|\.\d{1,4})$/.test(normalized)) return null;
  const [whole = '0', fraction = ''] = normalized.split('.');
  const units = Number(whole || '0') * SHARE_UNITS_PER_SHARE + Number(fraction.padEnd(4, '0'));
  return Number.isSafeInteger(units) ? units : null;
}

/** 3754 → "0.3754", 20000 → "2" (trailing zeros dropped). */
export function formatShares(shareUnits: number): string {
  const whole = Math.floor(shareUnits / SHARE_UNITS_PER_SHARE);
  const fraction = (shareUnits % SHARE_UNITS_PER_SHARE).toString().padStart(4, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** 1_350_000 → "1.3500". */
export function formatFxRate(fxRateMicros: number): string {
  return (fxRateMicros / 1_000_000).toFixed(4);
}
