import { describe, expect, it } from 'vitest';

import type { HistoryEntry } from './history';
import { ANY_TIME } from './historyPeriod';
import { balancesOf, bucketsOf, byCategory, byRecipient, percentOf, periodAt, stepPeriod, summaryOf } from './stats';

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();
const entry = (kind: HistoryEntry['kind'], ms: number, nau: bigint, fee: bigint | null = null, more: object = {}, status = 'confirmed'): HistoryEntry => {
  const shownNau = kind === 'received' ? nau : (kind === 'self' ? 0n : nau) + (fee ?? 0n);
  return {
    kind,
    shownNau,
    netNau: kind === 'received' ? shownNau : -shownNau,
    changeNau: null,
    folded: [],
    ownPayments: [],
    record: { key: `${ms}`, kind, status, timestampMs: ms, amountNau: String(nau), feeNau: fee === null ? null : String(fee), recipient: null, ...more },
  } as unknown as HistoryEntry;
};
const history = [
  entry('received', at(2026, 11, 2), 1000n),
  entry('sent', at(2026, 11, 20), 200n, 10n, { recipient: 'alice' }),
  entry('sent', at(2026, 12, 3), 100n, 5n, { recipient: 'alice' }),
  entry('sent', at(2026, 12, 3), 300n, 5n, { recipient: 'bob' }),
  entry('self', at(2026, 12, 4), 50n, 7n),
  entry('sent', at(2026, 12, 5), 40n, null),
  entry('sent', at(2026, 12, 6), 999n, 1n, { recipient: 'bob' }, 'pending'),
  entry('sent', at(2026, 12, 6), 999n, 1n, { recipient: 'bob' }, 'failed'),
];
const now = at(2026, 12, 23);

describe('periods', () => {
  it('step over a year’s end, and stay put for all of History', () => {
    expect(periodAt('month', now)).toBe('2026-12');
    expect(stepPeriod('2026-12', 1)).toBe('2027-01');
    expect(stepPeriod('2026-01', -1)).toBe('2025-12');
    expect(stepPeriod('2026', -1)).toBe('2025');
    expect(stepPeriod(ANY_TIME, 1)).toBe(ANY_TIME);
  });
});

describe('summaryOf', () => {
  it('counts what a block confirmed, fees within what was spent, a move to yourself as its fee', () => {
    expect(summaryOf(history, '2026-12')).toMatchObject({ receivedNau: 0n, spentNau: 457n, feesNau: 17n, sends: 3, receipts: 0, feeless: 1, waiting: 1 });
    expect(summaryOf(history, '2026-12').largest?.shownNau).toBe(305n);
    expect(summaryOf(history, ANY_TIME)).toMatchObject({ receivedNau: 1000n, spentNau: 667n });
    expect(summaryOf([], ANY_TIME).largest).toBeNull();
  });
});

describe('bucketsOf', () => {
  it('has a month’s days, a year’s months, and all of History from its first month', () => {
    const days = bucketsOf(history, '2026-12', now);
    expect(days).toHaveLength(31);
    expect(days[2]).toMatchObject({ short: '3', spentNau: 410n });
    expect(bucketsOf(history, '2026', now).map((b) => b.spentNau).slice(9)).toEqual([0n, 210n, 457n]);
    expect(bucketsOf(history, ANY_TIME, now).map((b) => b.key)).toEqual(['2026-11', '2026-12']);
    expect(bucketsOf([...history, entry('received', at(2024, 2, 1), 5n)], ANY_TIME, now).map((b) => b.key)).toEqual(['2024', '2025', '2026']);
    expect(bucketsOf(history, '2024-02', now)).toHaveLength(29);
  });
});

describe('shares', () => {
  it('say who was paid, the most first, without fees', () => {
    expect(byRecipient(history, '2026-12')).toEqual([
      { key: 'bob', nau: 300n, count: 1 },
      { key: 'alice', nau: 100n, count: 1 },
      { key: null, nau: 40n, count: 1 },
    ]);
  });

  it('split a send to several, leaving out what went to this wallet', () => {
    const several = { ...entry('sent', now, 70n, 2n, { payments: [{ recipient: 'a', amountNau: '70' }, { recipient: 'me', amountNau: '30' }], outputs: [{ role: 'recipient', commitment: 'c1' }, { role: 'recipient', commitment: 'c2' }] }), ownPayments: ['c2'] };
    expect(byRecipient([several], ANY_TIME)).toEqual([{ key: 'a', nau: 70n, count: 1 }]);
  });

  it('add up with the fees to what was spent', () => {
    const shares = byCategory(history, '2026-12', (e) => (e.record.recipient === 'bob' ? 'food' : null));
    expect(shares).toEqual([
      { key: 'food', nau: 300n, count: 1 },
      { key: null, nau: 140n, count: 2 },
    ]);
    const { spentNau, feesNau } = summaryOf(history, '2026-12');
    expect(shares.reduce((sum, s) => sum + s.nau, feesNau)).toBe(spentNau);
  });
});

describe('balancesOf', () => {
  it('ends on what the wallet holds now, and stops there', () => {
    expect(balancesOf(history, bucketsOf(history, ANY_TIME, now), 333n, now)).toEqual([790n, 333n]);
    const days = balancesOf(history, bucketsOf(history, '2026-12', now), 333n, now);
    expect(days).toHaveLength(23);
    expect(days[0]).toBe(790n);
    expect(days.at(-1)).toBe(333n);
  });
});

it('percentOf is 0 of nothing, and may pass 100', () => {
  expect(percentOf(5n, 0n)).toBe(0);
  expect(percentOf(1n, 3n)).toBe(33.3);
  expect(percentOf(3n, 2n)).toBe(150);
});
