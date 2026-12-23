import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { openVaultDb, type ContactRecord, type VaultDb } from '../storage/db';
import type { WalletChange, WalletCore, WalletPart } from '../backend/types';
import { ContactsService, distinctNames, nameKey, searchContacts } from './contacts';
import { EngineParts } from './engineParts';

const validity = {
  async isValidAddress(encoded: string, network: string) {
    return encoded.startsWith(network === 'regtest' ? 'nolgar1' : 'nolgam1') || encoded.startsWith('nechr1');
  },
};

/** A core whose store keeps contacts as the engine's log does: by wallet, by contact id. */
function coreWithStore() {
  const held = new Map<string, Map<string, ContactRecord>>();
  const of = (accountId: string) => held.get(accountId) ?? held.set(accountId, new Map()).get(accountId)!;
  return {
    ...validity,
    held,
    async storeOpen() {
      return ['contacts'] as WalletPart[];
    },
    async storeRead(accountId: string) {
      return [...of(accountId).values()];
    },
    async storeCommit(accountId: string, changes: WalletChange[]) {
      for (const change of changes) {
        if (change.op === 'putContact') of(accountId).set(change.contact.id, change.contact);
        else if (change.op === 'deleteContact') of(accountId).delete(change.id);
      }
    },
  };
}

let db: VaultDb;
afterEach(() => {
  db?.close();
  indexedDB.deleteDatabase('neptune-vault');
});

/** The service over the app's database, or over the engine with both test wallets open in it. */
async function service(place: 'database' | 'engine') {
  db = await openVaultDb();
  if (place === 'database') return { svc: new ContactsService(db, validity as unknown as WalletCore, () => 'regtest', new EngineParts(false)), core: null };
  const core = coreWithStore();
  const engine = new EngineParts(true);
  engine.opened('acc', ['contacts']);
  engine.opened('other', ['contacts']);
  return { svc: new ContactsService(db, core as unknown as WalletCore, () => 'regtest', engine), core };
}

describe.each(['database', 'engine'] as const)('contacts kept in the %s', (place) => {
  it('no two contacts of a wallet go by the same name, however it is typed', async () => {
    const { svc } = await service(place);
    const alice = await svc.add('acc', 'Alice', 'nolgar1alice');
    for (const same of ['Alice', 'alice', '  ALICE ', 'Aliｃe']) {
      await expect(svc.add('acc', same, 'nolgar1someoneelse'), JSON.stringify(same)).rejects.toThrow(/already have a contact called "Alice"/);
    }
    const bob = await svc.add('acc', 'Bob', 'nolgar1bob');
    await expect(svc.rename(bob.key, 'alice')).rejects.toThrow(/already have a contact called/);
    // A contact may keep its own name, or change only its spelling.
    await svc.rename(alice.key, 'ALICE');
    // Another wallet's contacts are another matter.
    await svc.add('other', 'Alice', 'nolgar1alice2');
  });

  it('adds, lists sorted, renames, removes, and rejects duplicates and bad addresses', async () => {
    const { svc } = await service(place);
    const b = await svc.add('acc', 'Bob', 'NOLGAR1BOBADDRESS');
    await svc.add('acc', 'alice', 'nechr1alice');
    expect(b.address).toBe('nolgar1bobaddress');
    expect(b.kind).toBe('Standard (Generation)');
    expect((await svc.list('acc')).map((c) => c.name)).toEqual(['alice', 'Bob']);
    await expect(svc.add('acc', 'Bob again', 'nolgar1bobaddress')).rejects.toThrow('already saved');
    await expect(svc.add('acc', 'Wrong net', 'nolgam1main')).rejects.toThrow('Not a valid address');
    await expect(svc.add('acc', '   ', 'nolgar1x')).rejects.toThrow('Enter a name');
    await svc.rename(b.key, 'Robert');
    expect((await svc.findByAddress('acc', 'nolgar1bobaddress'))?.name).toBe('Robert');
    await svc.remove(b.key);
    expect((await svc.list('acc')).length).toBe(1);
    expect((await svc.list('other')).length).toBe(0);
  });
});

