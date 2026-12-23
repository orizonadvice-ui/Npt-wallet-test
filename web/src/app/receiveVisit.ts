// A visit to Receive, per wallet, for this session: the tab and the address
// showing, the request being written, and what History held when the visit
// began, which "pending", "received" and "Paid in full" are counted from. A
// lock takes the screen away, and the moment someone looks back at the
// phone to see whether the money came is right after one. In memory only;
// a reload starts afresh, and so does a change of wallet.

import type { KeyKind } from '../backend/types';

export interface ReceiveVisit {
  tab: 'address' | 'request';
  kind: KeyKind;
  indices: Record<KeyKind, number>;
  amount: string;
  label: string;
  note: string;
  /** History's rows and the payments on their way when the count began; null until History is read. */
  atOpen: { keys: Set<string>; pending: Set<string> } | null;
}

// Visits are kept for one stretch between changes of wallet. A screen that
// closes after such a change keeps nothing: it was opened before it.
let stretch = 0;
const visits = new Map<string, ReceiveVisit>();

export function receiveStretch(): number {
  return stretch;
}

export function receiveVisit(accountId: string): ReceiveVisit | undefined {
  return visits.get(accountId);
}

/** Keep a visit as its screen closes; `since` is the stretch the screen opened in. */
export function keepReceiveVisit(accountId: string, visit: ReceiveVisit, since: number): void {
  if (since === stretch) visits.set(accountId, visit);
}

/** A wallet removed: nothing of it stays. */
export function forgetReceiveVisit(accountId: string): void {
  visits.delete(accountId);
}

/** Another wallet is the one in use: every visit goes. */
export function forgetReceiveVisits(): void {
  stretch += 1;
  visits.clear();
}
