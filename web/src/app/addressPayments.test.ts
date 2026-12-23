import { describe, expect, it } from 'vitest';

import type { KeyKind } from '../backend/types';
import type { HistoryRecord, UtxoRecord } from '../storage/db';
import { groupHistory } from '../util/history';
import { addressPhrase, coinsByKey, paidToKey, parseAddressKey, paymentCounts, receiptAddressKey, yourAddress } from './addressPayments';

const A = 'acct';
function sent(over: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    key: `${A}:sent:tx1`,
    accountId: A,
    kind: 'sent',
    status: 'confirmed',
    txid: 'tx1',
    amountNau: '5000',
    feeNau: '300',
    timestampMs: 1000,
    height: 42,
    inputHashes: ['in1'],
    recipient: 'nolga1abc',
    error: null,
    ...over,
  };
}
function received(hash: string, amountNau: string, height: number | null = 42, over: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    key: `${A}:recv:${hash}`,
    accountId: A,
    kind: 'received',
    status: 'confirmed',
    txid: '',
    amountNau,
    feeNau: null,
    timestampMs: 900,
    height,
    inputHashes: [],
    recipient: null,
    error: null,
    ...over,
  };
}
/** A payment on its way in: no coin yet, the address on the row. */
function arriving(commitment: string, amountNau: string, kind: KeyKind, index: number, over: Partial<HistoryRecord> = {}): HistoryRecord {
  return received(commitment, amountNau, null, { key: `${A}:in:${commitment}`, status: 'pending', keyKind: kind, keyIndex: index, ...over });
}
/** A coin paid to an address; `own` is the height this seed built it at, null when someone else did. */
function coin(hash: string, amountNau: string, kind: string, index: number, own: number | null = null, spentHeight: number | null = null): UtxoRecord {
  return {
    key: `${A}:${hash}`,
    accountId: A,
    hash,
    stored: { key_kind: kind, key_index: index, own_build_height: own } as unknown as UtxoRecord['stored'],
    amountNau,
    amount: '',
    confirmedHeight: 1,
    confirmedTimestampMs: 0,
    releaseDateMs: null,
    spentHeight,
    spentTxid: null,
    pendingTxid: null,
  };
}

describe('an address key', () => {
  it('names a type and a number', () => {
    expect(parseAddressKey('generation:0')).toEqual({ kind: 'generation', index: 0 });
    expect(parseAddressKey('ec_hybrid:12')).toEqual({ kind: 'ec_hybrid', index: 12 });
    expect(parseAddressKey('viewing:3')).toEqual({ kind: 'viewing', index: 3 });
  });
  it('is nothing else', () => {
    for (const not of ['symmetric:1', 'generation:', 'generation:-1', 'generation:1.5', 'generation:1 ', ' generation:1', 'generation:1234567890', '', 3, null, undefined, { paidTo: 'generation:1' }]) {
      expect(parseAddressKey(not)).toBeNull();
    }
  });
});

describe('the address a payment was paid to', () => {
  it('is said on the row while the payment is on its way', () => {
    expect(receiptAddressKey(arriving('c1', '700', 'ec_hybrid', 2), new Map())).toBe('ec_hybrid:2');
  });
  it('is its coin’s after', () => {
    const coins = coinsByKey([coin('a', '700', 'generation', 3), coin('b', '100', 'viewing', 0)]);
    expect(receiptAddressKey(received('a', '700'), coins)).toBe('generation:3');
    expect(receiptAddressKey(received('b', '100'), coins)).toBe('viewing:0');
  });
  it('is not known without the coin, or for a type Receive does not offer', () => {
    expect(receiptAddressKey(received('gone', '700'), new Map())).toBeNull();
    expect(receiptAddressKey(received('s', '700'), coinsByKey([coin('s', '700', 'symmetric', 0)]))).toBeNull();
  });
  it('is not asked of a send', () => {
    expect(receiptAddressKey(sent(), coinsByKey([coin('in1', '9000', 'generation', 1)]))).toBeNull();
  });
});

