// What History adds up to, for the Statistics screen: by month, by year or
// in all; over time, by whom it was paid to and by what it was for. All of
// it is worked out on the device from History's own entries, so the figures
// here are the ones the rows show. Only confirmed payments count.

import type { HistoryEntry } from './history';
import { ANY_TIME, inPeriod, monthKey, periodLabel } from './historyPeriod';
import { formatDate } from './time';

export type PeriodUnit = 'month' | 'year' | 'all';

/** The period of a unit that a moment falls in, as util/historyPeriod.ts names them. */
export function periodAt(unit: PeriodUnit, ms: number): string {
  if (unit === 'all') return ANY_TIME;
  return unit === 'year' ? monthKey(ms).slice(0, 4) : monthKey(ms);
}

/** The month or year `by` steps from a period. */
export function stepPeriod(period: string, by: number): string {
  if (period === ANY_TIME) return period;
  const [year, month] = period.split('-').map(Number);
  if (!month) return String(year + by);
  return monthKey(new Date(year, month - 1 + by, 1).getTime());
}

const confirmed = (e: HistoryEntry) => e.record.status === 'confirmed';
const feeOf = (e: HistoryEntry): bigint => (e.kind === 'received' ? 0n : BigInt(e.record.feeNau ?? '0'));

export interface Summary {
  receivedNau: bigint;
  /** What left the wallet, fees included. */
  spentNau: bigint;
  /** The fees that are known: part of `spentNau`. */
  feesNau: bigint;
  sends: number;
  receipts: number;
  /** Sends whose fee was never recorded (made elsewhere, or before a restore): it is in what they spent. */
  feeless: number;
  /** Payments no block has confirmed yet, which nothing here counts. */
  waiting: number;
  largest: HistoryEntry | null;
}

export function summaryOf(entries: HistoryEntry[], period: string): Summary {
  const s: Summary = { receivedNau: 0n, spentNau: 0n, feesNau: 0n, sends: 0, receipts: 0, feeless: 0, waiting: 0, largest: null };
  for (const e of entries) {
    if (!inPeriod(e.record.timestampMs, period)) continue;
    if (e.record.status === 'pending') s.waiting += 1;
    if (!confirmed(e)) continue;
    if (e.kind === 'received') {
      s.receivedNau += e.shownNau;
      s.receipts += 1;
      continue;
    }
    s.spentNau += e.shownNau;
    s.feesNau += feeOf(e);
    if (e.kind !== 'sent') continue;
    s.sends += 1;
    if (e.record.feeNau === null) s.feeless += 1;
    if (!s.largest || e.shownNau > s.largest.shownNau) s.largest = e;
  }
  return s;
}

