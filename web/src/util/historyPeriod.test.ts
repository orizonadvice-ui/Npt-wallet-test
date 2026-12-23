import { describe, expect, it } from 'vitest';

import type { HistoryEntry } from './history';
import { ANY_TIME, inPeriod, monthKey, periodChoices, periodLabel, totalsOf } from './historyPeriod';

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).getTime();

describe('monthKey and inPeriod', () => {
  it('put a moment in its month and year by the device calendar, to the minute', () => {
    expect(monthKey(at(2026, 2, 31, 23, 59))).toBe('2026-03');
    expect(monthKey(at(2026, 3, 1, 0, 0))).toBe('2026-04');
    expect(inPeriod(at(2026, 2, 31, 23, 59), '2026-03')).toBe(true);
    expect(inPeriod(at(2026, 3, 1, 0, 0), '2026-03')).toBe(false);
    expect(inPeriod(at(2025, 11, 31, 23, 59), '2025')).toBe(true);
    expect(inPeriod(at(2026, 0, 1, 0, 0), '2025')).toBe(false);
    expect(inPeriod(at(2019, 5, 5), ANY_TIME)).toBe(true);
  });
});

describe('periodLabel', () => {
  it('names a month in full with its year, and a year by its number', () => {
    expect(periodLabel('2026-03')).toBe('March 2026');
    expect(periodLabel('2026-12')).toBe('December 2026');
    expect(periodLabel('2025')).toBe('2025');
  });
});

describe('periodChoices', () => {
  it('lists the months that hold payments, newest first, with their counts', () => {
    const times = [at(2026, 9, 3), at(2026, 11, 2), at(2026, 11, 30), at(2026, 9, 28), at(2026, 9, 9)];
    expect(periodChoices(times)).toEqual([
      { key: '2026-12', count: 2, year: false },
      { key: '2026-10', count: 3, year: false },
    ]);
  });

  it('offers no year while History holds one year, and no choice at all in one month', () => {
    expect(periodChoices([at(2026, 4, 1), at(2026, 4, 31)])).toEqual([{ key: '2026-05', count: 2, year: false }]);
    expect(periodChoices([])).toEqual([]);
  });

  it('puts a year above its months once there is another year, unless it has a single month', () => {
    const times = [at(2026, 0, 5), at(2026, 1, 5), at(2026, 1, 6), at(2025, 6, 1), at(2024, 10, 1), at(2024, 11, 1)];
    expect(periodChoices(times)).toEqual([
      { key: '2026', count: 3, year: true },
      { key: '2026-02', count: 2, year: false },
      { key: '2026-01', count: 1, year: false },
      { key: '2025-07', count: 1, year: false },
      { key: '2024', count: 2, year: true },
      { key: '2024-12', count: 1, year: false },
      { key: '2024-11', count: 1, year: false },
    ]);
  });
});

describe('totalsOf', () => {
  const entry = (kind: HistoryEntry['kind'], shownNau: bigint, status: 'confirmed' | 'pending' | 'failed' = 'confirmed') => ({ kind, shownNau, record: { status } }) as unknown as HistoryEntry;

  it('adds what came in and what went out, a move to yourself with the sends', () => {
    expect(totalsOf([entry('received', 700n), entry('sent', 530n), entry('received', 5n), entry('self', 30n)])).toEqual({ receivedNau: 705n, sentNau: 560n, uncounted: 0 });
  });

  it('leaves out what no block has confirmed, and says how many', () => {
    expect(totalsOf([entry('received', 700n), entry('received', 90n, 'pending'), entry('sent', 530n, 'failed'), entry('sent', 40n, 'pending')])).toEqual({ receivedNau: 700n, sentNau: 0n, uncounted: 3 });
  });
});
