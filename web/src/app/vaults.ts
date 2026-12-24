// Vaults with an heir (heir.rs): a coin its owner can take back at any time,
// and that an heir can take from a chosen date on. Paying one is an ordinary
// send to the vault's code; taking the money out is a send from it, as for a
// cheque (cheques.ts). The codes:
//   abyss-vault:1:<network>:0:<date>:<nau>:<owner>:<heir>:<find>:<check>
//   abyss-heir:1:<network>:<height>:<date>:<nau>:<owner>:<secret>:<find>:<check>
// The first is worth nothing without the owner's seed phrase. The second is
// the money, from its date on. The core reads them; here only their outline.

import type { WalletCore } from '../backend/types';
import type { HistoryRecord, Network } from '../storage/db';
import type { EngineParts } from './engineParts';
import { chequeState } from './cheques';
import { cleanNote } from './send';

const VAULTS = 'vaults';
const HEX = '[0-9a-f]{80}';
const CODE = new RegExp(`^abyss-(vault|heir):1:(main|testnet-\\d+|regtest):(\\d{1,12}):(\\d{1,16}):(\\d{1,40}):${HEX}:${HEX}:${HEX}:[0-9a-f]{8}$`);

export interface VaultCode {
  kind: 'vault' | 'heir';
  /** The core's name of the network. */
  network: string;
  height: number;
  dateMs: number;
  amountNau: string;
  /** The code itself, clean of what stood around it. */
  text: string;
}

/** The vault's code in a scanned or pasted text, or null. */
export function readVaultCode(text: string): VaultCode | null {
  const found = /abyss-(?:vault|heir):[a-z0-9:-]+/i.exec(text)?.[0].toLowerCase() ?? '';
  const m = CODE.exec(found);
  return m ? { kind: m[1] as VaultCode['kind'], network: m[2], height: Number(m[3]), dateMs: Number(m[4]), amountNau: m[5], text: found } : null;
}

/**
 * Whether vaults and names are offered on this network. On the main one only
 * to whoever turned trials on in Settings, and a vault then holds TRIAL_NPT at
 * most (the core refuses more), until others have checked its rule.
 */
export const trialsOn = (settings: { network: Network; realTrials?: boolean }) => settings.network !== 'main' || settings.realTrials === true;
export const TRIAL_NPT = 5n;

/** A vault this wallet made. */
export interface Vault {
  id: string;
  /** Pays it, and with this wallet's seed phrase takes it back. */
  code: string;
  heirCode: string;
  /** As typed, in NPT. */
  amount: string;
  dateMs: number;
  /** The heir's name, for the person only. */
  label: string;
  createdAt: number;
  height: number;
  /** Set once it was opened, as last seen. */
  goneAt?: number;
}

/** Vaults from the private note or a backup file: only what reads as one. */
export function vaultsFromFile(value: unknown): Vault[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 200).flatMap((each: Partial<Vault> | null) => {
    if (!each || typeof each !== 'object' || typeof each.code !== 'string' || typeof each.heirCode !== 'string') return [];
    const [code, heir] = [readVaultCode(each.code), readVaultCode(each.heirCode)];
    if (code?.kind !== 'vault' || heir?.kind !== 'heir' || heir.dateMs !== code.dateMs || typeof each.id !== 'string' || typeof each.amount !== 'string' || typeof each.createdAt !== 'number') return [];
    return [{ id: each.id, code: code.text, heirCode: heir.text, amount: each.amount, dateMs: code.dateMs, label: typeof each.label === 'string' ? cleanNote(each.label) : '', createdAt: each.createdAt, height: heir.height, ...(typeof each.goneAt === 'number' ? { goneAt: each.goneAt } : {}) }];
  });
}

export async function readVaults(core: WalletCore, engine: EngineParts, accountId: string): Promise<Vault[]> {
  if (engine.where(accountId, 'private') !== 'engine') return [];
  const notes = (await core.storeRead!(accountId, 'private')) as { key: string; value: unknown }[];
  return vaultsFromFile(notes.find((n) => n.key === VAULTS)?.value);
}

/** Change the kept vaults, from what is kept now. Throws when they cannot be kept. */
export async function changeVaults(core: WalletCore, engine: EngineParts, accountId: string, change: (vaults: Vault[]) => Vault[]): Promise<Vault[]> {
  if (engine.where(accountId, 'private') !== 'engine' || !core.storeCommit) throw new Error('Vaults cannot be kept for this wallet on this device.');
  const vaults = change(await readVaults(core, engine, accountId));
  await core.storeCommit(accountId, [vaults.length === 0 ? { op: 'deletePrivate', key: VAULTS } : { op: 'putPrivate', key: VAULTS, value: vaults }]);
  return vaults;
}

/** Where a vault stands, by the send that pays into it (see chequeState). */
export const vaultState = (vault: Vault, history: HistoryRecord[]) => chequeState({ address: vault.code, goneAt: vault.goneAt }, history);
