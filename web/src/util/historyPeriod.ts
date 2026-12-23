// History by period: the months and years that hold payments, for the
// filter under History's search and for the spreadsheet. Months and years
// are the device's calendar, as History's day headings are.

import type { HistoryEntry } from './history';
import { formatMonth } from './time';

/** No period: all of History. */
export const ANY_TIME = 'all';

/** The month a moment falls in: "2026-03". */
export function monthKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const yearOf = (month: string) => month.slice(0, 4);
const isYear = (period: string) => period.length === 4;

/** Whether a moment falls in a period: a month's key, a year ("2026"), or `ANY_TIME`. */
export function inPeriod(ms: number, period: string): boolean {
  if (period === ANY_TIME) return true;
  const month = monthKey(ms);
  return isYear(period) ? yearOf(month) === period : month === period;
}

/** A period as text: "March 2026", or "2026" for a year. */
export function periodLabel(period: string): string {
  if (isYear(period)) return period;
  const [year, month] = period.split('-').map(Number);
  return formatMonth(new Date(year, month - 1, 1).getTime());
}

export interface PeriodChoice {
  key: string;
  /** How many of the payments fall in it. */
  count: number;
  /** A whole year, offered above its months. */
  year: boolean;
}

/**
 * The periods that hold payments, newest first: each month, and above a
 * year's months the year itself. A year with one month is that month, and
 * the only year is all of History, so neither is offered as a year.
 */
export function periodChoices(times: number[]): PeriodChoice[] {
  const months = new Map<string, number>();
  for (const ms of times) {
    const key = monthKey(ms);
    months.set(key, (months.get(key) ?? 0) + 1);
  }
  const keys = [...months.keys()].sort().reverse();
  const years = [...new Set(keys.map(yearOf))];
  const choices: PeriodChoice[] = [];
  for (const year of years) {
    const own = keys.filter((key) => yearOf(key) === year);
    if (years.length > 1 && own.length > 1) choices.push({ key: year, count: own.reduce((sum, key) => sum + (months.get(key) ?? 0), 0), year: true });
    for (const key of own) choices.push({ key, count: months.get(key) ?? 0, year: false });
  }
  return choices;
}

/**
 * What entries add up to, in and out, by the figures their rows show: a
 * send with its fee, a move to yourself as its fee. Only confirmed payments
 * count; `uncounted` is how many of the entries are not.
 */
export function totalsOf(entries: HistoryEntry[]): { receivedNau: bigint; sentNau: bigint; uncounted: number } {
  let receivedNau = 0n;
  let sentNau = 0n;
  let uncounted = 0;
  for (const e of entries) {
    if (e.record.status !== 'confirmed') uncounted += 1;
    else if (e.kind === 'received') receivedNau += e.shownNau;
    else sentNau += e.shownNau;
  }
  return { receivedNau, sentNau, uncounted };
}
