/**
 * Simulated US market of fictional companies.
 *
 * Prices are a deterministic function of time (a few smooth waves per
 * symbol, phase-shifted by a hash of the symbol), so every server instance
 * computes the same price without shared state and tests are repeatable.
 * Prices only move during trading hours (all the time with the default 24/7
 * demo hours, see hours.ts): while the market is closed they stay at the
 * last close.  The USD/SGD rate is a fixed demo rate with a slow
 * daily drift.  Nothing here is real market data.
 */
import { lastSessionOpen, lastTradingMoment, marketStatus, type MarketStatus } from './hours';

export type Company = { symbol: string; name: string; sector: string; basePriceUsdCents: number };

export const COMPANIES: readonly Company[] = [
  { symbol: 'MRLN', name: 'Merlion Robotics', sector: 'Industrials', basePriceUsdCents: 18_450 },
  { symbol: 'KOPI', name: 'Kopi Collective', sector: 'Consumer', basePriceUsdCents: 4_275 },
  { symbol: 'ORCH', name: 'Orchid Biotech', sector: 'Healthcare', basePriceUsdCents: 9_620 },
  { symbol: 'HAWK', name: 'Hawker Cloud Systems', sector: 'Technology', basePriceUsdCents: 21_530 },
  { symbol: 'SNTA', name: 'Sentosa Solar', sector: 'Energy', basePriceUsdCents: 3_110 },
  { symbol: 'LYNX', name: 'Lion Exchange Payments', sector: 'Financials', basePriceUsdCents: 15_790 },
  { symbol: 'TIDE', name: 'Straits Tide Shipping', sector: 'Industrials', basePriceUsdCents: 2_860 },
  { symbol: 'DURN', name: 'Durian Games', sector: 'Communication', basePriceUsdCents: 6_740 },
  { symbol: 'QUAY', name: 'Clarke Quay Hotels', sector: 'Consumer', basePriceUsdCents: 5_195 },
  { symbol: 'NOVA', name: 'Nova Semiconductors', sector: 'Technology', basePriceUsdCents: 30_210 },
];

const BY_SYMBOL = new Map(COMPANIES.map(c => [c.symbol, c]));

export function findCompany(symbol: string): Company | undefined {
  return BY_SYMBOL.get(symbol.trim().toUpperCase());
}

/** Small stable hash → phase in [0, 2π). */
function phase(text: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) / 10_000 * 2 * Math.PI;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Price in USD cents at a moment of trading time. */
function priceAt(company: Company, ms: number): number {
  const days = ms / DAY;
  const minutes = ms / MINUTE;
  const s = company.symbol;
  const factor = 1
    + 0.08 * Math.sin(days / 9 + phase(s, 1))       // multi-week trend
    + 0.03 * Math.sin(days / 2.3 + phase(s, 2))     // day-to-day swings
    + 0.012 * Math.sin(minutes / 14.3 + phase(s, 3)) // intraday waves
    + 0.005 * Math.sin(minutes / 2.7 + phase(s, 4));
  return Math.max(1, Math.round(company.basePriceUsdCents * factor));
}

/** Current price: frozen at the last close while the market is closed. */
export function currentPrice(company: Company, now: number): number {
  return priceAt(company, lastTradingMoment(now));
}

/** Demo USD→SGD rate in micros (SGD per USD × 1e6), drifting slowly by day. */
export function fxRateMicros(now: number): number {
  return Math.round(1_350_000 * (1 + 0.004 * Math.sin(Math.floor(now / DAY) / 5)));
}

export type StockSnapshot = Company & {
  priceUsdCents: number;
  /** Change since the session opened, in basis points (1/100 of a percent). */
  changeBps: number;
  /** Prices through today's (or the last) session, oldest first. */
  sparkline: number[];
};

export type MarketSnapshot = {
  status: MarketStatus;
  fxRateMicros: number;
  simulated: true;
  stocks: StockSnapshot[];
};

export function marketSnapshot(now: number): MarketSnapshot {
  const end = lastTradingMoment(now);
  const start = lastSessionOpen(now);
  const points = 12;
  return {
    status: marketStatus(now),
    fxRateMicros: fxRateMicros(now),
    simulated: true,
    stocks: COMPANIES.map(company => {
      const open = priceAt(company, start);
      const price = priceAt(company, end);
      return {
        ...company,
        priceUsdCents: price,
        changeBps: Math.round((price - open) * 10_000 / open),
        sparkline: Array.from({ length: points }, (_, i) => priceAt(company, start + (end - start) * i / (points - 1))),
      };
    }),
  };
}
