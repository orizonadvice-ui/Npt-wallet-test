import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { confirmsSends, openVaultDb, shownWallets, type VaultDb } from '../storage/db';
import type { HistoryRecord, SeedEnvelope } from '../storage/db';
import { openSeed, openSeedKeepingKey, openSeedWithSecretKeepingKey, sealSeedUnlock, seedUnlockMatches, WrongPasswordError, WrongPhraseError } from '../storage/envelope';
import type { ScanSettings, TwinCandidate, WalletCore } from '../backend/types';
import { CHAIN_PARTS, DEEP_SCAN_LOOKAHEAD } from '../backend/types';
import { chainView, testEngine } from '../backend/engineForTests';
import { AccountService, AlreadyHereError, clashingName, DEFAULT_LOCK_MS, lockTimeoutOf, nextWalletName, NoSeedUnlockError, UnlockCancelledError, WalletNameTakenError } from './accounts';
import type { PasskeyProvider } from './passkey';
import { readSendDetails } from './sendDetails';
import { readReceivedNotes, writeReceivedNote } from './receivedNotes';
import { changeCheques, readCheques } from './cheques';
import { changePlan, readPlan } from './moneyPlan';
import { readSentNotes, writeSentNote } from './sentNotes';

class FakePasskeys implements PasskeyProvider {
  secretBytes = new Uint8Array(32).fill(42);
  async supported() { return true; }
  async enrol() { return { credentialId: 'cred', prfSalt: 'salt', secret: new Uint8Array(this.secretBytes) }; }
  async secret(credentialId: string) { if (credentialId !== 'cred') throw new Error('unknown credential'); return new Uint8Array(this.secretBytes); }
}

/** Enough of the wallet core for the account flows. */
class FakeCore implements Partial<WalletCore> {
  unlocked: string[] | null = null;
  /** Set to make the next address derivation fail, as a full disk or a broken worker would. */
  /** Resolved by a test to let a slow password hash finish. */
  gate: Promise<void> | null = null;
  async isValidAddress(address: string) {
    return address.startsWith('nolgar1');
  }
  async generatePhrase() {
    return Array.from({ length: 18 }, (_, i) => `w${i}`);
  }
  async deriveKey(password: Uint8Array, salt: Uint8Array) {
    if (this.gate) await this.gate;
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = (password[i % password.length] ?? 0) ^ salt[i % salt.length] ^ i;
    return out;
  }
  async unlock(phrase: string[]) {
    this.unlocked = phrase;
  }
  async lock() {
    this.unlocked = null;
  }
  async address(_kind: string, index: number) {
    return `nolgar1-${this.unlocked?.[0]}-${index}`;
  }
}

/** A core that lives in a worker, as the real one does: it opens envelopes itself and can be ended. */
class FakeWorkerCore extends FakeCore {
  terminated = 0;
  /** Phrases handed over by the page, which an unlock must never do. */
  phrasesFromThePage = 0;
  /** Rejects of calls in flight, so ending the worker can fail them. */
  private inFlight: ((e: Error) => void)[] = [];
  async unlock(phrase: string[]) {
    this.phrasesFromThePage += 1;
    this.unlocked = phrase;
  }
  async unlockEnvelope(envelope: SeedEnvelope, password: string, _network?: string, seedUnlock?: boolean) {
    const opened = await new Promise<{ phrase: string[]; contentKey: Uint8Array }>((resolve, reject) => {
      this.inFlight.push(reject);
      openSeedKeepingKey(envelope, password, (pw, salt) => this.deriveKey(pw, salt)).then(resolve, reject);
    });
    this.unlocked = opened.phrase;
    return seedUnlock ? sealSeedUnlock(opened.phrase, opened.contentKey) : null;
  }
  async unlockEnvelopeWithSecret(envelope: SeedEnvelope, wrapped: { iv: string; ciphertext: string }, secret: Uint8Array, _network?: string, seedUnlock?: boolean) {
    try {
      const opened = await openSeedWithSecretKeepingKey(envelope, wrapped, secret);
      this.unlocked = opened.phrase;
      return seedUnlock ? sealSeedUnlock(opened.phrase, opened.contentKey) : null;
    } finally {
      secret.fill(0);
    }
  }
  async openEnvelope(envelope: SeedEnvelope, password: string, wantPhrase: boolean) {
    const phrase = await openSeed(envelope, password, (pw, salt) => this.deriveKey(pw, salt));
    return wantPhrase ? phrase : null;
  }
  /** Stands in for the keys: says which phrase, network and address it was asked about. */
  async watchAccess(envelope: SeedEnvelope, password: string, network: string, kind: string, index: number) {
    const phrase = await openSeed(envelope, password, (pw, salt) => this.deriveKey(pw, salt));
    return { viewingKey: `key:${phrase[0]}:${network}:${kind}:${index}`, receiverPreimage: `preimage:${kind}:${index}` };
  }
  terminate() {
    this.terminated += 1;
    this.unlocked = null;
    for (const reject of this.inFlight.splice(0)) reject(new Error('wallet is locked'));
  }
  async lock(): Promise<void> {
    throw new Error('a worker core is ended, never asked to forget');
  }
}

/** A worker core that also tells which wallet a backup file's phrase already belongs to, as both real cores do. */
class FakeTwinCore extends FakeWorkerCore {
  async envelopeTwin(envelope: SeedEnvelope, password: string, candidates: TwinCandidate[]) {
    const phrase = await openSeed(envelope, password, (pw, salt) => this.deriveKey(pw, salt));
    for (const candidate of candidates) if (await seedUnlockMatches(candidate.seedUnlock, phrase)) return candidate.id;
    return null;
  }
}

/** A core with the engine's store, as far as the account service can tell: it records what it is asked. */
class FakeStoreCore extends FakeCore {
  moved: string[] = [];
  contentKeys = 0;
  migrations: { accountId: string; parts: string[]; dump: { accounts: unknown[]; contacts: unknown[] } }[] = [];
  commits: unknown[][] = [];
  removed: string[] = [];
  failOpen: string | null = null;
  failMigrate: string | null = null;
  /** Refuse only the migration of a group that includes this part. */
  failMigrateOf: string | null = null;
  rebuilt: string[] = [];
  async unlock(phrase: string[], _network?: string, contentKey?: Uint8Array) {
    if (contentKey) this.contentKeys += 1;
    this.unlocked = phrase;
  }
  async unlockEnvelope(envelope: SeedEnvelope, password: string) {
    this.unlocked = await openSeed(envelope, password, (pw, salt) => this.deriveKey(pw, salt));
  }
  async storeOpen() {
    if (this.failOpen) throw new Error(this.failOpen);
    return [...this.moved];
  }
  async storeMigrate(accountId: string, parts: string[], dump: { accounts: unknown[]; contacts: unknown[] }) {
    if (this.failMigrate) throw new Error(this.failMigrate);
    if (this.failMigrateOf && parts.includes(this.failMigrateOf)) throw new Error(`migrate: ${this.failMigrateOf} did not come through unchanged`);
    this.migrations.push({ accountId, parts, dump });
    this.moved.push(...parts);
  }
  async storeRead() {
    return [];
  }
  async storeCommit(_accountId: string, changes: unknown[]) {
    this.commits.push(changes);
  }
  async storeRemove(accountId: string) {
    this.removed.push(accountId);
  }
  async storeRebuild(accountId: string) {
    this.rebuilt.push(accountId);
    this.moved.push(...CHAIN_PARTS);
  }
}

