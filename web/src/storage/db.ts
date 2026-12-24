// IndexedDB schema for Abyss.
//
// Every store is keyed by account id and network so several accounts and
// both networks can coexist. The wallet core's own types
// (StoredUtxo, ScannedBlock, SendSummary) are stored as it produces them.

import type { CoinKeyKind, NextKeyIndices } from '../backend/types';
import type { FiatCurrency } from '../util/fiat';
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';

export type Network = 'main' | 'testnet' | 'regtest';

/** The password-wrapped seed and the parameters needed to unwrap it. */
export interface SeedEnvelope {
  version: 1;
  kdf: { name: 'argon2id'; mKib: number; tCost: number; pCost: number; salt: string };
  /** AES-256-GCM over the 32-byte content key, keyed by the Argon2 output. */
  wrappedContentKey: { iv: string; ciphertext: string };
  /** AES-256-GCM over the UTF-8 seed phrase, keyed by the content key. */
  seed: { iv: string; ciphertext: string };
}

/** See AccountRecord.seedUnlock. */
export interface SeedUnlock {
  /** HKDF-SHA256's salt, 16 random bytes. */
  salt: string;
  /** AES-256-GCM over the 32-byte content key, keyed by HKDF over the seed phrase. */
  wrappedContentKey: { iv: string; ciphertext: string };
}

export interface AccountRecord {
  id: string;
  network: Network;
  createdAt: number;
  /** First block height worth scanning for this account; 0 means unknown
   * (the node was unreachable at creation) and becomes the tip at first sync. */
  birthdayHeight: number;
  envelope: SeedEnvelope;
  /**
   * Address of key 0. No longer written: it tied this device to its
   * payments for anyone who could read the database, and every screen that
   * shows an address derives it from the keys. Older records carry it until
   * their wallet's next unlock deletes it.
   */
  address0?: string;
  /** Next unused derivation index per key kind, advanced by scanning. */
  nextKeyIndices: NextKeyIndices;
  /** True once the user confirmed the seed phrase. */
  backupConfirmed: boolean;
  /** The wallet's name on this device, for telling several apart. Absent on the first wallets ever made. */
  name?: string;
  /**
   * A fast restore is pending: the next sync asks the node's coin index
   * which blocks are this wallet's and scans only those, instead of every
   * block from the start height. Cleared when it has run.
   */
  /** Or 'rebuild': the engine's marker for a chain being rebuilt, seen only in the account as the screens are given it. */
  restore?: 'fast' | 'rebuild';
  /** When the local view was last rebuilt through the node's coin index; absent when it was scanned from the start block. */
  restoredAt?: number;
  /**
   * Whether a sync has reached the chain's newest block since the wallet was
   * made, restored or last rescanned; until then Home says it is not synced
   * yet. Absent on wallets from before it was kept, which had synced.
   */
  synced?: boolean;
  /** When an export file was last saved, or the file's date for an imported account. Absent: never. */
  lastBackupAt?: number;
  /** When the Home backup reminder was last dismissed; it returns after a week. */
  backupNudgeDismissedAt?: number;
  /**
   * This is the decoy of the wallet with this id: a small wallet of its own
   * that opens in its place with another password, for whoever is made to
   * open the app. Anyone who reads the database sees this.
   */
  decoyOf?: string;
  /** Passkey unlock: the content key wrapped under the passkey's PRF secret. */
  passkey?: { credentialId: string; prfSalt: string; wrappedContentKey: { iv: string; ciphertext: string } };
  /**
   * The content key wrapped under the seed phrase, so the phrase can set a
   * new password when the old one is forgotten. Made when the wallet is
   * created or restored, or at its first unlock by a version that makes it.
   */
  seedUnlock?: SeedUnlock;
  /**
   * Each send waits for the password or passkey before it goes out. On
   * unless turned off (absent: on), and turning it off takes the password
   * or passkey: see confirmsSends.
   */
  confirmSends?: boolean;
}

