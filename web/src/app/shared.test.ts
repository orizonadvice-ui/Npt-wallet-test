import { describe, expect, it } from 'vitest';

import { findCode, sharedFromFile, usedKeys } from './shared';

describe('shared vaults', () => {
  it('knows which one-time keys are used, and which signed a payment', () => {
    const signed = ['12|nolga1x|300', '7|nolga1y|300'];
    expect(usedKeys(signed, 'nolga1y|300')).toEqual({ used: [12, 7], before: 7 });
    expect(usedKeys(signed, 'nolga1x|301')).toEqual({ used: [12, 7], before: null });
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
