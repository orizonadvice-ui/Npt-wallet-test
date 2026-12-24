import { describe, expect, it } from 'vitest';

import { COINS_AT_ONCE, nextJoin } from './joinCoins';

const coin = (n: number, more = {}) => ({ hash: `c${n}`, amountNau: String(n), spentHeight: null, pendingTxid: null, releaseDateMs: null, ...more });

describe('joining small coins', () => {
  it('takes the smallest that are free, a round at a time', () => {
    const coins = Array.from({ length: 12 }, (_, i) => coin(12 - i));
    const join = nextJoin([...coins, coin(1000, { spentHeight: 4 }), coin(1, { hash: 'held', pendingTxid: 't' }), coin(2, { hash: 'later', releaseDateMs: 50 })], 3n, 10)!;
    expect(join.coins).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']);
    expect(join.coins).toHaveLength(COINS_AT_ONCE);
    expect(join.sumNau).toBe(36n);
    expect(join.free).toBe(12);
  });

  it('is not offered for one coin, or for less than it costs', () => {
    expect(nextJoin([coin(500)], 3n, 0)).toBeNull();
    expect(nextJoin([coin(2), coin(4)], 3n, 0)).toBeNull();
    expect(nextJoin([coin(3), coin(4)], 3n, 0)).not.toBeNull();
  });
});