describe('the payments an address received', () => {
  it('are each a row of History, a coin at a time, spent or not', () => {
    const utxos = [coin('a', '700', 'generation', 1), coin('b', '200', 'generation', 1, null, 60), coin('c', '50', 'generation', 2)];
    const rows = [received('a', '700', 40), received('b', '200', 41), received('c', '50', 44)];
    const counts = paymentCounts(groupHistory(rows, utxos), coinsByKey(utxos));
    expect([...counts]).toEqual([
      ['generation:1', 2],
      ['generation:2', 1],
    ]);
  });

  it('leave out change and a payment to oneself', () => {
    // A send from address 0's coin: its change comes back to address 0, and it pays this wallet's own address 1 too.
    const utxos = [coin('in1', '10000', 'generation', 0), coin('chg', '4700', 'generation', 0, 42), coin('self', '5000', 'generation', 1, 42), coin('gift', '900', 'generation', 1)];
    const rows = [sent({ changeNau: '4700' }), received('chg', '4700'), received('self', '5000'), received('in1', '10000', 30), received('gift', '900', 43)];
    const entries = groupHistory(rows, utxos);
    const counts = paymentCounts(entries, coinsByKey(utxos));
    expect(counts.get('generation:0')).toBe(1);
    expect(counts.get('generation:1')).toBe(1);
  });

  it('count one on its way, and not one that never arrived', () => {
    const utxos = [coin('a', '700', 'generation', 1)];
    const rows = [arriving('c1', '300', 'generation', 1), arriving('c2', '400', 'generation', 1, { status: 'failed' }), received('a', '700', 40)];
    const entries = groupHistory(rows, utxos);
    const coins = coinsByKey(utxos);
    expect(paymentCounts(entries, coins).get('generation:1')).toBe(2);
    expect(entries.map((e) => paidToKey(e, coins))).toEqual(['generation:1', null, 'generation:1']);
  });

  it('count as many as History lists for the address', () => {
    const utxos = [
      coin('in1', '10000', 'generation', 0),
      coin('chg', '4700', 'generation', 0, 42),
      coin('a', '700', 'ec_hybrid', 1),
      coin('b', '200', 'generation', 1),
      coin('c', '50', 'generation', 1, null, 70),
    ];
    const rows = [arriving('c9', '10', 'generation', 1), sent({ changeNau: '4700' }), received('chg', '4700'), received('a', '700', 50), received('b', '200', 51), received('c', '50', 52), received('in1', '10000', 30)];
    const entries = groupHistory(rows, utxos);
    const coins = coinsByKey(utxos);
    const counts = paymentCounts(entries, coins);
    for (const [key, count] of counts) expect(entries.filter((e) => paidToKey(e, coins) === key)).toHaveLength(count);
    expect(Object.fromEntries(counts)).toEqual({ 'generation:1': 3, 'ec_hybrid:1': 1, 'generation:0': 1 });
  });
});

describe('an address in words', () => {
  it('goes by its number, with its type when it is not Standard', () => {
    expect(addressPhrase('generation:0')).toBe('main address');
    expect(addressPhrase('generation:3')).toBe('address 3');
    expect(addressPhrase('ec_hybrid:0')).toBe('Short main address');
    expect(addressPhrase('ec_hybrid:3')).toBe('Short address 3');
    expect(addressPhrase('viewing:2')).toBe('View-only address 2');
  });
  it('goes by its name where it has one', () => {
    const labels = { 'generation:1': 'Alice' };
    expect(yourAddress('generation:1', labels)).toBe('Your address for Alice');
    expect(yourAddress('generation:0', labels)).toBe('Your main address');
    expect(yourAddress('generation:3', labels)).toBe('Your address 3');
    expect(yourAddress('ec_hybrid:3', labels)).toBe('Your Short address 3');
  });
});
