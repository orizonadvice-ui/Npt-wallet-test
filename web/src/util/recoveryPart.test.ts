import { describe, expect, it } from 'vitest';

import { partText, readPart } from './recoveryPart';

const words = 'because curtain remove marble divide what early tilt debate evidence tag ramp acquire side tenant cloud nature index'.split(' ');
const part = { index: 2, of: 3, need: 2, set: '0a1b2c3d', check: 'deadbeef', words };

describe('a recovery part as text', () => {
  it('comes back as it was, from a code or a paste broken over lines', () => {
    expect(readPart(partText(part))).toEqual(part);
    expect(readPart(`  ${partText(part).toUpperCase().replace('-TILT', '\n-TILT')} `)).toEqual(part);
  });

  it('is nothing else', () => {
    for (const text of ['', words.join(' '), 'neptunecash:nolgam1abc', partText({ ...part, words: words.slice(1) }), partText({ ...part, set: null }), `${partText(part)}-extra`]) expect(readPart(text)).toBeNull();
  });
});
