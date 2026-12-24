// Many small coins: a send that spends more than about ten is often left
// unfinished by the nodes that prove for others (neptune-core issue 128). The
// way out is to join the smallest into one, a few at a time, by an ordinary
// send to oneself.

import type { JoinCoins, UtxoRecord } from '../storage/db';

/** The most coins a send, or one round of joining, should spend. */
export const COINS_AT_ONCE = 8;

/** The next round: the smallest coins free to spend, or null when it is not worth its fee. */
export function nextJoin(utxos: Pick<UtxoRecord, 'hash' | 'amountNau' | 'spentHeight' | 'pendingTxid' | 'releaseDateMs'>[], feeNau: bigint, nowMs: number): (JoinCoins & { free: number }) | null {
  const free = utxos
    .filter((u) => u.spentHeight === null && u.pendingTxid === null && (u.releaseDateMs === null || u.releaseDateMs <= nowMs))
    .sort((a, b) => (BigInt(a.amountNau) < BigInt(b.amountNau) ? -1 : BigInt(a.amountNau) > BigInt(b.amountNau) ? 1 : 0));
  const picked = free.slice(0, COINS_AT_ONCE);
  const sumNau = picked.reduce((sum, u) => sum + BigInt(u.amountNau), 0n);
  if (picked.length < 2 || sumNau <= 2n * feeNau) return null;
  return { coins: picked.map((u) => u.hash), sumNau, free: free.length };
}
