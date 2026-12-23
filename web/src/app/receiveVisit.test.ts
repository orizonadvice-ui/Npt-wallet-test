import { describe, expect, it } from 'vitest';

import { forgetReceiveVisit, forgetReceiveVisits, keepReceiveVisit, receiveStretch, receiveVisit, type ReceiveVisit } from './receiveVisit';

function visit(amount: string): ReceiveVisit {
  return { tab: 'request', kind: 'generation', indices: { generation: 2, ec_hybrid: 0, viewing: 0 }, amount, label: 'Corner Bakery', note: '', atOpen: { keys: new Set(['a']), pending: new Set() } };
}

describe("Receive's visit", () => {
  it('is kept for its wallet, as it was left', () => {
    keepReceiveVisit('w1', visit('5'), receiveStretch());
    expect(receiveVisit('w1')).toEqual(visit('5'));
    expect(receiveVisit('w2')).toBeUndefined();
  });

  it('goes when another wallet is chosen', () => {
    keepReceiveVisit('w1', visit('5'), receiveStretch());
    forgetReceiveVisits();
    expect(receiveVisit('w1')).toBeUndefined();
  });

  it('is not kept by a screen that closes after the wallet changed', () => {
    const openedIn = receiveStretch();
    forgetReceiveVisits();
    keepReceiveVisit('w1', visit('5'), openedIn);
    expect(receiveVisit('w1')).toBeUndefined();
  });

  it('goes with a wallet that is removed, and leaves the others', () => {
    keepReceiveVisit('w1', visit('5'), receiveStretch());
    keepReceiveVisit('w2', visit('7'), receiveStretch());
    forgetReceiveVisit('w1');
    expect(receiveVisit('w1')).toBeUndefined();
    expect(receiveVisit('w2')?.amount).toBe('7');
  });
});