export interface UtxoRecord {
  /** `${accountId}:${hash}` so the store can be keyed by one string. */
  key: string;
  accountId: string;
  /**
   * The core's key for the coin: the UTXO's hash, a colon, and the coin's
   * index in the chain's list of coins. The hash alone repeats whenever one
   * amount is paid to one address twice.
   */
  hash: string;
  /** Opaque wallet-core StoredUtxo; passed back to it for scanning and spending. */
  stored: unknown;
  amountNau: string;
  amount: string;
  confirmedHeight: number;
  confirmedTimestampMs: number;
  releaseDateMs: number | null;
  spentHeight: number | null;
  spentTxid: string | null;
  /** Reserved by a pending outgoing transaction. */
  pendingTxid: string | null;
}

export interface BlockRecord {
  key: string;
  accountId: string;
  height: number;
  hash: string;
  prevHash: string;
  timestampMs: number;
}

export type HistoryKind = 'received' | 'sent';
export type HistoryStatus = 'pending' | 'confirmed' | 'failed';

export interface HistoryRecord {
  key: string;
  accountId: string;
  kind: HistoryKind;
  status: HistoryStatus;
  txid: string;
  amountNau: string;
  feeNau: string | null;
  timestampMs: number;
  height: number | null;
  /** For sends: the UTXO hashes reserved until confirmation. */
  inputHashes: string[];
  /** For sends built here: who was paid (the first, when there were several). Null for sends found on the chain. */
  recipient: string | null;
  /** For sends built here: every payment, in output order; `amountNau` is their total. Absent on rows from before a send could pay several. */
  payments?: HistoryPayment[];
  error: string | null;
  /** For sends: the change that comes back, so history can fold it in. Absent on rows from before it was kept. */
  changeNau?: string | null;
  /** For sends: the outputs' canonical commitments, the explorer's keys. Absent on rows from before it was kept. */
  outputs?: HistoryOutput[];
  /** For sends: the person's note to self (a payment request's message fills it in), kept on this device; never sent anywhere. */
  note?: string | null;
  /** For receipts: the coin's time lock, if any. A locked payment is real but cannot be spent before this date. */
  releaseDateMs?: number | null;
  /** For pending sends: when the node's mempool was last seen holding it, and when that was last checked. */
  mempoolSeenAt?: number | null;
  mempoolCheckedAt?: number | null;
  /** For sends built here: the transaction's own timestamp. Absent on rows from before it was kept. */
  stampMs?: number;
  /** For a send given up on, or one that expired (no block took it in time): the engine's marks. Either may still go through until one of its coins is spent. */
  givenUp?: boolean;
  expired?: boolean;
  /** For a pending send: a block had confirmed it, and that block was rolled back. It is never expired by time. */
  rolledBack?: boolean;
  /** For a payment on its way in: which of this wallet's addresses it is paid to. */
  keyKind?: CoinKeyKind;
  keyIndex?: number;
  /** For sends built here: the key the change goes to, as kind:index. Absent when it goes to the main address. */
  changeKey?: string;
}

export interface HistoryPayment {
  recipient: string;
  amountNau: string;
}

export interface HistoryOutput {
  commitment: string;
  role: 'recipient' | 'change';
}

/**
 * What a send built on this device knew that the chain does not show, kept
 * by the coins it spent: their keys, under which a restore finds them again
 * (app/sendDetails.ts).
 */
export interface SendDetails {
  inputs: string[];
  txid: string;
  payments: HistoryPayment[];
  feeNau: string | null;
  outputs?: HistoryOutput[];
  note?: string;
}

export interface SyncStateRecord {
  accountId: string;
  /** Last height fully scanned, or birthday minus one. */
  syncedHeight: number;
  syncedHash: string | null;
  updatedAt: number;
}

