// Payments that arrive while the app is closed, on Android: the phone looks
// through new blocks now and then for the public marks of this wallet's
// addresses, and says that something may have come (WatchService.kt). What
// it needs is left with it after each sync, while the wallet is open.

import { SCAN_LOOKAHEAD, type NextKeyIndices } from '../backend/types';

/**
 * The marks to look for, 32 hex digits each: an announcement's purpose and
 * its receiver, as the node writes them. `flags` is the core's text, in the
 * order it goes through the keys (scan.rs, announcement_flags): each kind up
 * to the lookahead past its next unused one.
 *
 * Change comes back to viewing addresses, with a mark like any payment's.
 * With a send under way (`pending`), viewing addresses not used before are
 * left out, or the person would be told of their own change. Symmetric keys
 * are never paid by anyone else.
 */
export function marksToWatch(flags: string, next: NextKeyIndices, pending: boolean): string[] {
  const all = [...flags.matchAll(/"flag":(\d+),"receiver_id":(\d+)/g)].map((m) => BigInt(m[1]).toString(16).padStart(16, '0') + BigInt(m[2]).toString(16).padStart(16, '0'));
  const count = (used: number) => used + SCAN_LOOKAHEAD + 1;
  const viewing = count(next.generation) + count(next.ec_hybrid);
  return [...all.slice(0, viewing), ...all.slice(viewing, viewing + (pending ? next.viewing : count(next.viewing)))];
}