let db: VaultDb;
afterEach(() => {
  db?.close();
  indexedDB.deleteDatabase('neptune-vault');
});

async function setup(lockTimeoutMs = 5 * 60 * 1000) {
  db = await openVaultDb();
  const core = new FakeCore();
  const service = new AccountService(db, core as unknown as WalletCore, lockTimeoutMs);
  return { core, service };
}

describe('the engine store, as the account service drives it', () => {
  async function withStore() {
    db = await openVaultDb();
    const core = new FakeStoreCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    return { core, service };
  }

  it('hands a new wallet its content key, opens its log, and moves its contacts over', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(core.contentKeys).toBe(1);
    // Contacts and the private notes on their own, and the chain as one batch: the parts the sync writes together.
    expect(core.migrations.map((m) => m.parts)).toEqual([['contacts'], ['private'], CHAIN_PARTS]);
    expect(service.engine.where(record.id, 'contacts')).toBe('engine');
  });

  it('moves what the database holds when an existing wallet is unlocked, once', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.lock();
    core.moved = [];
    core.migrations = [];
    await db.put('contacts', { key: `${record.id}:1`, id: '1', accountId: record.id, name: 'Al', address: 'nolgar1al', kind: 'k', createdAt: 1, updatedAt: 1 });
    await db.put('contacts', { key: 'someone-else:1', id: '1', accountId: 'someone-else', name: 'Not mine', address: 'nolgar1x', kind: 'k', createdAt: 1, updatedAt: 1 });

    await service.unlock(record.id, 'pw');
    expect(core.migrations).toHaveLength(3);
    const contacts = core.migrations.find((m) => m.parts.includes('contacts'))!;
    expect(contacts.dump.contacts).toHaveLength(1);
    expect(contacts.dump.accounts).toHaveLength(1);

    await service.lock();
    expect(() => service.engine.where(record.id, 'contacts')).toThrow('wallet is locked');
    await service.unlock(record.id, 'pw');
    expect(core.migrations).toHaveLength(3);
  });

  it('notes in the sealed log when the password changed, so Backup can say an older file opens with the old one', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'old-password', 'regtest', 1);
    const before = Date.now();
    await service.changePassword(record.id, 'old-password', 'new-password');
    const [note] = core.commits.at(-1) as { op: string; key: string; value: number }[];
    expect(note.op).toBe('putPrivate');
    expect(note.key).toBe('passwordChangedAt');
    expect(note.value).toBeGreaterThanOrEqual(before);
  });

  it('keeps the note about a failed send in the sealed log, and hands an older one from the settings to the move', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const failure = { at: 1, accountId: record.id, amount: '2', recipient: 'nolgar1x', message: 'no route' };
    await service.setLastSendFailure(record.id, failure);
    expect(core.commits.at(-1)).toEqual([{ op: 'putPrivate', key: 'lastSendFailure', value: failure }]);
    await service.setLastSendFailure(record.id, null);
    expect(core.commits.at(-1)).toEqual([{ op: 'deletePrivate', key: 'lastSendFailure' }]);

    // An older version kept it in the clear in the settings: the next unlock
    // gives the settings to the move of the private notes.
    await service.lock();
    core.moved = [];
    core.migrations = [];
    await db.put('settings', { id: 'settings', network: 'regtest', nodeUrls: { main: '', testnet: '', regtest: '' }, currentAccountId: record.id, lockTimeoutMs: 300000, lastSendFailure: failure });
    await service.unlock(record.id, 'pw');
    const notes = core.migrations.find((m) => m.parts.includes('private'))!;
    expect((notes.dump as { settings?: { lastSendFailure?: unknown } }).settings?.lastSendFailure).toEqual(failure);
    expect(service.engine.where(record.id, 'private')).toBe('engine');
  });

  it('a chain that will not move is rebuilt from the chain, and says so', async () => {
    const { core, service } = await withStore();
    core.failMigrateOf = 'utxos';
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(core.rebuilt).toEqual([record.id]);
    expect(service.engine.where(record.id, 'utxos')).toBe('engine');
    expect(service.engine.where(record.id, 'contacts'), 'contacts moved on their own').toBe('engine');
    expect(service.engine.problems(record.id)[0]).toMatch(/rebuilt from the chain.*utxos did not come through/);
  });

  it('a part that will not move stays in the database, and the wallet opens all the same', async () => {
    const { core, service } = await withStore();
    core.failMigrate = 'migrate: contact x:9 is not in a shape this build knows';
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(service.currentAccountId).toBe(record.id);
    expect(service.engine.where(record.id, 'contacts')).toBe('database');
    expect(service.engine.problems(record.id)[0]).toContain('x:9');
  });

  it('a log that will not open does not lock anyone out of their wallet', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.lock();
    core.failOpen = 'the disk is full';
    await service.unlock(record.id, 'pw');
    expect(service.currentAccountId).toBe(record.id);
    // But its contacts are not guessed at from the rows left behind.
    expect(() => service.engine.where(record.id, 'contacts')).toThrow('the disk is full');
    // And Diagnostics says why.
    expect(service.engine.problems(record.id)).toEqual(['the sealed log did not open: the disk is full']);
  });

  /** A wallet from before the sealed log: its rows in the database, its log empty. */
  async function oldWallet(core: FakeStoreCore, service: AccountService) {
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.lock();
    core.moved = [];
    core.migrations = [];
    await db.put('accounts', { ...(await db.get('accounts', record.id))!, address0: 'nolgar1-main' });
    for (const id of [record.id, 'someone-else']) {
      await db.put('contacts', { key: `${id}:1`, id: '1', accountId: id, name: 'Al', address: 'nolgar1al', kind: 'k', createdAt: 1, updatedAt: 1 });
      await db.put('utxos', { key: `${id}:u`, accountId: id, hash: 'u:0', stored: {}, amountNau: '1', amount: '1', confirmedHeight: 2, confirmedTimestampMs: 1, releaseDateMs: null, spentHeight: null, spentTxid: null, pendingTxid: null });
      await db.put('history', { key: `${id}:sent:t`, accountId: id, kind: 'sent', status: 'confirmed', txid: 't', amountNau: '1', feeNau: '0', timestampMs: 1, height: 2, inputHashes: [], recipient: 'nolgar1bob', error: null, note: 'rent' });
      await db.put('blocks', { key: `${id}:2`, accountId: id, height: 2, hash: 'b', prevHash: 'a', timestampMs: 1 });
      await db.put('syncState', { accountId: id, syncedHeight: 2, syncedHash: 'b', updatedAt: 1 });
    }
    return record;
  }
  const rowsOf = async (accountId: string) => ({
    contacts: (await db.getAllFromIndex('contacts', 'byAccount', accountId)).length,
    utxos: (await db.getAllFromIndex('utxos', 'byAccount', accountId)).length,
    history: (await db.getAllFromIndex('history', 'byAccount', accountId)).length,
    blocks: (await db.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound([accountId, 0], [accountId, Number.MAX_SAFE_INTEGER]))).length,
    syncState: (await db.get('syncState', accountId)) ? 1 : 0,
  });
  const none = { contacts: 0, utxos: 0, history: 0, blocks: 0, syncState: 0 };
  const all = { contacts: 1, utxos: 1, history: 1, blocks: 1, syncState: 1 };

  it("deletes the database's copy of what the log now holds, and only this wallet's", async () => {
    const { core, service } = await withStore();
    const record = await oldWallet(core, service);
    await service.unlock(record.id, 'pw');
    // The move took what the database held, before it went.
    expect(core.migrations.find((m) => m.parts.includes('contacts'))!.dump.contacts).toHaveLength(1);
    expect(await rowsOf(record.id)).toEqual(none);
    expect(await rowsOf('someone-else')).toEqual(all);
    const kept = (await db.get('accounts', record.id))!;
    expect('address0' in kept).toBe(false);
    expect(kept.envelope).toBeDefined();
  });

  it('keeps the rows of a part that stays in the database, the live copy', async () => {
    const { core, service } = await withStore();
    const record = await oldWallet(core, service);
    core.failMigrateOf = 'contacts';
    await service.unlock(record.id, 'pw');
    expect(service.engine.where(record.id, 'contacts')).toBe('database');
    expect(await rowsOf(record.id)).toEqual({ ...none, contacts: 1 });
  });

  it('deletes the rows of a chain rebuilt from the chain too', async () => {
    const { core, service } = await withStore();
    const record = await oldWallet(core, service);
    core.failMigrateOf = 'utxos';
    await service.unlock(record.id, 'pw');
    expect(core.rebuilt).toEqual([record.id]);
    expect(await rowsOf(record.id)).toEqual(none);
  });

  it('deleting a wallet drops its log, locked or not', async () => {
    const { core, service } = await withStore();
    const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.lock();
    await service.deleteAccount(record.id);
    expect(core.removed).toEqual([record.id]);
  });
});