export interface SettingsRecord {
  id: 'settings';
  /** On Android: look for payments while the app is closed, and say so (app/watch.ts). Off unless turned on. */
  notifyPayments?: boolean;
  network: Network;
  nodeUrls: Record<Network, string>;
  currentAccountId: string | null;
  lockTimeoutMs: number;
  /** Last fee preset chosen on Send, and the custom value if any. */
  feePreset?: string;
  feeCustom?: string;
  /** Balance and amounts masked on Home (an eye toggle). */
  hideBalance?: boolean;
  /** Vaults and names on the main network, asked for in Settings with what may go wrong. Absent: off. */
  realTrials?: boolean;
  /** The currency the balance is also shown in, fetched from a price site; absent: off, the default. */
  fiatCurrency?: FiatCurrency;
  /** When the Home install notice was last dismissed; it returns after two weeks. Per device, not per wallet. */
  installNudgeDismissedAt?: number;
  /** When the Home warning that the browser may delete the wallet was dismissed; it does not come back. */
  storageNoticeDismissedAt?: number;
  /**
   * Where older versions kept the note about a failed send, in the clear. It
   * now lives in the wallet's sealed log (`SendFailure`); one found here
   * moves there at that wallet's next unlock and is then removed.
   */
  lastSendFailure?: SendFailure;
  /** Last connection test per network, kept so Settings shows it on return. */
  nodeProbe?: Partial<Record<Network, { ok: boolean; text: string; at: number }>>;
  /** How the last proof on this device went, for Diagnostics and bug reports. */
  lastProving?: LastProving;
  /**
   * Testnet and Regtest are offered in the menus: for developers and
   * testers. Off by default; a device that already has a wallet on one of
   * them shows them anyway (see showsTestNetworks).
   */
  developerNetworks?: boolean;
  /** Wallets whose passkey the device did not offer: the lock screen no longer opens the passkey sheet by itself for them. */
  passkeyQuiet?: string[];
  /** How long after going to the background the wallet locks: 0 (at once, the default), 30 s or 2 min. */
  backgroundLockMs?: number;
}

/**
 * The last send of a wallet that failed, shown on Home until dismissed: a
 * toast is missed, a notice is not. Kept in the wallet's sealed log, as its
 * private note `lastSendFailure`. `recipient` is the first recipient;
 * `others` counts the rest of a send to several (absent on older notes).
 */
export interface SendFailure {
  at: number;
  accountId: string;
  amount: string;
  recipient: string;
  others?: number;
  message: string;
  /** What the form held, for filling it in again after a reload. Absent on notes from before it was kept. */
  again?: SendAgain;
  /** Seen on Send as it happened: Home does not raise it again. */
  seen?: boolean;
}

/** A send's form as it was sent: its payments, fee and note to self. */
/** Small coins to join into one: which, and what they hold together. */
export interface JoinCoins {
  coins: string[];
  sumNau: bigint;
}

export interface SendAgain {
  join?: JoinCoins;
  payments: { recipient: string; amount: string }[];
  fee: string;
  note: string | null;
}

export interface LastProving {
  at: number;
  claimVersion: number;
  threads: number;
  peakMb: number;
  seconds: number;
  error: string | null;
  /** How many coins that send spent: the time of the next proof is scaled by it. Absent on older notes. */
  inputs?: number;
}

/** A saved recipient (contact), per account. */
export interface ContactRecord {
  /** `${accountId}:${id}`. */
  key: string;
  id: string;
  accountId: string;
  name: string;
  /** Full bech32m address, lower case. */
  address: string;
  /** Human label of the address kind, from its prefix. */
  kind: string;
  createdAt: number;
  updatedAt: number;
}

interface VaultSchema extends DBSchema {
  accounts: { key: string; value: AccountRecord; indexes: { byNetwork: Network } };
  contacts: { key: string; value: ContactRecord; indexes: { byAccount: string } };
  utxos: { key: string; value: UtxoRecord; indexes: { byAccount: string } };
  blocks: { key: string; value: BlockRecord; indexes: { byAccountHeight: [string, number] } };
  history: { key: string; value: HistoryRecord; indexes: { byAccount: string } };
  syncState: { key: string; value: SyncStateRecord };
  settings: { key: string; value: SettingsRecord };
}

