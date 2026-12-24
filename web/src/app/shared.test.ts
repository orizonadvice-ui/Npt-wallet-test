import { describe, expect, it } from 'vitest';

import { findCode, keyFor, sharedFromFile, TRIES } from './shared';

describe('shared vaults', () => {
  it('never uses a one-time key for two payments', () => {
    let signed: string[] = [];
    const used = new Map<number, string>();
    for (const payment of ['a', 'b', 'a', 'c', 'b', 'd', 'a']) {
      const next = keyFor(signed, payment);
      expect(used.get(next.one) ?? payment).toBe(payment);
      used.set(next.one, payment);
      signed = next.signed;
    }
    expect(signed).toHaveLength(TRIES);
    expect(() => keyFor(signed, 'e')).toThrow('no more');
    expect(keyFor(signed, 'd').one).toBe(3);
  });

  it('finds a code in a message, also one a messenger broke into lines', () => {
    expect(findCode('Here: abyss-key:1:regtest:ab:cd:ef thanks', 'key')).toBe('abyss-key:1:regtest:ab:cd:ef');
    expect(findCode('ok? abyss-approve:1:AbC_\n-9:12ab34cd thanks', 'approve')).toBe('abyss-approve:1:AbC_-9:12ab34cd');
    expect(findCode('abyss-key:1:regtest:ab', 'shared')).toBeNull();
  });

  it('keeps which keys were used in a backup, and drops what does not read', () => {
    const vault = { id: 'x', code: 'abyss-shared:1:regtest:1:2:3:ab:cd.ef,gh.ij:12', amount: '1', need: 2, of: 3, height: 1, label: 'Shop', createdAt: 5, signed: ['a'] };
    expect(sharedFromFile([vault, { ...vault, signed: 'no' }, null, { ...vault, code: 'x' }])).toEqual([vault]);
  });
});