describe('account service', () => {
  it('names wallets in order per network, renames, and removes one without touching another', async () => {
    const { service } = await setup();
    const first = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const second = await service.createAccount(['x0', ...Array.from({ length: 17 }, (_, i) => 'x' + (i + 1))], 'pw2', 'regtest', 1);
    const elsewhere = await service.createAccount(await service.generatePhrase(), 'pw', 'testnet', 1);
    expect(first.name).toBe('Wallet 1');
    expect(second.name).toBe('Wallet 2');
    expect(elsewhere.name).toBe('Wallet 1');

    await service.rename(second.id, '  Savings  ');
    expect((await db.get('accounts', second.id))?.name).toBe('Savings');
    await expect(service.rename(second.id, '   ')).rejects.toThrow(/name/);

    for (const id of [first.id, second.id]) {
      await db.put('utxos', { key: id + ':u', accountId: id, hash: 'u', stored: {}, amountNau: '1', amount: '1', confirmedHeight: 1, confirmedTimestampMs: 0, releaseDateMs: null, spentHeight: null, spentTxid: null, pendingTxid: null });
      await db.put('history', { key: id + ':h', accountId: id, kind: 'received', status: 'confirmed', txid: '', amountNau: '1', feeNau: null, timestampMs: 0, height: 1, inputHashes: [], recipient: null, error: null, changeNau: null });
      await db.put('blocks', { key: id + ':1', accountId: id, height: 1, hash: 'b', prevHash: 'a', timestampMs: 0 });
      await db.put('contacts', { key: id + ':c', id: 'c', accountId: id, name: 'Al', address: 'nolgar1x', kind: 'Standard', createdAt: 0, updatedAt: 0 });
      await db.put('syncState', { accountId: id, syncedHeight: 1, syncedHash: 'b', updatedAt: 0 });
    }

    await service.verifyPassword(second.id, 'pw2');
    await expect(service.verifyPassword(second.id, 'pw')).rejects.toBeInstanceOf(WrongPasswordError);

    // The second wallet is the one in memory; removing it locks.
    expect(service.currentAccountId).toBe(elsewhere.id);
    await service.unlock(second.id, 'pw2');
    await service.deleteAccount(second.id);
    expect(service.currentAccountId).toBeNull();
    expect(await db.get('accounts', second.id)).toBeUndefined();
    expect(await db.get('syncState', second.id)).toBeUndefined();
    expect(await db.getAllFromIndex('utxos', 'byAccount', second.id)).toEqual([]);
    expect(await db.getAllFromIndex('history', 'byAccount', second.id)).toEqual([]);
    expect(await db.getAllFromIndex('contacts', 'byAccount', second.id)).toEqual([]);
    expect(await db.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound([second.id, 0], [second.id, Number.MAX_SAFE_INTEGER]))).toEqual([]);
    // The first wallet keeps everything.
    expect((await db.getAllFromIndex('utxos', 'byAccount', first.id)).length).toBe(1);
    expect((await db.getAllFromIndex('contacts', 'byAccount', first.id)).length).toBe(1);
    expect(await db.get('syncState', first.id)).toBeDefined();
    // The next wallet on that network is named after the ones left.
    const third = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(third.name).toBe('Wallet 2');
  });

  it('an unlock overtaken by a lock loads nothing: picking another wallet mid-unlock cannot open it', async () => {
    const { core, service } = await setup();
    const a = await service.createAccount(await service.generatePhrase(), 'pw-a', 'regtest', 1);
    await service.lock();
    const states: boolean[] = [];
    service.onLockChange((locked) => states.push(locked));

    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    const unlocking = service.unlock(a.id, 'pw-a');
    // The person picks another wallet while the password is being hashed.
    await service.lock();
    open();
    await expect(unlocking).rejects.toBeInstanceOf(UnlockCancelledError);
    expect(core.unlocked).toBeNull();
    expect(service.currentAccountId).toBeNull();
    expect(states).not.toContain(false);
  });

  it('an unlock that finishes while the page is hidden locks at once', async () => {
    const { core, service } = await setup();
    const a = await service.createAccount(await service.generatePhrase(), 'pw-a', 'regtest', 1);
    await service.lock();
    const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} } as unknown as Document;
    service.installVisibilityLock(doc);
    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    const unlocking = service.unlock(a.id, 'pw-a');
    (doc as { visibilityState: string }).visibilityState = 'hidden';
    open();
    await expect(unlocking).rejects.toBeInstanceOf(UnlockCancelledError);
    expect(core.unlocked).toBeNull();
  });

  it('a create that fails half way leaves no keys loaded, and a malformed backup file leaves no wallet', async () => {
    const { core, service } = await setup();
    // A failure after the keys are loaded: opening the wallet's store, the
    // step both a create and an import take once the keys are in the core.
    const steps = service as unknown as { openStore: (id: string) => Promise<void> };
    const openStore = steps.openStore.bind(service);
    const failOpening = (fail: boolean) => {
      steps.openStore = fail ? async () => Promise.reject(new Error('worker failed')) : openStore;
    };
    failOpening(true);
    await expect(service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1)).rejects.toThrow(/worker failed/);
    expect(core.unlocked).toBeNull();
    failOpening(false);

    const made = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const file = await service.exportFile(made.id, 'pw');
    await service.lock();
    const before = (await db.getAll('accounts')).length;

    // Contacts that are not contacts are skipped; the rest of the file is used.
    // An older-format file, where contacts sit in clear and anything may be in them.
    const legacy = { format: file.format, version: 2, network: file.network, birthdayHeight: file.birthdayHeight, exportedAt: file.exportedAt, envelope: (await db.get('accounts', made.id))!.envelope };
    const odd = { ...legacy, contacts: [{ name: 1, address: 1 }, null, { name: 'Al', address: 'nolgar1good' }, { name: 'Bo', address: 'elsewhere1' }] } as never;
    const imported = await service.importFile(odd, 'pw');
    expect((await db.getAllFromIndex('contacts', 'byAccount', imported.id)).map((c) => c.name)).toEqual(['Al']);
    await service.lock();

    // A network the app does not know is refused before anything is touched.
    await expect(service.importFile({ ...file, network: 'moon' } as never, 'pw')).rejects.toThrow(/network/);
    // A failure after the keys are loaded unloads them and leaves no wallet behind.
    failOpening(true);
    await expect(service.importFile(file, 'pw')).rejects.toThrow(/worker failed/);
    expect(core.unlocked).toBeNull();
    expect((await db.getAll('accounts')).length).toBe(before + 1);
  });

  it('shows the seed phrase only to the password, unlocked or not', async () => {
    const { service } = await setup();
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'right-pw', 'regtest', 1);
    expect(service.currentAccountId).toBe(made.id);
    await expect(service.revealPhrase(made.id, 'wrong-pw')).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await service.revealPhrase(made.id, 'right-pw')).toEqual(words);
  });

  it('gives an address its viewing key only to the password, unlocked or not', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'right-pw', 'regtest', 1);
    await expect(service.watchAccess(made.id, 'wrong-pw', 'generation', 2)).rejects.toBeInstanceOf(WrongPasswordError);
    const asked = { viewingKey: `key:${words[0]}:regtest:generation:2`, receiverPreimage: 'preimage:generation:2' };
    expect(await service.watchAccess(made.id, 'right-pw', 'generation', 2)).toEqual(asked);
    await service.lock();
    expect(await service.watchAccess(made.id, 'right-pw', 'generation', 2)).toEqual(asked);
    // A core that cannot make them says so; the page never works them out itself.
    const bare = new AccountService(db, new FakeCore() as unknown as WalletCore, 5 * 60 * 1000);
    await expect(bare.watchAccess(made.id, 'right-pw', 'generation', 2)).rejects.toThrow(/not available/);
  });

  it('lock ends the worker, and an unlock opens the envelope inside it', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'pw', 'regtest', 1);
    // Creating hands the new words over once: they were on the page to be written down.
    expect(core.phrasesFromThePage).toBe(1);

    await service.lock();
    expect(core.terminated).toBe(1);
    expect(core.unlocked).toBeNull();

    await service.unlock(made.id, 'pw');
    expect(core.unlocked).toEqual(words);
    expect(core.phrasesFromThePage).toBe(1);
    await expect(service.unlock(made.id, 'nope')).rejects.toBeInstanceOf(WrongPasswordError);
    await service.verifyPassword(made.id, 'pw');
    expect(await service.revealPhrase(made.id, 'pw')).toEqual(words);
  });

  it('the seed phrase sets a new password and unlocks, and the passkey still works', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000, new FakePasskeys());
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'pw-forgotten', 'regtest', 1);
    expect(made.seedUnlock).toBeDefined();
    await service.enablePasskey(made.id, 'pw-forgotten');
    await service.lock();

    const swapped = [words[1], words[0], ...words.slice(2)];
    await expect(service.checkSeedPhrase(made.id, swapped)).rejects.toBeInstanceOf(WrongPhraseError);
    await expect(service.resetPassword(made.id, swapped, 'pw-new-one')).rejects.toBeInstanceOf(WrongPhraseError);
    expect((await db.get('accounts', made.id))?.envelope).toEqual(made.envelope);
    expect(service.currentAccountId).toBeNull();

    await service.checkSeedPhrase(made.id, words);
    const handedOver = core.phrasesFromThePage;
    await service.resetPassword(made.id, words.map((w) => w.toUpperCase()), 'pw-new-one');
    expect(service.currentAccountId).toBe(made.id);
    expect(core.unlocked).toEqual(words);
    // The worker opened the envelope with the phrase's key: the phrase was not handed over.
    expect(core.phrasesFromThePage).toBe(handedOver);

    await service.lock();
    await expect(service.unlock(made.id, 'pw-forgotten')).rejects.toBeInstanceOf(WrongPasswordError);
    await service.unlock(made.id, 'pw-new-one');
    await service.lock();
    await service.unlockWithPasskey(made.id);
    expect(service.currentAccountId).toBe(made.id);
  });

  it('a wallet without the seed phrase wrapping gets it at its next unlock, once', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'pw-one-long', 'regtest', 1);
    // As a version before the wrapping left it.
    const { seedUnlock: _none, ...older } = (await db.get('accounts', made.id))!;
    await db.put('accounts', older);
    await service.lock();
    await expect(service.checkSeedPhrase(made.id, words)).rejects.toBeInstanceOf(NoSeedUnlockError);
    await expect(service.resetPassword(made.id, words, 'pw-two-long')).rejects.toBeInstanceOf(NoSeedUnlockError);

    await service.unlock(made.id, 'pw-one-long');
    const kept = (await db.get('accounts', made.id))?.seedUnlock;
    expect(kept).toBeDefined();
    await service.lock();
    await service.unlock(made.id, 'pw-one-long');
    expect((await db.get('accounts', made.id))?.seedUnlock).toEqual(kept);
    await service.lock();
    await service.resetPassword(made.id, words, 'pw-two-long');
    expect(service.currentAccountId).toBe(made.id);

    // A wallet restored from a backup file has one from the start.
    const file = await service.exportFile(made.id, 'pw-two-long');
    await service.lock();
    const restored = await service.importFile(file, 'pw-two-long');
    expect(restored.seedUnlock).toBeDefined();
    await service.lock();
    await service.resetPassword(restored.id, words, 'pw-three-long');
    expect(service.currentAccountId).toBe(restored.id);
  });

  it('a typed seed phrase finds the wallet it already belongs to, on that network only, without unlocking it', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'pw-one-long', 'regtest', 1);
    await service.createAccount(['x0', ...Array.from({ length: 17 }, (_, i) => 'x' + (i + 1))], 'pw-two-long', 'regtest', 1);
    await service.lock();

    expect((await service.findTwin(words.map((w) => ` ${w.toUpperCase()} `), 'regtest'))?.id).toBe(made.id);
    expect(service.currentAccountId).toBeNull();
    expect(await service.findTwin(words, 'testnet')).toBeNull();
    expect(await service.findTwin([words[1], words[0], ...words.slice(2)], 'regtest')).toBeNull();

    // A wallet without the seed phrase wrapping yet cannot be told.
    const { seedUnlock: _none, ...older } = (await db.get('accounts', made.id))!;
    await db.put('accounts', older);
    expect(await service.findTwin(words, 'regtest')).toBeNull();
  });

  it('a backup file of a wallet already here makes nothing, leaves the open wallet open, and names that wallet', async () => {
    db = await openVaultDb();
    const core = new FakeTwinCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const words = await service.generatePhrase();
    const made = await service.createAccount(words, 'pw-one-long', 'regtest', 1);
    const file = await service.exportFile(made.id, 'pw-one-long');
    const other = await service.createAccount(['x0', ...Array.from({ length: 17 }, (_, i) => 'x' + (i + 1))], 'pw-two-long', 'regtest', 1);

    const refused = await service.importFile(file, 'pw-one-long').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AlreadyHereError);
    expect((refused as AlreadyHereError).account.id).toBe(made.id);
    expect(await db.count('accounts')).toBe(2);
    expect(service.currentAccountId).toBe(other.id);
    expect(core.unlocked?.[0]).toBe('x0');

    await expect(service.importFile(file, 'not-the-password')).rejects.toBeInstanceOf(WrongPasswordError);

    // Once that wallet is gone, the same file restores it.
    await service.deleteAccount(made.id);
    expect((await service.importFile(file, 'pw-one-long')).network).toBe('regtest');
  });

  it('a lock that ends the worker mid-unlock reads as cancelled, not as a failure', async () => {
    db = await openVaultDb();
    const core = new FakeWorkerCore();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
    const made = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.lock();
    let open!: () => void;
    core.gate = new Promise((r) => (open = r));
    const unlocking = service.unlock(made.id, 'pw');
    await new Promise((r) => setTimeout(r, 5));
    await service.lock();
    open();
    await expect(unlocking).rejects.toBeInstanceOf(UnlockCancelledError);
    expect(core.unlocked).toBeNull();
  });

  it('locks by the wall clock, so time that passed while the device slept counts', async () => {
    const { core, service } = await setup(60_000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const realNow = Date.now;
    try {
      // The device sleeps for ten minutes: no timer fires, the clock moves.
      Date.now = () => realNow() + 10 * 60_000;
      // It wakes, and the app comes back into view.
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(core.unlocked).toBeNull();
      expect(service.currentAccountId).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it('a long scan holds off the idle lock, and the idle time counts again once it lets go', async () => {
    const { core, service } = await setup(60_000);
    const made = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const realNow = Date.now;
    try {
      service.holdIdleLock(true);
      Date.now = () => realNow() + 10 * 60_000;
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(service.currentAccountId).toBe(made.id);
      // Let go after the scan: a full idle time from then, not a lock at once.
      service.holdIdleLock(false);
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(service.currentAccountId).toBe(made.id);
      Date.now = () => realNow() + 12 * 60_000;
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(core.unlocked).toBeNull();
      expect(service.currentAccountId).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it('each reason holds the idle lock on its own: a scan ending does not let go of a seed phrase being written down', async () => {
    const { core, service } = await setup(60_000);
    const made = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const realNow = Date.now;
    try {
      service.holdIdleLock(true, 'setup');
      service.holdIdleLock(true);
      service.holdIdleLock(false);
      Date.now = () => realNow() + 10 * 60_000;
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(service.currentAccountId).toBe(made.id);
      service.holdIdleLock(false, 'setup');
      Date.now = () => realNow() + 21 * 60_000;
      service.lockIfIdle();
      await new Promise((r) => setTimeout(r, 5));
      expect(core.unlocked).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it('a password change does not undo what the sync wrote meanwhile, and is not undone by it', async () => {
    const { core, service } = await setup();
    const made = await service.createAccount(await service.generatePhrase(), 'old-password', 'regtest', 1);
    // The sync writes key indices while the new password is being hashed.
    let open!: () => void;
    const changing = (async () => {
      core.gate = new Promise((r) => (open = r));
      return service.changePassword(made.id, 'old-password', 'new-password');
    })();
    await new Promise((r) => setTimeout(r, 5));
    await db.put('accounts', { ...(await db.get('accounts', made.id))!, nextKeyIndices: { generation: 9, ec_hybrid: 2, viewing: 1 }, birthdayHeight: 77 });
    open();
    core.gate = null;
    await changing;
    const after = (await db.get('accounts', made.id))!;
    expect(after.nextKeyIndices).toEqual({ generation: 9, ec_hybrid: 2, viewing: 1 });
    expect(after.birthdayHeight).toBe(77);
    await service.lock();
    await service.unlock(made.id, 'new-password');
    await service.lock();
    await expect(service.unlock(made.id, 'old-password')).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it('lock always reaches the core, even when nothing is marked unlocked', async () => {
    const { core, service } = await setup();
    core.unlocked = ['left', 'behind'];
    await service.lock();
    expect(core.unlocked).toBeNull();
  });

  it('creates, locks, and unlocks an account with the password', async () => {
    const { core, service } = await setup();
    const phrase = await service.generatePhrase();
    const record = await service.createAccount(phrase, 'pw', 'regtest', 12);
    expect(record.birthdayHeight).toBe(12);
    // The main address is not kept in the clear; screens derive it from the keys.
    expect(record.address0).toBeUndefined();
    expect(record.backupConfirmed).toBe(false);
    expect(service.currentAccountId).toBe(record.id);
    expect(core.unlocked).toEqual(phrase);

    await service.lock();
    expect(service.currentAccountId).toBeNull();
    expect(core.unlocked).toBeNull();

    await expect(service.unlock(record.id, 'nope')).rejects.toBeInstanceOf(WrongPasswordError);
    expect(core.unlocked).toBeNull();
    await service.unlock(record.id, 'pw');
    expect(core.unlocked).toEqual(phrase);
  });

  it('locks after the idle timeout and on backgrounding', async () => {
    // Real timers: fake ones stall fake-indexeddb, which schedules its work
    // with them.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(120);
    const locks: boolean[] = [];
    service.onLockChange((locked) => locks.push(locked));
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(locks).toEqual([false]);

    await sleep(80);
    service.touch();
    await sleep(80);
    expect(service.currentAccountId).not.toBeNull();
    await sleep(100);
    expect(service.currentAccountId).toBeNull();
    expect(locks).toEqual([false, true]);

    await service.unlock((await db.getAll('accounts'))[0].id, 'pw');
    const doc = { visibilityState: 'visible', listeners: [] as Array<() => void>, addEventListener(_: string, f: () => void) { this.listeners.push(f); }, removeEventListener() {} };
    service.installVisibilityLock(doc as unknown as Document);
    doc.visibilityState = 'hidden';
    for (const f of doc.listeners) f();
    await sleep(10);
    expect(service.currentAccountId).toBeNull();
  });

  it('takes a new idle time at once, counting from the choice', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(5 * 60 * 1000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    service.touch();
    service.setLockTimeout(120);
    await sleep(60);
    expect(service.currentAccountId).not.toBeNull();
    await sleep(160);
    expect(service.currentAccountId).toBeNull();
  });

  it('waits the grace chosen before locking in the background, and locks on a return after a longer absence', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(5 * 60 * 1000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const doc = { visibilityState: 'visible', listeners: [] as Array<() => void>, addEventListener(_: string, f: () => void) { this.listeners.push(f); }, removeEventListener() {} };
    service.installVisibilityLock(doc as unknown as Document);
    const show = (state: 'visible' | 'hidden') => {
      doc.visibilityState = state;
      for (const f of doc.listeners) f();
    };
    service.setBackgroundLock(150);
    show('hidden');
    await sleep(40);
    expect(service.currentAccountId).not.toBeNull();
    show('visible');
    await sleep(200);
    expect(service.currentAccountId).not.toBeNull();
    show('hidden');
    await sleep(220);
    expect(service.currentAccountId).toBeNull();
  });

  it('does not lock under a picker the app opened, however it hides the page', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(5 * 60 * 1000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const doc = { visibilityState: 'visible', listeners: [] as Array<() => void>, addEventListener(_: string, f: () => void) { this.listeners.push(f); }, removeEventListener() {} };
    service.installVisibilityLock(doc as unknown as Document);
    service.holdBackgroundLock();
    doc.visibilityState = 'hidden';
    for (const f of doc.listeners) f();
    await sleep(30);
    doc.visibilityState = 'visible';
    for (const f of doc.listeners) f();
    expect(service.currentAccountId).not.toBeNull();
    // The hold is for that picker only: the next time in the background locks at once.
    doc.visibilityState = 'hidden';
    for (const f of doc.listeners) f();
    await sleep(10);
    expect(service.currentAccountId).toBeNull();
  });

  it('holds the background lock only until the question the app asked is answered', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(5 * 60 * 1000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const doc = { visibilityState: 'visible', listeners: [] as Array<() => void>, addEventListener(_: string, f: () => void) { this.listeners.push(f); }, removeEventListener() {} };
    service.installVisibilityLock(doc as unknown as Document);
    const show = (state: 'visible' | 'hidden') => {
      doc.visibilityState = state;
      for (const f of doc.listeners) f();
    };
    // Android's camera question pauses the app, and its answer can reach the
    // page before the page is shown again: the hold lasts until then.
    service.holdBackgroundLock();
    show('hidden');
    service.releaseBackgroundLock();
    await sleep(30);
    show('visible');
    expect(service.currentAccountId).not.toBeNull();
    // Answered with the page in view (the camera allowed before): the hold
    // ends there, and the next time in the background locks at once.
    service.holdBackgroundLock();
    service.releaseBackgroundLock();
    show('hidden');
    await sleep(10);
    expect(service.currentAccountId).toBeNull();
  });

  it('warns before the idle lock, and activity puts the warning away', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(400);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const warnings: (number | null)[] = [];
    service.onIdleWarning((left) => warnings.push(left));
    await sleep(150);
    expect(warnings.some((w) => typeof w === 'number' && w > 0)).toBe(true);
    service.touch();
    expect(warnings.at(-1)).toBeNull();
    expect(service.currentAccountId).not.toBeNull();
  });

  it('keeps a stored idle time only when it is one of the choices', () => {
    expect(lockTimeoutOf(15 * 60 * 1000)).toBe(15 * 60 * 1000);
    expect(lockTimeoutOf(7 * 60 * 1000)).toBe(DEFAULT_LOCK_MS);
    expect(lockTimeoutOf(undefined)).toBe(DEFAULT_LOCK_MS);
  });

  it('defers the background lock while a send runs, then locks', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { service } = await setup(5 * 60 * 1000);
    await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const doc = { visibilityState: 'visible', listeners: [] as Array<() => void>, addEventListener(_: string, f: () => void) { this.listeners.push(f); }, removeEventListener() {} };
    service.installVisibilityLock(doc as unknown as Document);

    service.setLockDeferred(true);
    doc.visibilityState = 'hidden';
    for (const f of doc.listeners) f();
    await sleep(10);
    expect(service.currentAccountId).not.toBeNull();

    service.setLockDeferred(false);
    await sleep(10);
    expect(service.currentAccountId).toBeNull();
  });

  it('enables passkey unlock, unlocks with it, survives a password change, and turns off', async () => {
    db = await openVaultDb();
    const core = new FakeCore();
    const passkeys = new FakePasskeys();
    const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000, passkeys);
    const record = await service.createAccount(await service.generatePhrase(), 'pw-one', 'regtest', 1);
    await expect(service.enablePasskey(record.id, 'wrong')).rejects.toThrow(WrongPasswordError);
    await service.enablePasskey(record.id, 'pw-one');
    expect((await db.get('accounts', record.id))?.passkey?.credentialId).toBe('cred');
    await service.lock();
    await service.unlockWithPasskey(record.id);
    expect(service.currentAccountId).toBe(record.id);
    await service.changePassword(record.id, 'pw-one', 'pw-two-long');
    await service.lock();
    await service.unlockWithPasskey(record.id);
    expect(service.currentAccountId).toBe(record.id);
    await service.disablePasskey(record.id);
    expect((await db.get('accounts', record.id))?.passkey).toBeUndefined();
    await expect(service.unlockWithPasskey(record.id)).rejects.toThrow('No passkey');
  });

  it('turns send confirmation off for one wallet only with its password or passkey, and on with nothing', async () => {
    db = await openVaultDb();
    const passkeys = new FakePasskeys();
    const service = new AccountService(db, new FakeCore() as unknown as WalletCore, 5 * 60 * 1000, passkeys);
    const record = await service.createAccount(await service.generatePhrase(), 'pw-one', 'regtest', 1);
    const other = await service.createAccount(['x0', ...Array.from({ length: 17 }, (_, i) => 'x' + (i + 1))], 'pw-other', 'regtest', 1);
    const confirming = async (id: string) => confirmsSends(await db.get('accounts', id));
    expect(await confirming(record.id)).toBe(true);

    await expect(service.disableSendConfirmation(record.id, 'wrong')).rejects.toThrow(WrongPasswordError);
    await expect(service.disableSendConfirmation(record.id, 'pw-other')).rejects.toThrow(WrongPasswordError);
    expect(await confirming(record.id)).toBe(true);
    await service.disableSendConfirmation(record.id, 'pw-one');
    expect(await confirming(record.id)).toBe(false);
    expect(await confirming(other.id)).toBe(true);
    await service.enableSendConfirmation(record.id);
    expect(await confirming(record.id)).toBe(true);

    // The passkey proves it as well; one whose secret does not open the wallet does not.
    await expect(service.disableSendConfirmationWithPasskey(record.id)).rejects.toThrow('No passkey');
    await service.enablePasskey(record.id, 'pw-one');
    passkeys.secretBytes = new Uint8Array(32).fill(7);
    await expect(service.disableSendConfirmationWithPasskey(record.id)).rejects.toThrow();
    expect(await confirming(record.id)).toBe(true);
    passkeys.secretBytes = new Uint8Array(32).fill(42);
    await service.disableSendConfirmationWithPasskey(record.id);
    expect(await confirming(record.id)).toBe(false);
  });

  it('changes the password and keeps the seed', async () => {
    const { service } = await setup();
    const phrase = await service.generatePhrase();
    const record = await service.createAccount(phrase, 'old-password', 'regtest', 1);
    await expect(service.changePassword(record.id, 'wrong', 'new-password')).rejects.toThrow(WrongPasswordError);
    await expect(service.changePassword(record.id, 'old-password', 'short')).rejects.toThrow('at least 8');
    await service.changePassword(record.id, 'old-password', 'new-password');
    await service.lock();
    await expect(service.unlock(record.id, 'old-password')).rejects.toThrow(WrongPasswordError);
    await service.unlock(record.id, 'new-password');
    expect(service.currentAccountId).toBe(record.id);
  });

  it('rescans from a block by dropping the local view, in the engine', async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      // The core's keys faked, its store the real engine's; unlocking hands the engine the content key.
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 40);
      const view = chainView(vault, db, record.id);
      await view.put('syncState', { accountId: record.id, syncedHeight: 50, syncedHash: 'h', updatedAt: 1 });
      await view.put('history', { key: `${record.id}:recv:x`, accountId: record.id, kind: 'received', status: 'confirmed', txid: '', amountNau: '1', feeNau: null, timestampMs: 1, height: 45, inputHashes: [], recipient: null, error: null });
      await view.put('blocks', { key: `${record.id}:45`, accountId: record.id, height: 45, hash: 'b', prevHash: 'a', timestampMs: 1 });

      // Not synced until a sync reaches the tip, and not again after a rescan.
      expect((await db.get('accounts', record.id))?.synced).toBe(false);
      await service.markSynced(record.id);
      expect((await db.get('accounts', record.id))?.synced).toBe(true);

      await service.rescanFrom(record.id, 44);
      expect((await db.get('accounts', record.id))?.synced).toBe(false);
      expect((await view.get('accounts', record.id))?.birthdayHeight).toBe(44);
      expect(await view.get('syncState', record.id)).toBeUndefined();
      expect(await view.getAllFromIndex('history')).toEqual([]);
      expect(await view.getAllFromIndex('blocks')).toEqual([]);

      // Asked to look for payments on more addresses, the engine keeps how far; a rescan that does not ask drops it.
      const scan = async () => ((await vault.store.storeRead(record.id, 'scan')) as ScanSettings[])[0];
      expect((await scan()).lookAhead).toBeUndefined();
      await service.rescanFrom(record.id, 44, false, true);
      expect((await scan()).lookAhead).toEqual({ keys: DEEP_SCAN_LOOKAHEAD });
      await service.rescanFrom(record.id, 44);
      expect((await scan()).lookAhead).toBeUndefined();
    } finally {
      vault.close();
    }
  });

  it('a rescan keeps who each send paid, its fee and its note, for History to show again', async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 40);
      const view = chainView(vault, db, record.id);
      const payments = [{ recipient: 'nolgar1bob', amountNau: '5' }];
      await view.put('history', { key: `${record.id}:sent:ab01`, accountId: record.id, kind: 'sent', status: 'confirmed', txid: 'ab01', amountNau: '5', feeNau: '1', timestampMs: 1, height: 45, inputHashes: ['c0ffee:3'], recipient: 'nolgar1bob', payments, error: null, changeNau: null, note: 'Rent' });

      await service.rescanFrom(record.id, 44);
      expect(await view.getAllFromIndex('history')).toEqual([]);
      expect(await readSendDetails(core as unknown as WalletCore, service.engine, record.id)).toEqual([{ inputs: ['c0ffee:3'], txid: 'ab01', payments, feeNau: '1', note: 'Rent' }]);
    } finally {
      vault.close();
    }
  });

  it('a backup file brings back the notes on payments received', async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
      await writeReceivedNote(core as unknown as WalletCore, service.engine, record.id, 'c0ffee:3', 'Rent for May');
      const file = await service.exportFile(record.id, 'pw');
      await service.lock();
      const restored = await service.importFile(file, 'pw');
      expect(await readReceivedNotes(core as unknown as WalletCore, service.engine, restored.id)).toEqual({ 'c0ffee:3': 'Rent for May' });
    } finally {
      vault.close();
    }
  });

  it('a backup file brings back the notes on sends, a cleared one too', async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
      const send = (inputHashes: string[], note: string | null): HistoryRecord =>
        ({ key: `${record.id}:sent:ab01`, accountId: record.id, kind: 'sent', status: 'confirmed', txid: 'ab01', amountNau: '5', feeNau: '1', timestampMs: 0, height: 3, inputHashes, recipient: null, error: null, note }) as HistoryRecord;
      await writeSentNote(core as unknown as WalletCore, service.engine, record.id, send(['c0ffee:3'], null), 'Rent for May');
      await writeSentNote(core as unknown as WalletCore, service.engine, record.id, send(['beef:9'], 'Lunch'), '');
      // Back to the note typed on Send: no entry is needed.
      await writeSentNote(core as unknown as WalletCore, service.engine, record.id, send(['dad:1'], 'Gift'), 'Gift');
      const plan = { categories: { 'c0ffee:3': 'home' as const }, budgetNau: '900', goal: { name: 'A bike', nau: '5000' } };
      await changePlan(core as unknown as WalletCore, service.engine, record.id, () => plan);
      const cheque = { id: 'c1', network: 'regtest' as const, height: 9, words: 'because curtain remove marble divide what early tilt debate evidence tag ramp acquire side tenant cloud nature index'.split(' '), address: 'nolgar1cheque', amount: '5', label: 'Lea', createdAt: 3 };
      await changeCheques(core as unknown as WalletCore, service.engine, record.id, () => [cheque, { ...cheque, id: 'c2', goneAt: 4 }]);
      const file = await service.exportFile(record.id, 'pw');
      await service.lock();
      const restored = await service.importFile(file, 'pw');
      expect(await readSentNotes(core as unknown as WalletCore, service.engine, restored.id)).toEqual({ 'c0ffee:3': 'Rent for May', 'beef:9': '' });
      expect(await readPlan(core as unknown as WalletCore, service.engine, restored.id)).toEqual(plan);
      // All of them: a node that says a cheque was cashed may be wrong, and it is money.
      expect(await readCheques(core as unknown as WalletCore, service.engine, restored.id)).toEqual([cheque, { ...cheque, id: 'c2', goneAt: 4 }]);
    } finally {
      vault.close();
    }
  });

  it('a backup file starts where the wallet scans now, not where it was made', async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 40);
      // Payments came before the start: rescanned from further back.
      await service.rescanFrom(record.id, 12);
      expect((await db.get('accounts', record.id))?.birthdayHeight).toBe(40);
      const file = await service.exportFile(record.id, 'pw');
      expect(file.birthdayHeight).toBe(12);
      await service.lock();
      expect((await service.importFile(file, 'pw')).birthdayHeight).toBe(12);
    } finally {
      vault.close();
    }
  });

  it("a backup file brings back each send's recipients, amounts, fee and note", async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
      const payments = [
        { recipient: 'nolgar1bob', amountNau: '5' },
        { recipient: 'nolgar1carol', amountNau: '2' },
      ];
      await vault.store.ledger(record.id, {
        op: 'recordPending',
        entry: { key: `${record.id}:sent:ab01`, accountId: record.id, kind: 'sent', status: 'pending', txid: 'ab01', amountNau: '7', feeNau: '1', timestampMs: 1, height: null, inputHashes: ['c0ffee:3'], recipient: 'nolgar1bob', payments, error: null, note: 'Rent and tea' },
      });
      const file = await service.exportFile(record.id, 'pw');
      await service.lock();
      const restored = await service.importFile(file, 'pw');
      expect(await readSendDetails(core as unknown as WalletCore, service.engine, restored.id)).toEqual([{ inputs: ['c0ffee:3'], txid: 'ab01', payments, feeNau: '1', note: 'Rent and tea' }]);
      // A file made from the restored wallet carries them on.
      const again = await service.exportFile(restored.id, 'pw');
      await service.lock();
      const twice = await service.importFile(again, 'pw');
      expect((await readSendDetails(core as unknown as WalletCore, service.engine, twice.id)).map((d) => d.note)).toEqual(['Rent and tea']);
    } finally {
      vault.close();
    }
  });

  it("moves an old wallet into the real engine's log, then deletes the database's copy", async () => {
    db = await openVaultDb();
    const vault = await testEngine();
    try {
      const core = Object.assign(new FakeCore(), vault.store, {
        async unlock(this: FakeCore, phrase: string[], _network?: string, contentKey?: Uint8Array) {
          this.unlocked = phrase;
          vault.unlock(contentKey);
        },
      });
      const service = new AccountService(db, core as unknown as WalletCore, 5 * 60 * 1000);
      const record = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
      await service.lock();
      // As before the sealed log: no log yet, everything in the database.
      await vault.store.storeRemove(record.id);
      await db.put('contacts', { key: `${record.id}:1`, id: '1', accountId: record.id, name: 'Al', address: 'nolgar1al', kind: 'k', createdAt: 1, updatedAt: 1 });
      await db.put('history', { key: `${record.id}:sent:t`, accountId: record.id, kind: 'sent', status: 'confirmed', txid: 't', amountNau: '1', feeNau: '0', timestampMs: 1, height: 2, inputHashes: [], recipient: 'nolgar1bob', error: null, note: 'rent' });
      await db.put('blocks', { key: `${record.id}:2`, accountId: record.id, height: 2, hash: 'b', prevHash: 'a', timestampMs: 1 });
      await db.put('syncState', { accountId: record.id, syncedHeight: 2, syncedHash: 'b', updatedAt: 1 });

      await service.unlock(record.id, 'pw');
      expect(service.engine.problems(record.id)).toEqual([]);
      expect(((await vault.store.storeRead(record.id, 'history')) as { note?: string }[]).map((h) => h.note)).toEqual(['rent']);
      expect(((await vault.store.storeRead(record.id, 'contacts')) as { name: string }[]).map((c) => c.name)).toEqual(['Al']);
      expect(await db.getAllFromIndex('history', 'byAccount', record.id)).toEqual([]);
      expect(await db.getAllFromIndex('contacts', 'byAccount', record.id)).toEqual([]);
      expect(await db.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound([record.id, 0], [record.id, Number.MAX_SAFE_INTEGER]))).toEqual([]);
      expect(await db.get('syncState', record.id)).toBeUndefined();
    } finally {
      vault.close();
    }
  });

  it('records the last backup on export and on import', async () => {
    const { service } = await setup();
    const created = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect((await db.get('accounts', created.id))?.lastBackupAt).toBeUndefined();
    const file = await service.exportFile(created.id, 'pw');
    await service.markBackedUp(created.id, file.exportedAt);
    expect((await db.get('accounts', created.id))?.lastBackupAt).toBe(file.exportedAt);
    const imported = await service.importFile(file, 'pw');
    expect(imported.lastBackupAt).toBe(file.exportedAt);
    await service.dismissBackupNudge(created.id, 123);
    expect((await db.get('accounts', created.id))?.backupNudgeDismissedAt).toBe(123);
  });

  it('exports and imports a backup file', async () => {
    const { service } = await setup();
    const phrase = await service.generatePhrase();
    const created = await service.createAccount(phrase, 'pw', 'regtest', 7);
    await expect(service.exportFile(created.id, 'not-it')).rejects.toBeInstanceOf(WrongPasswordError);
    const file = await service.exportFile(created.id, 'pw');
    expect(file.format).toBe('neptune-vault-backup');
    expect(file.version).toBe(3);
    // Nothing of the contacts is readable in the file.
    expect('contacts' in file).toBe(false);
    expect(file.birthdayHeight).toBe(7);

    await service.lock();
    await expect(service.importFile(file, 'wrong')).rejects.toBeInstanceOf(WrongPasswordError);
    const imported = await service.importFile(file, 'pw');
    expect(imported.id).not.toBe(created.id);
    expect(imported.address0).toBeUndefined();
    expect(imported.backupConfirmed).toBe(true);
  });

  it('a backup file brings back the wallet name, unless another wallet on its network has it', async () => {
    const { service } = await setup();
    const created = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.rename(created.id, 'Savings');
    const file = await service.exportFile(created.id, 'pw');
    // The name is in the encrypted part only.
    expect(JSON.stringify(file)).not.toContain('Savings');
    await service.deleteAccount(created.id);
    expect((await service.importFile(file, 'pw')).name).toBe('Savings');
    expect((await service.importFile(file, 'pw')).name).toBe('Wallet 1');
  });
});