export type VaultDb = IDBPDatabase<VaultSchema>;

export const DB_NAME = 'neptune-vault';
// Version history: 1 initial; 2 adds the contacts store; 3 re-keys coins
// so that equal payments to one address no longer share a key.
export const DB_VERSION = 3;

export const DEFAULT_NODE_URLS: Record<Network, string> = {
  main: 'https://wallet.neptunefundamentals.org',
  testnet: '',
  // The dev server proxies /regtest-node to a local regtest node (vite.config.ts).
  regtest: '/regtest-node',
};

export const DEFAULT_SETTINGS: SettingsRecord = {
  id: 'settings',
  network: 'main',
  nodeUrls: DEFAULT_NODE_URLS,
  currentAccountId: null,
  lockTimeoutMs: 5 * 60 * 1000,
};

export async function openVaultDb(): Promise<VaultDb> {
  try {
    return await openVaultDbAt(DB_VERSION);
  } catch (e) {
    // The browser refuses to open a database at a version below the one on
    // disk: a newer app wrote it. Say so rather than touch it.
    if ((e as { name?: string }).name === 'VersionError') {
      throw new Error('This wallet\x27s data was written by a newer version of Abyss. Update the app.');
    }
    throw e;
  }
}

function openVaultDbAt(version: number): Promise<VaultDb> {
  return openDB<VaultSchema>(DB_NAME, version, {
    // Each step runs once, in order, inside the upgrade transaction; a
    // store that exists is never recreated, so data is kept.
    async upgrade(db, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        const accounts = db.createObjectStore('accounts', { keyPath: 'id' });
        accounts.createIndex('byNetwork', 'network');
        const utxos = db.createObjectStore('utxos', { keyPath: 'key' });
        utxos.createIndex('byAccount', 'accountId');
        const blocks = db.createObjectStore('blocks', { keyPath: 'key' });
        blocks.createIndex('byAccountHeight', ['accountId', 'height']);
        const history = db.createObjectStore('history', { keyPath: 'key' });
        history.createIndex('byAccount', 'accountId');
        db.createObjectStore('syncState', { keyPath: 'accountId' });
        db.createObjectStore('settings', { keyPath: 'id' });
      }
      if (oldVersion < 2) {
        const contacts = db.createObjectStore('contacts', { keyPath: 'key' });
        contacts.createIndex('byAccount', 'accountId');
      }
      if (oldVersion < 3) await rekeyCoins(transaction);
    },
    blocked() {
      // Another tab or the installed app still holds the old version open.
      alert('Abyss is open in another tab or window. Close it and reload this one.');
    },
  });
}

/**
 * Version 3: a coin used to be keyed by its UTXO hash alone, which two
 * payments of one amount to one address share, so the second replaced the
 * first. The key gains the coin's index in the chain's list of coins, and
 * every reference to the old key follows: the history rows of receipts,
 * and the inputs pending sends hold. A coin already replaced under the old
 * key is not in the database to re-key; a rescan finds it again.
 * Only database requests are awaited, so the upgrade transaction stays open.
 */
export async function rekeyCoins(tx: IDBPTransaction<VaultSchema, ArrayLike<StoreNames<VaultSchema>>, 'versionchange'>): Promise<void> {
  const utxos = tx.objectStore('utxos');
  const history = tx.objectStore('history');
  // Old key to new key, per account.
  const renamed = new Map<string, string>();
  for (const u of await utxos.getAll()) {
    if (u.hash.includes(':')) continue;
    const stored = u.stored as { hash?: string; recovery?: { aocl_index?: number | string } };
    const index = stored.recovery?.aocl_index;
    if (index === undefined || index === null) continue;
    const hash = `${u.hash}:${index}`;
    renamed.set(`${u.accountId}:${u.hash}`, hash);
    await utxos.delete(u.key);
    await utxos.put({ ...u, key: `${u.accountId}:${hash}`, hash, stored: { ...stored, hash } });
  }
  if (renamed.size === 0) return;
  for (const h of await history.getAll()) {
    const inputHashes = h.inputHashes.map((old) => renamed.get(`${h.accountId}:${old}`) ?? old);
    const receipt = h.key.startsWith(`${h.accountId}:recv:`) ? renamed.get(`${h.accountId}:${h.key.slice(h.accountId.length + 6)}`) : undefined;
    const changed = inputHashes.some((x, i) => x !== h.inputHashes[i]);
    if (!receipt && !changed) continue;
    if (receipt) await history.delete(h.key);
    await history.put({ ...h, key: receipt ? `${h.accountId}:recv:${receipt}` : h.key, inputHashes });
  }
}

