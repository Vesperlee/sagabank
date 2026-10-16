/**
 * App → server calls for the simulated US market.  Both routes need the
 * session token.  Prices come only from the server: the app displays them
 * and signs the server's quote, but never computes a price of its own.
 */
import { apiUrl } from './apiBase';
import { reportUnauthorized, sessionHeaders } from './auth/sessionToken';

export type MarketStatus =
  | { open: true; closesAt: number; alwaysOpen?: true }
  | { open: false; opensAt: number; message: string };

export type StockSnapshot = {
  symbol: string;
  name: string;
  sector: string;
  priceUsdCents: number;
  /** Change since the session opened, in basis points. */
  changeBps: number;
  sparkline: number[];
};

export type MarketSnapshot = { status: MarketStatus; fxRateMicros: number; simulated: boolean; stocks: StockSnapshot[] };

export type Quote = {
  symbol: string;
  priceUsdCents: number;
  fxRateMicros: number;
  issuedAt: number;
  expiresAt: number;
  token: string;
};

type Fail = { ok: false; reason: string; error: string };

async function call<T>(path: string, init: RequestInit): Promise<({ ok: true } & T) | Fail> {
  try {
    const response = await fetch(apiUrl(path), { ...init, headers: { ...(init.headers as Record<string, string> | undefined), ...sessionHeaders() } });
    reportUnauthorized(response);
    const data = await response.json().catch(() => null) as ({ ok?: unknown; reason?: unknown; error?: unknown } & T) | null;
    if (!data || typeof data !== 'object') return { ok: false, reason: `http_${response.status}`, error: 'The market service is unavailable. Please try again.' };
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        reason: typeof data.reason === 'string' ? data.reason : `http_${response.status}`,
        error: typeof data.error === 'string' ? data.error.slice(0, 300) : 'The market service is unavailable. Please try again.',
      };
    }
    return data as { ok: true } & T;
  } catch {
    return { ok: false, reason: 'network_error', error: 'The market service could not be reached. Check your connection.' };
  }
}

export const fetchMarket = () => call<MarketSnapshot>('/api/market/stocks', { method: 'GET' });

export const fetchQuote = (symbol: string) => call<{ quote: Quote }>('/api/market/quote', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol }),
});
