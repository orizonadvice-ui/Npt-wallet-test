import { describe, expect, it } from 'vitest';

import { SCAN_LOOKAHEAD } from '../backend/types';
import { marksToWatch } from './watch';

const next = { generation: 2, ec_hybrid: 0, viewing: 3 };
const per = SCAN_LOOKAHEAD + 1;
const kinds: [number, number][] = [[79, 2 + per], [80, per], [81, 3 + per], [82, per]];
const flags = JSON.stringify(kinds.flatMap(([flag, n]) => Array.from({ length: n }, (_, i) => ({ flag, receiver_id: i })))).replace('"receiver_id":0', '"receiver_id":18446744069414584320');

describe('marks to watch', () => {
  it('writes them as the node does, without losing digits', () => {
    expect(marksToWatch(flags, next, false)[0]).toBe('000000000000004fffffffff00000000');
  });
  it('covers every address that can be paid, and no symmetric key', () => {
    const marks = marksToWatch(flags, next, false);
    expect(marks).toHaveLength(2 + per + per + 3 + per);
    expect(marks.some((m) => m.startsWith('0000000000000052'))).toBe(false);
  });
  it('leaves out where the change of a send under way will go', () => {
    const viewing = marksToWatch(flags, next, true).filter((m) => m.startsWith('0000000000000051'));
    expect(viewing.map((m) => Number(`0x${m.slice(16)}`))).toEqual([0, 1, 2]);
  });
});