describe('where contacts are kept', () => {
  it('a wallet whose contacts moved to the engine leaves nothing new in the database', async () => {
    const { svc, core } = await service('engine');
    await svc.add('acc', 'Alice', 'nolgar1alice');
    expect(await db.getAllFromIndex('contacts', 'byAccount', 'acc')).toEqual([]);
    expect(core!.held.get('acc')!.size).toBe(1);
  });

  it('never falls back to the rows a moved wallet left behind: a locked wallet is an error', async () => {
    db = await openVaultDb();
    const stale: ContactRecord = { key: 'acc:1', id: '1', accountId: 'acc', name: 'Stale', address: 'nolgar1stale', kind: 'Standard (Generation)', createdAt: 1, updatedAt: 1 };
    await db.put('contacts', stale);
    // The core has a store, and this wallet's log is not open.
    const svc = new ContactsService(db, coreWithStore() as unknown as WalletCore, () => 'regtest', new EngineParts(true));
    await expect(svc.list('acc')).rejects.toThrow('wallet is locked');
    await expect(svc.add('acc', 'New', 'nolgar1new')).rejects.toThrow('wallet is locked');
  });

  it('stays with the database for a wallet whose contacts would not move, and says why', async () => {
    db = await openVaultDb();
    const engine = new EngineParts(true);
    engine.opened('acc', []);
    engine.stays('acc', 'contacts', 'contact acc:9 is not in a shape this build knows');
    const svc = new ContactsService(db, coreWithStore() as unknown as WalletCore, () => 'regtest', engine);
    await svc.add('acc', 'Alice', 'nolgar1alice');
    expect((await db.getAllFromIndex('contacts', 'byAccount', 'acc')).length).toBe(1);
    expect(engine.problems('acc')).toEqual(['contacts: contact acc:9 is not in a shape this build knows']);
  });
});

describe('contact names', () => {
  it('gives namesakes from an older backup file distinct names, and drops none', () => {
    const out = distinctNames([{ name: 'Alice', address: 'a1' }, { name: 'alice', address: 'a2' }, { name: 'Bob', address: 'b' }, { name: 'Alice', address: 'a3' }]);
    expect(out.map((c) => c.name)).toEqual(['Alice', 'alice (2)', 'Bob', 'Alice (3)']);
    expect(new Set(out.map((c) => nameKey(c.name))).size).toBe(4);
  });
});