export interface Bucket {
  key: string;
  /** Under the bar. */
  short: string;
  /** In a sentence and in the table. */
  label: string;
  /** The first moment after it. */
  endMs: number;
  receivedNau: bigint;
  spentNau: bigint;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A period in its parts: a month's days, a year's months, and all of
 * History in months while they are twelve at most, or else in years.
 */
export function bucketsOf(entries: HistoryEntry[], period: string, now: number): Bucket[] {
  const counted = entries.filter((e) => confirmed(e) && inPeriod(e.record.timestampMs, period));
  const buckets: Bucket[] = [];
  const add = (key: string, short: string, label: string, end: Date) => buckets.push({ key, short, label, endMs: end.getTime(), receivedNau: 0n, spentNau: 0n });
  const addMonth = (year: number, month: number) => {
    const start = new Date(year, month, 1);
    const key = monthKey(start.getTime());
    add(key, MONTHS[start.getMonth()], periodLabel(key), new Date(year, month + 1, 1));
  };
  let keyOf = monthKey;
  if (period === ANY_TIME) {
    const first = new Date(counted.reduce((least, e) => Math.min(least, e.record.timestampMs), now));
    const last = new Date(now);
    const months = (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1;
    if (months <= 12) for (let i = 0; i < months; i++) addMonth(first.getFullYear(), first.getMonth() + i);
    else {
      keyOf = (ms) => String(new Date(ms).getFullYear());
      for (let y = first.getFullYear(); y <= last.getFullYear(); y++) add(String(y), String(y), String(y), new Date(y + 1, 0, 1));
    }
  } else if (period.length === 4) {
    for (let m = 0; m < 12; m++) addMonth(Number(period), m);
  } else {
    const [year, month] = period.split('-').map(Number);
    const days = new Date(year, month, 0).getDate();
    keyOf = (ms) => String(new Date(ms).getDate());
    for (let d = 1; d <= days; d++) add(String(d), String(d), formatDate(new Date(year, month - 1, d).getTime()), new Date(year, month - 1, d + 1));
  }
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  for (const e of counted) {
    const b = byKey.get(keyOf(e.record.timestampMs));
    if (!b) continue;
    if (e.kind === 'received') b.receivedNau += e.shownNau;
    else b.spentNau += e.shownNau;
  }
  return buckets;
}

/** What one send paid, by address, without its fee and without what went to this wallet's own addresses; null for an address that was never recorded. */
function paidBy(e: HistoryEntry): [string | null, bigint][] {
  const away = e.shownNau - feeOf(e);
  if (e.kind !== 'sent' || away <= 0n) return [];
  const payments = e.record.payments ?? [];
  if (payments.length < 2) return [[e.record.recipient, away]];
  const outputs = (e.record.outputs ?? []).filter((o) => o.role === 'recipient');
  return payments.filter((_, i) => !e.ownPayments.includes(outputs[i]?.commitment ?? '')).map((p) => [p.recipient, BigInt(p.amountNau)]);
}

export interface Share<K> {
  key: K;
  nau: bigint;
  count: number;
}

const bySize = <K>(shares: Map<K, Share<K>>): Share<K>[] => [...shares.values()].sort((a, b) => (a.nau < b.nau ? 1 : a.nau > b.nau ? -1 : 0));
const tally = <K>(shares: Map<K, Share<K>>, key: K, nau: bigint) => {
  const share = shares.get(key) ?? { key, nau: 0n, count: 0 };
  share.nau += nau;
  share.count += 1;
  shares.set(key, share);
};

/** Who a period's sends paid, the most first. */
export function byRecipient(entries: HistoryEntry[], period: string): Share<string | null>[] {
  const shares = new Map<string | null, Share<string | null>>();
  for (const e of entries) if (confirmed(e) && inPeriod(e.record.timestampMs, period)) for (const [to, nau] of paidBy(e)) tally(shares, to, nau);
  return bySize(shares);
}

/** What a period's sends were for, the most first; fees are not in it. */
export function byCategory<K>(entries: HistoryEntry[], period: string, categoryOf: (e: HistoryEntry) => K): Share<K>[] {
  const shares = new Map<K, Share<K>>();
  for (const e of entries) {
    if (!confirmed(e) || e.kind !== 'sent' || !inPeriod(e.record.timestampMs, period)) continue;
    const away = e.shownNau - feeOf(e);
    if (away > 0n) tally(shares, categoryOf(e), away);
  }
  return bySize(shares);
}

/**
 * The balance at the end of each part of a period, up to now: worked back
 * from what the wallet holds today, so it ends on the true figure even
 * where the oldest payments are not in History.
 */
export function balancesOf(entries: HistoryEntry[], buckets: Bucket[], heldNau: bigint, now: number): bigint[] {
  const settled = entries.filter(confirmed);
  const points: bigint[] = [];
  for (const b of buckets) {
    const at = Math.min(b.endMs, now + 1);
    points.push(settled.reduce((nau, e) => (e.record.timestampMs >= at ? nau - e.netNau : nau), heldNau));
    if (b.endMs > now) break;
  }
  return points;
}

/** `part` of `whole` in whole percent, for a bar's length and a figure beside it; 0 of nothing. */
export function percentOf(part: bigint, whole: bigint): number {
  return whole > 0n ? Number((part * 1000n) / whole) / 10 : 0;
}
