// Shared vaults (shared.rs): one coin that several people hold together, of
// whom some number must agree before it moves. No server: members pass three
// kinds of text to each other, in any messenger.
//   abyss-key:2:…      a member's key, given to whoever makes the vault
//   abyss-shared:2:…   the vault, given to every member; pays it, opens nothing
//   abyss-approve:2:…  a payment from it, with the signatures so far
//
// Each member's key holds 1,024 one-time keys. Signing two different payments
// with one of them would let someone forge a third, so which are used is
// written down here before a signature is made; the core draws the next.

import type { WalletCore } from '../backend/types';
import type { HistoryRecord } from '../storage/db';
import { chequeState } from './cheques';
import type { EngineParts } from './engineParts';
import { cleanNote } from './send';

const SHARED = 'shared';

type Kind = 'key' | 'shared' | 'approve';

/** The code of one of these kinds in a scanned or pasted text, or null. */
export function findCode(text: string, kind: Kind): string | null {
  // A messenger may break a long approval into lines; its check, eight digits, ends it.
  const found = (kind === 'approve' ? /abyss-approve:2:[A-Za-z0-9_-]+:[0-9a-f]{8}/ : new RegExp(`abyss-${kind}:2:[a-z0-9:.,-]+`)).exec(text.replace(/\s+/g, kind === 'approve' ? '' : ' '))?.[0];
  return found ?? null;
}

export interface SharedVault {
  id: string;
  code: string;
  /** In NPT, for showing. */
  amount: string;
  need: number;
  of: number;
  height: number;
  label: string;
  createdAt: number;
  goneAt?: number;
  /** Taken off the list. What it signed is still kept: those keys are used up. */
  hidden?: true;
  /** What this wallet signed, each as `<one-time key>|<address>|<fee>`. */
  signed: string[];
}

/** From the private note or a backup file: only what reads as one. */
export function sharedFromFile(value: unknown): SharedVault[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 200).flatMap((v: Partial<SharedVault> | null) => {
    if (!v || typeof v !== 'object' || typeof v.id !== 'string' || typeof v.code !== 'string' || findCode(v.code, 'shared') !== v.code) return [];
    if (typeof v.amount !== 'string' || typeof v.need !== 'number' || typeof v.of !== 'number' || typeof v.height !== 'number' || typeof v.createdAt !== 'number') return [];
    if (!Array.isArray(v.signed) || !v.signed.every((s) => typeof s === 'string')) return [];
    return [{ id: v.id, code: v.code, amount: v.amount, need: v.need, of: v.of, height: v.height, label: typeof v.label === 'string' ? cleanNote(v.label) : '', createdAt: v.createdAt, signed: v.signed, ...(typeof v.goneAt === 'number' ? { goneAt: v.goneAt } : {}), ...(v.hidden === true ? { hidden: true as const } : {}) }];
  });
}

export async function readShared(core: WalletCore, engine: EngineParts, accountId: string): Promise<SharedVault[]> {
  if (engine.where(accountId, 'private') !== 'engine') return [];
  const notes = (await core.storeRead!(accountId, 'private')) as { key: string; value: unknown }[];
  return sharedFromFile(notes.find((n) => n.key === SHARED)?.value);
}

/** Change the kept vaults, from what is kept now. Throws when they cannot be kept. */
export async function changeShared(core: WalletCore, engine: EngineParts, accountId: string, change: (all: SharedVault[]) => SharedVault[]): Promise<SharedVault[]> {
  if (engine.where(accountId, 'private') !== 'engine' || !core.storeCommit) throw new Error('Vaults cannot be kept for this wallet on this device.');
  const all = change(await readShared(core, engine, accountId));
  await core.storeCommit(accountId, [all.length === 0 ? { op: 'deletePrivate', key: SHARED } : { op: 'putPrivate', key: SHARED, value: all }]);
  return all;
}

/**
 * The one-time keys that may not sign again, and the one that signed `payment`
 * from this vault before, if any. Used means used in any vault: whoever made
 * them can have put one member's key into several.
 */
export function usedKeys(all: SharedVault[], vault: SharedVault, payment: string): { used: number[]; before: number | null } {
  const at = vault.signed.find((s) => s.slice(s.indexOf('|') + 1) === payment);
  return { used: all.flatMap((v) => v.signed).map((s) => Number.parseInt(s, 10)).filter(Number.isInteger), before: at === undefined ? null : Number.parseInt(at, 10) };
}

/** Take a vault off the list, keeping what must not be forgotten. */
export const withoutVault = (all: SharedVault[], id: string): SharedVault[] => all.flatMap((v) => (v.id !== id ? [v] : v.signed.length > 0 ? [{ ...v, hidden: true as const }] : []));

/** Where a shared vault stands, for the wallet that paid it; the others learn it from the chain. */
export const sharedState = (vault: SharedVault, history: HistoryRecord[]) => chequeState({ address: vault.code, goneAt: vault.goneAt }, history);
