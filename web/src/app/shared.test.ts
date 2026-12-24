import { describe, expect, it } from 'vitest';

import { findCode, sharedFromFile, usedKeys, withoutVault } from './shared';

describe('shared vaults', () => {
  const vault = { id: 'x', code: 'abyss-shared:2:regtest:1:2:3:ab:cd.ef,gh.ij:12', amount: '1', need: 2, of: 3, height: 1, label: 'Shop', createdAt: 5, signed: ['12|nolga1x|300', '7|nolga1y|300'] };

  it('knows which one-time keys are used, in any vault, and which signed a payment from this one', () => {
    const other = { ...vault, id: 'y', signed: ['9|nolga1y|300'] };
    expect(usedKeys([vault, other], vault, 'nolga1y|300')).toEqual({ used: [12, 7, 9], before: 7 });
    expect(usedKeys([vault, other], other, 'nolga1x|300')).toEqual({ used: [12, 7, 9], before: null });
  });

  it('remembers the used keys of a vault taken off the list', () => {
    const left = sharedFromFile(withoutVault([vault, { ...vault, id: 'y', signed: [] }], 'x'));
    expect(left).toEqual([{ ...vault, hidden: true }, { ...vault, id: 'y', signed: [] }]);
    expect(withoutVault(left, 'y')).toEqual([{ ...vault, hidden: true }]);
  });

  it('finds a code in a message, also one a messenger broke into lines', () => {
    expect(findCode('Here: abyss-key:2:regtest:ab:cd:ef thanks', 'key')).toBe('abyss-key:2:regtest:ab:cd:ef');
    expect(findCode('ok? abyss-approve:2:AbC_\n-9:12ab34cd thanks', 'approve')).toBe('abyss-approve:2:AbC_-9:12ab34cd');
    expect(findCode('abyss-key:2:regtest:ab', 'shared')).toBeNull();
  });

  it('keeps which keys were used in a backup, and drops what does not read', () => {
    expect(sharedFromFile([vault, { ...vault, signed: 'no' }, null, { ...vault, code: 'x' }])).toEqual([vault]);
    // One of the first kind has another lock, which this version does not open.
    expect(sharedFromFile([{ ...vault, code: vault.code.replace(':2:regtest', ':1:regtest') }])).toEqual([]);
  });
});