export async function loadSettings(db: VaultDb): Promise<SettingsRecord> {
  return (await db.get('settings', 'settings')) ?? DEFAULT_SETTINGS;
}

export async function saveSettings(db: VaultDb, settings: SettingsRecord): Promise<void> {
  await db.put('settings', settings);
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    // Not available in this context; nothing to do.
  }
  return false;
}

/** Indices for a brand-new account: key 0 of each kind is shown first. */
export const FRESH_KEY_INDICES: NextKeyIndices = { generation: 1, ec_hybrid: 0, viewing: 0 };

/**
 * Accounts stored before address kinds existed carry a single
 * `nextKeyIndex`; read them as generation-only.
 */
/**
 * Wallets in the order they were made, oldest first: the order the menu
 * shows and the one the app picks from. Ids are random, so the database's
 * own order would shuffle the list between one look and the next; a name
 * order would move a wallet when it is renamed.
 */
export function byCreation<T extends Pick<AccountRecord, 'createdAt'>>(accounts: T[]): T[] {
  return [...accounts].sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * The wallets the screens may show. A decoy shows no other wallet, and
 * outside of one it is not shown at all.
 */
export function shownWallets<T extends Pick<AccountRecord, 'id' | 'decoyOf'>>(all: T[], current: Pick<AccountRecord, 'id' | 'decoyOf'> | null | undefined): T[] {
  return current?.decoyOf ? all.filter((a) => a.id === current.id) : all.filter((a) => !a.decoyOf);
}

/** The name a wallet is shown under; the first wallets ever made have none. */
export function walletName(account: Pick<AccountRecord, 'name'>): string {
  return account.name?.trim() || 'Wallet 1';
}

/** Every network, in the order the app lists them. */
export const NETWORKS: Network[] = ['main', 'testnet', 'regtest'];

/**
 * The networks the wallet menu offers. All three with Developer networks
 * on. Without it, new wallets go on Mainnet only, so a test network is
 * offered only while a wallet of this device is on it (it must stay
 * reachable) or the app is.
 */
export function offeredNetworks(settings: Pick<SettingsRecord, 'developerNetworks' | 'network'>, accounts: Pick<AccountRecord, 'network'>[]): Network[] {
  if (settings.developerNetworks === true) return NETWORKS;
  return NETWORKS.filter((n) => n === 'main' || n === settings.network || accounts.some((a) => a.network === n));
}

/** Whether a network other than Mainnet is offered (offeredNetworks); Mainnet alone needs no choosing. */
export function showsTestNetworks(settings: Pick<SettingsRecord, 'developerNetworks' | 'network'>, accounts: Pick<AccountRecord, 'network'>[]): boolean {
  return offeredNetworks(settings, accounts).length > 1;
}

/** Whether a wallet's sends wait for the password or passkey: yes unless it was turned off. */
export function confirmsSends(account: Pick<AccountRecord, 'confirmSends'> | null | undefined): boolean {
  return account?.confirmSends !== false;
}

export function nextKeyIndicesOf(account: AccountRecord): NextKeyIndices {
  const legacy = (account as unknown as { nextKeyIndex?: number }).nextKeyIndex;
  return account.nextKeyIndices ?? { generation: legacy ?? 1, ec_hybrid: 0, viewing: 0 };
}