describe('the decoy', () => {
  it('opens in the wallet’s place with its own password, each way, and is not shown', async () => {
    const db = await openVaultDb('decoy-' + crypto.randomUUID());
    const service = new AccountService(db, new FakeCore() as unknown as WalletCore);
    const real = await service.createAccount(await service.generatePhrase(), 'real password', 'regtest', 1);
    await expect(service.makeDecoy(real.id, 'wrong', 'other password', 5)).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(service.makeDecoy(real.id, 'real password', 'real password', 5)).rejects.toThrow('differs');
    await service.makeDecoy(real.id, 'real password', 'other password', 5);
    expect(service.currentAccountId).toBeNull();
    const decoy = (await service.pairOf(real.id))!;
    expect(decoy).toMatchObject({ decoyOf: real.id, name: real.name, network: 'regtest' });
    expect((await service.pairOf(decoy.id))?.id).toBe(real.id);

    for (const from of [real.id, decoy.id]) {
      expect(await service.unlockEither(from, 'real password')).toBe(real.id);
      expect(await service.unlockEither(from, 'other password')).toBe(decoy.id);
      expect(service.currentAccountId).toBe(decoy.id);
      await expect(service.unlockEither(from, 'neither')).rejects.toBeInstanceOf(WrongPasswordError);
    }

    const all = await db.getAll('accounts');
    expect(shownWallets(all, real).map((a) => a.id)).toEqual([real.id]);
    expect(shownWallets(all, null).map((a) => a.id)).toEqual([real.id]);
    expect(shownWallets(all, decoy).map((a) => a.id)).toEqual([decoy.id]);

    // Within the decoy another is not made, and the reason is not told.
    await expect(service.makeDecoy(decoy.id, 'other password', 'third password', 5)).rejects.toThrow('could not be set up now');
    await service.rename(real.id, 'Savings');
    expect((await db.get('accounts', decoy.id))?.name).toBe('Savings');
    db.close();
  });
});