describe.each(['database', 'engine'] as const)('a contacts file into the %s', (place) => {
  const file = [
    { row: 2, name: 'Dana', address: 'NOLGAR1DANA' },
    { row: 3, name: 'Alice', address: 'nolgar1alice' },
    { row: 4, name: 'Robert', address: 'nolgar1bob' },
    { row: 5, name: 'carol', address: 'nolgar1carol2' },
    { row: 6, name: 'Dana', address: 'nolgar1dana2' },
    { row: 7, name: 'Old exchange', address: 'nolgam1main' },
    { row: 8, name: 'Dana again', address: 'nolgar1dana' },
    { row: 9, name: '', address: 'nolgar1nameless' },
    { row: 10, name: 'No address', address: '' },
    { row: 11, name: '', address: 'nolgar1alice' },
  ];

  it('sorts the rows into new, saved already and refused, and changes nothing', async () => {
    const { svc } = await service(place);
    await svc.add('acc', 'Alice', 'nolgar1alice');
    await svc.add('acc', 'Bob', 'nolgar1bob');
    await svc.add('acc', 'Carol', 'nolgar1carol');
    const plan = await svc.planImport('acc', file);
    expect(plan.add).toEqual([
      { row: 2, name: 'Dana', address: 'nolgar1dana' },
      // A name a contact has, and one an earlier row has: numbered, as a restore numbers namesakes.
      { row: 5, name: 'carol (2)', address: 'nolgar1carol2', was: 'carol', takenBy: 'contact' },
      { row: 6, name: 'Dana (2)', address: 'nolgar1dana2', was: 'Dana', takenBy: 'row' },
    ]);
    expect(plan.known).toEqual([
      { row: 3, name: 'Alice' },
      // The wallet's own name for an address stays, whatever the file calls it.
      { row: 4, name: 'Bob', fileName: 'Robert' },
    ]);
    expect(plan.refused).toEqual([
      { row: 7, name: 'Old exchange', address: 'nolgam1main', why: 'invalid' },
      { row: 8, name: 'Dana again', address: 'nolgar1dana', why: 'repeat', earlier: 2 },
      { row: 9, name: '', address: 'nolgar1nameless', why: 'no-name' },
      { row: 10, name: 'No address', address: '', why: 'no-address' },
      { row: 11, name: '', address: 'nolgar1alice', why: 'repeat', earlier: 3 },
    ]);
    expect((await svc.list('acc')).map((c) => c.name)).toEqual(['Alice', 'Bob', 'Carol']);
  });

  it('adds the new ones together, and adds none of them twice', async () => {
    const { svc, core } = await service(place);
    await svc.add('acc', 'Alice', 'nolgar1alice');
    await svc.add('acc', 'Bob', 'nolgar1bob');
    await svc.add('acc', 'Carol', 'nolgar1carol');
    expect(await svc.importRows('acc', file)).toBe(3);
    const list = await svc.list('acc');
    expect(list.map((c) => `${c.name} ${c.address}`)).toEqual(['Alice nolgar1alice', 'Bob nolgar1bob', 'Carol nolgar1carol', 'carol (2) nolgar1carol2', 'Dana nolgar1dana', 'Dana (2) nolgar1dana2']);
    const dana = list.find((c) => c.name === 'Dana')!;
    expect(dana).toMatchObject({ accountId: 'acc', kind: 'Standard (Generation)', key: `acc:${dana.id}` });
    if (place === 'engine') expect(await db.getAllFromIndex('contacts', 'byAccount', 'acc')).toEqual([]);
    else expect(core).toBeNull();
    // The same file again finds everything saved.
    expect(await svc.importRows('acc', file)).toBe(0);
    const again = await svc.planImport('acc', file);
    expect(again.add).toEqual([]);
    // A name the first import numbered is still that contact's name: only Robert differs.
    expect(again.known.filter((c) => c.fileName)).toEqual([{ row: 4, name: 'Bob', fileName: 'Robert' }]);
    expect((await svc.list('acc')).length).toBe(6);
    expect((await svc.list('other')).length).toBe(0);
  });

  it('takes a name as it would be typed: cleaned, and no longer than a name is', async () => {
    const { svc } = await service(place);
    const plan = await svc.planImport('acc', [
      { row: 1, name: '  Eve‮  the\tfirst ', address: 'nolgar1eve' },
      { row: 2, name: 'x'.repeat(200), address: 'nolgar1long' },
    ]);
    expect(plan.add.map((c) => c.name)).toEqual(['Eve the first', 'x'.repeat(80)]);
  });

  it('refuses a file with more rows than a wallet restores', async () => {
    const { svc } = await service(place);
    const many = Array.from({ length: 5001 }, (_, i) => ({ row: i + 1, name: `n${i}`, address: `nolgar1${i}` }));
    await expect(svc.planImport('acc', many)).rejects.toThrow('5,001 rows');
    await expect(svc.importRows('acc', many)).rejects.toThrow('5,000 at most');
  });
});

describe('searchContacts', () => {
  const list = [
    { name: 'Alice', address: 'nolgar1aaa9xyz' },
    { name: 'Bob the Baker', address: 'nolgar1bbb7pqr' },
    { name: 'Émile', address: 'nechr1ccc' },
  ];

  it('finds by a part of the name, case ignored', () => {
    expect(searchContacts(list, 'bak').map((c) => c.name)).toEqual(['Bob the Baker']);
    expect(searchContacts(list, ' ALICE ').map((c) => c.name)).toEqual(['Alice']);
    expect(searchContacts(list, 'émi').map((c) => c.name)).toEqual(['Émile']);
  });

  it('finds by a part of the address, its end included', () => {
    expect(searchContacts(list, '7pqr').map((c) => c.name)).toEqual(['Bob the Baker']);
    expect(searchContacts(list, 'NECHR1').map((c) => c.name)).toEqual(['Émile']);
  });

  it('leaves the address out while only a few characters are typed', () => {
    expect(searchContacts(list, 'aa')).toEqual([]);
    expect(searchContacts(list, 'nol')).toEqual([]);
    expect(searchContacts(list, 'nolg').map((c) => c.name)).toEqual(['Alice', 'Bob the Baker']);
  });

  it('gives every contact while nothing is typed, and none when nothing matches', () => {
    expect(searchContacts(list, '  ')).toBe(list);
    expect(searchContacts(list, 'zed')).toEqual([]);
  });
});
