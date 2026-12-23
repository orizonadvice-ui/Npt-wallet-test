// The payments each of this wallet's addresses received: the count on an
// address's row on Receive, and History narrowed to one address.
//
// Both are taken from the entries History lists, by one rule, so a row's
// count is the number of rows its link shows. Change and a payment to
// oneself are folded into their send (util/history.ts), so they are not
// payments to the address; neither is one that never arrived.

import type { KeyKind } from '../backend/types';
import type { HistoryRecord, UtxoRecord } from '../storage/db';
import { coinKeyOfReceipt, type HistoryEntry } from '../util/history';
import { addressKey, coinAddressKey, type AddressLabels } from './addressLabels';

/** The address types by what each is for; the protocol's own names are on Receive. */
export const KIND_LABELS: Record<KeyKind, string> = {
  generation: 'Standard',
  ec_hybrid: 'Short',
  viewing: 'View-only',
};

const ADDRESS_KEY = /^(generation|ec_hybrid|viewing):(\d{1,9})$/;

/** The type and number an address key names, or null for anything else. */
export function parseAddressKey(key: unknown): { kind: KeyKind; index: number } | null {
  const m = typeof key === 'string' ? ADDRESS_KEY.exec(key) : null;
  return m ? { kind: m[1] as KeyKind, index: Number(m[2]) } : null;
}

/** The wallet's coins by their key, for looking up many receipts. */
export function coinsByKey(utxos: UtxoRecord[]): Map<string, UtxoRecord> {
  return new Map(utxos.map((u) => [u.hash, u]));
}

/** The address a received row was paid to: said on the row while the payment is on its way, by its coin after. */
export function receiptAddressKey(row: HistoryRecord, coins: ReadonlyMap<string, UtxoRecord>): string | null {
  if (row.kind !== 'received') return null;
  const key = row.keyKind !== undefined && row.keyIndex !== undefined ? addressKey(row.keyKind, row.keyIndex) : coinAddressKey(coins.get(coinKeyOfReceipt(row))?.stored);
  return parseAddressKey(key) ? key : null;
}

/** The address an entry of History is a payment to, or null: for a send, a move to oneself, and a payment that never arrived. */
export function paidToKey(entry: HistoryEntry, coins: ReadonlyMap<string, UtxoRecord>): string | null {
  if (entry.kind !== 'received' || entry.record.status === 'failed') return null;
  return receiptAddressKey(entry.record, coins);
}

/** How many payments each address received. */
export function paymentCounts(entries: HistoryEntry[], coins: ReadonlyMap<string, UtxoRecord>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const key = paidToKey(e, coins);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * An address without a name, as a sentence says it: "main address",
 * "address 3", "Short address 3". Standard goes unsaid: nearly every
 * address is one.
 */
export function addressPhrase(key: string): string {
  const a = parseAddressKey(key);
  if (!a) return 'address';
  const type = a.kind === 'generation' ? '' : `${KIND_LABELS[a.kind]} `;
  return `${type}${a.index === 0 ? 'main address' : `address ${a.index}`}`;
}

/** Which address, for the person whose it is: "Your address for Alice", "Your main address", "Your Short address 3". */
export function yourAddress(key: string, labels: AddressLabels): string {
  return labels[key] ? `Your address for ${labels[key]}` : `Your ${addressPhrase(key)}`;
}