describe('wallet names', () => {
  it('a new wallet takes the number after the highest, whatever the count', () => {
    expect(nextWalletName([])).toBe('Wallet 1');
    expect(nextWalletName(['Savings'])).toBe('Wallet 1');
    expect(nextWalletName(['Wallet 1', 'Wallet 2'])).toBe('Wallet 3');
    expect(nextWalletName(['Wallet 2', 'Wallet 3'])).toBe('Wallet 4');
    expect(nextWalletName(['wallet 1 ', 'Savings', 'Wallet 3'])).toBe('Wallet 4');
  });

  it('a clash ignores case and outer spaces, and names the wallet it clashes with', () => {
    expect(clashingName(' savings ', ['Wallet 1', 'Savings'])).toBe('Savings');
    expect(clashingName('Savings 2', ['Savings'])).toBeNull();
  });

  it('the service numbers after the highest, refuses a repeated name on one network, and takes a name when a wallet is added', async () => {
    const { service } = await setup();
    const first = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    const second = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    await service.deleteAccount(first.id);
    expect(await service.nextName('regtest')).toBe('Wallet 3');
    const third = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1);
    expect(third.name).toBe('Wallet 3');

    await service.rename(second.id, 'Savings');
    await expect(service.rename(third.id, 'savings')).rejects.toBeInstanceOf(WalletNameTakenError);
    await expect(service.rename(third.id, 'savings')).rejects.toThrow('Another wallet here is called Savings.');
    // Its own name, in another case, is not a clash.
    await service.rename(second.id, 'SAVINGS');
    // Another network is another list.
    const elsewhere = await service.createAccount(await service.generatePhrase(), 'pw', 'testnet', 1, { name: 'Savings' });
    expect(elsewhere.name).toBe('Savings');

    const named = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1, { name: '  Spending  ' });
    expect(named.name).toBe('Spending');
    await expect(service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1, { name: 'spending' })).rejects.toBeInstanceOf(WalletNameTakenError);
    // An empty name asked for is no name: the next number.
    const blank = await service.createAccount(await service.generatePhrase(), 'pw', 'regtest', 1, { name: '   ' });
    expect(blank.name).toBe('Wallet 4');
  });
});
