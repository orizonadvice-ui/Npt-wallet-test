import { describe, expect, it } from 'vitest';

import type { HistoryEntry } from '../util/history';
import { categoriesOf, NO_PLAN, planFromFile, planIsEmpty, withCategory } from './moneyPlan';

const send = (coin: string, recipient: string | null, more: object = {}): HistoryEntry =>
  ({ kind: 'sent', record: { key: coin, kind: 'sent', inputHashes: [coin], recipient, ...more } }) as unknown as HistoryEntry;

describe('categories', () => {
  const newest = send('aa:1', 'alice');
  const older = send('bb:2', 'alice');
  const other = send('cc:3', 'bob');
  const all = [newest, older, other];

  it('are as chosen, and otherwise as last chosen for the same recipient', () => {
    const of = categoriesOf(all, withCategory(NO_PLAN, older.record, 'food'));
    expect(of(older)).toEqual({ category: 'food', guessed: false });
    expect(of(newest)).toEqual({ category: 'food', guessed: true });
    expect(of(other)).toEqual({ category: null, guessed: false });
  });

  it('can be taken away for one send, and follow the newest choice', () => {
    const plan = withCategory(withCategory(NO_PLAN, older.record, 'food'), newest.record, null);
    expect(categoriesOf(all, plan)(newest)).toEqual({ category: null, guessed: false });
    const changed = withCategory(withCategory(NO_PLAN, older.record, 'food'), newest.record, 'gifts');
    expect(categoriesOf([send('dd:4', 'alice'), ...all], changed)(send('dd:4', 'alice')).category).toBe('gifts');
  });

  it('are not guessed for a send whose recipient is unknown', () => {
    const of = categoriesOf([send('ee:1', null)], withCategory(NO_PLAN, send('ff:1', null).record, 'food'));
    expect(of(send('ee:1', null)).category).toBeNull();
  });
});

describe('planFromFile', () => {
  it('keeps only what reads as a plan', () => {
    const plan = { categories: { 'aa:1': 'food', 'bb:2': 'none' }, budgetNau: '100', goal: { name: 'A bike', nau: '5' } };
    expect(planFromFile(plan)).toEqual(plan);
    expect(planFromFile({ categories: { 'not a coin': 'food', 'aa:1': 'nonsense', 'bb:2': 7, 'cc:3': 'toString' }, budgetNau: '-1', goal: { name: 'x', nau: '0' } })).toEqual(NO_PLAN);
    expect(planIsEmpty(planFromFile(null))).toBe(true);
    expect(planIsEmpty(planFromFile([]))).toBe(true);
  });
});
