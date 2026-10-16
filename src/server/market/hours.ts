/**
 * Demo market hours.
 *
 * By default the demo market is open 24/7, so stock orders can be tried at
 * any time: prices move continuously and "today" starts at midnight New York
 * time.  Set MARKET_HOURS=nyse on the server for the real US session below.
 *
 * US stock market hours (NYSE / Nasdaq regular session), MARKET_HOURS=nyse:
 *
 * Open Monday–Friday 09:30–16:00 America/New_York, except full-day NYSE
 * holidays.  Times are computed in New York time with Intl, so daylight
 * saving is handled.  Early 13:00 closes (e.g. the day after Thanksgiving)
 * are treated as full days.  Holidays are listed through 2027; later years
 * only skip weekends until the list is extended.
 */

/** Full-day NYSE closures (New York dates). */
export const NYSE_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

const OPEN_MINUTES = 9 * 60 + 30;
const CLOSE_MINUTES = 16 * 60;
const DAY_MS = 86_400_000;

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});

type NyTime = { date: string; weekday: string; minutes: number };

function nyTime(ms: number): NyTime {
  const parts = Object.fromEntries(nyParts.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function isTradingDay(t: NyTime): boolean {
  return t.weekday !== 'Sat' && t.weekday !== 'Sun' && !NYSE_HOLIDAYS.has(t.date);
}

/** UTC ms for a New York wall-clock time on a New York date (EDT or EST). */
function nyWallClockToUtc(date: string, minutes: number): number {
  const [y, m, d] = date.split('-').map(Number);
  for (const offsetHours of [4, 5]) {
    const candidate = Date.UTC(y, m - 1, d, Math.floor(minutes / 60) + offsetHours, minutes % 60);
    const check = nyTime(candidate);
    if (check.date === date && check.minutes === minutes) return candidate;
  }
  throw new RangeError(`No such New York time on ${date}.`);
}

/** True unless the server sets MARKET_HOURS=nyse (real NYSE hours). */
export function isAlwaysOpen(): boolean {
  const mode = typeof process === 'undefined' ? undefined : process.env.MARKET_HOURS;
  return mode?.trim().toLowerCase() !== 'nyse';
}

export type MarketStatus =
  | { open: true; closesAt: number; alwaysOpen?: true }
  | { open: false; opensAt: number; message: string };

/** Whether the market is open at `now`, and when it next opens or closes. */
export function marketStatus(now: number): MarketStatus {
  // 24/7: never closes; closesAt is a rolling day ahead for clients that show it.
  if (isAlwaysOpen()) return { open: true, closesAt: now + DAY_MS, alwaysOpen: true };
  const today = nyTime(now);
  if (isTradingDay(today) && today.minutes >= OPEN_MINUTES && today.minutes < CLOSE_MINUTES) {
    return { open: true, closesAt: nyWallClockToUtc(today.date, CLOSE_MINUTES) };
  }
  // Next session: later today if before the open, otherwise the next trading day.
  let probe = now;
  let day = today;
  if (!(isTradingDay(day) && day.minutes < OPEN_MINUTES)) {
    do {
      probe += DAY_MS;
      day = nyTime(probe);
    } while (!isTradingDay(day));
  }
  const opensAt = nyWallClockToUtc(day.date, OPEN_MINUTES);
  return { open: false, opensAt, message: closedMessage(opensAt) };
}

/** Start of the most recent session at or before `now` (for daily price change). */
export function lastSessionOpen(now: number): number {
  // 24/7: the "session" is the current New York day, from midnight.
  if (isAlwaysOpen()) return nyWallClockToUtc(nyTime(now).date, 0);
  let probe = now;
  for (let i = 0; i < 14; i++, probe -= DAY_MS) {
    const day = nyTime(probe);
    if (!isTradingDay(day)) continue;
    const open = nyWallClockToUtc(day.date, OPEN_MINUTES);
    if (open <= now) return open;
  }
  return now;
}

/** End of the most recent completed or current session's trading time at or before `now`. */
export function lastTradingMoment(now: number): number {
  const status = marketStatus(now);
  if (status.open) return now;
  const open = lastSessionOpen(now);
  return Math.min(now, nyWallClockToUtc(nyTime(open).date, CLOSE_MINUTES));
}

const nyLabel = new Intl.DateTimeFormat('en-SG', { timeZone: 'America/New_York', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const sgLabel = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** "The US stock market is closed. It reopens Mon, 19 Oct, 9:30 am New York time (Mon, 19 Oct, 9:30 pm Singapore time)." */
export function closedMessage(opensAt: number): string {
  const at = new Date(opensAt);
  return `The US stock market is closed. It reopens ${nyLabel.format(at)} New York time (${sgLabel.format(at)} Singapore time).`;
}
