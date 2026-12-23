// Saved recipients (contacts): a name for an address, per account. Addresses
// are validated for the account's network on entry, and stored in full so a
// contact can be pasted into Send without any lookup.

import { cleanText } from '../util/text';
import type { ContactRecord, VaultDb } from '../storage/db';
import { addressKindLabel } from '../util/address';
import type { WalletCore } from '../backend/types';
import type { EngineParts } from './engineParts';
import type { FileContact } from '../util/contactsCsv';

/** The longest name a contact takes from a file or a payment request. */
const MAX_FILE_NAME = 80;
/** The most rows one contacts file may hold: as many contacts as a backup file restores. */
export const MAX_IMPORT_ROWS = 5000;
/** A list of more contacts than this offers a search: fewer are read at a glance. */
export const CONTACT_SEARCH_FROM = 8;

/** An address is searched from this many characters on: it is thousands of them from a small alphabet, so fewer are in nearly every one. */
const ADDRESS_SEARCH_FROM = 4;

/** The contacts a search finds, by a part of the name or of the address, case ignored; all of them while nothing is typed. */
export function searchContacts<T extends { name: string; address: string }>(contacts: T[], query: string): T[] {
  const sought = query.trim().toLowerCase();
  if (!sought) return contacts;
  const inAddress = sought.length >= ADDRESS_SEARCH_FROM;
  return contacts.filter((c) => c.name.toLowerCase().includes(sought) || (inAddress && c.address.toLowerCase().includes(sought)));
}

/**
 * What importing a contacts file would do, row by row, before anything is
 * added. A contact that is here already is never changed by a file.
 */
export interface ImportPlan {
  /** New to this wallet. `was` is the file's name for it, where that name was taken by a contact or by an earlier row. */
  add: { row: number; name: string; address: string; was?: string; takenBy?: 'contact' | 'row' }[];
  /** The address is a contact already, under `name`. `fileName` is the file's name for it, where it differs. */
  known: { row: number; name: string; fileName?: string }[];
  /** Left out: no name, no address, an address that is not valid on this network, or one an earlier row (`earlier`) has. */
  refused: { row: number; name: string; address: string; why: 'no-name' | 'no-address' | 'invalid' | 'repeat'; earlier?: number }[];
}

/**
 * What makes two contact names the same name. A contact is picked by its
 * name and paid at its address, so two that read alike are a way to pay the
 * wrong one: "Alice" and "alice ", or a name spelt with look-alike
 * compatibility characters. Case, surrounding and repeated spaces, and
 * Unicode compatibility forms are ignored when comparing.
 */
export function nameKey(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Names for contacts arriving together, from a backup file, so that no two
 * are the same: a later namesake gets " (2)", " (3)". Older versions
 * allowed namesakes, and a restore must not drop an address for it.
 */
export function distinctNames<T extends { name: string }>(contacts: T[]): T[] {
  const taken = new Set<string>();
  return contacts.map((c) => {
    let name = c.name;
    for (let n = 2; taken.has(nameKey(name)); n++) name = `${c.name} (${n})`;
    taken.add(nameKey(name));
    return { ...c, name };
  });
}

/** Whether a file's name for an address is the contact's own: the same name, or that name with the number an earlier import gave it. */
function sameName(inFile: string, saved: string): boolean {
  const [a, b] = [nameKey(inFile), nameKey(saved)];
  const number = b.startsWith(`${a} (`) && b.endsWith(')') ? b.slice(a.length + 2, -1) : '';
  return a === b || /^[0-9]+$/.test(number);
}

function newRecord(accountId: string, name: string, address: string, now: number): ContactRecord {
  const id = crypto.randomUUID();
  return { key: `${accountId}:${id}`, id, accountId, name, address, kind: addressKindLabel(address), createdAt: now, updatedAt: now };
}

export class ContactsService {
  constructor(
    private readonly db: VaultDb,
    private readonly core: WalletCore,
    /** The wallet core's spelling of the current network. */
    private readonly networkName: () => string,
    /** Where each wallet's contacts are kept: the engine's sealed log, or still this database. */
    private readonly engine: EngineParts,
  ) {}

  private inEngine(accountId: string): boolean {
    return this.engine.where(accountId, 'contacts') === 'engine';
  }

  private async put(record: ContactRecord): Promise<void> {
    if (this.inEngine(record.accountId)) await this.core.storeCommit!(record.accountId, [{ op: 'putContact', contact: record }]);
    else await this.db.put('contacts', record);
  }

  async list(accountId: string): Promise<ContactRecord[]> {
    const rows = this.inEngine(accountId)
      ? ((await this.core.storeRead!(accountId, 'contacts')) as ContactRecord[])
      : await this.db.getAllFromIndex('contacts', 'byAccount', accountId);
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Another contact of this wallet that already goes by `name`, if any. */
  private async findByName(accountId: string, name: string, exceptKey?: string): Promise<ContactRecord | undefined> {
    const wanted = nameKey(name);
    return (await this.list(accountId)).find((c) => c.key !== exceptKey && nameKey(c.name) === wanted);
  }

  async findByAddress(accountId: string, address: string): Promise<ContactRecord | undefined> {
    const wanted = address.trim().toLowerCase();
    return (await this.list(accountId)).find((c) => c.address === wanted);
  }

  async add(accountId: string, name: string, address: string): Promise<ContactRecord> {
    // No characters that could reorder the text a name is shown in.
    const cleanName = cleanText(name);
    const cleanAddress = address.trim().toLowerCase();
    if (!cleanName) throw new Error('Enter a name');
    if (!(await this.core.isValidAddress(cleanAddress, this.networkName()))) throw new Error('Not a valid address for this network');
    if (await this.findByAddress(accountId, cleanAddress)) throw new Error('This address is already saved');
    const namesake = await this.findByName(accountId, cleanName);
    if (namesake) throw new Error(`You already have a contact called "${namesake.name}". Give this one another name.`);
    const record = newRecord(accountId, cleanName, cleanAddress, Date.now());
    await this.put(record);
    return record;
  }

  async planImport(accountId: string, rows: FileContact[]): Promise<ImportPlan> {
    if (rows.length > MAX_IMPORT_ROWS) throw new Error(`This file has ${rows.length.toLocaleString('en-US')} rows. A contacts file can hold ${MAX_IMPORT_ROWS.toLocaleString('en-US')} at most.`);
    const saved = await this.list(accountId);
    const byAddress = new Map(saved.map((c) => [c.address, c]));
    const savedNames = new Set(saved.map((c) => nameKey(c.name)));
    const names = new Set(savedNames);
    const rowOf = new Map<string, number>();
    const network = this.networkName();
    const plan: ImportPlan = { add: [], known: [], refused: [] };
    for (const { row, ...read } of rows) {
      const name = cleanText(read.name).slice(0, MAX_FILE_NAME).trim();
      const address = read.address.trim().toLowerCase();
      const earlier = rowOf.get(address);
      const contact = byAddress.get(address);
      if (!address) plan.refused.push({ row, name, address, why: 'no-address' });
      else if (earlier !== undefined) plan.refused.push({ row, name, address, why: 'repeat', earlier });
      else if (contact) {
        rowOf.set(address, row);
        plan.known.push({ row, name: contact.name, ...(name && !sameName(name, contact.name) ? { fileName: name } : {}) });
      } else if (!(await this.core.isValidAddress(address, network))) plan.refused.push({ row, name, address, why: 'invalid' });
      else if (!name) plan.refused.push({ row, name, address, why: 'no-name' });
      else {
        rowOf.set(address, row);
        let free = name;
        for (let n = 2; names.has(nameKey(free)); n++) free = `${name} (${n})`;
        names.add(nameKey(free));
        plan.add.push({ row, name: free, address, ...(free !== name ? { was: name, takenBy: savedNames.has(nameKey(name)) ? ('contact' as const) : ('row' as const) } : {}) });
      }
    }
    return plan;
  }

  /** Adds what `planImport` lists to add, all of it or none; resolves to how many. */
  async importRows(accountId: string, rows: FileContact[]): Promise<number> {
    const now = Date.now();
    const records = (await this.planImport(accountId, rows)).add.map((c) => newRecord(accountId, c.name, c.address, now));
    if (records.length === 0) return 0;
    if (this.inEngine(accountId)) await this.core.storeCommit!(accountId, records.map((contact) => ({ op: 'putContact' as const, contact })));
    else {
      const tx = this.db.transaction('contacts', 'readwrite');
      await Promise.all([...records.map((record) => tx.store.put(record)), tx.done]);
    }
    return records.length;
  }

  async rename(key: string, name: string): Promise<void> {
    const cleanName = cleanText(name);
    if (!cleanName) throw new Error('Enter a name');
    // A contact's key is its wallet's id, a colon, and its own.
    const accountId = key.slice(0, key.indexOf(':'));
    const record = (await this.list(accountId)).find((c) => c.key === key);
    if (!record) throw new Error('contact not found');
    const namesake = await this.findByName(record.accountId, cleanName, key);
    if (namesake) throw new Error(`You already have a contact called "${namesake.name}". Give this one another name.`);
    await this.put({ ...record, name: cleanName, updatedAt: Date.now() });
  }

  async remove(key: string): Promise<void> {
    const at = key.indexOf(':');
    const accountId = key.slice(0, at);
    if (this.inEngine(accountId)) await this.core.storeCommit!(accountId, [{ op: 'deleteContact', id: key.slice(at + 1) }]);
    else await this.db.delete('contacts', key);
  }

  /** Restore contacts from a backup file; duplicates by address are skipped. */
  async restore(accountId: string, contacts: { name: string; address: string }[]): Promise<number> {
    let added = 0;
    for (const c of contacts) {
      try {
        await this.add(accountId, c.name, c.address);
        added++;
      } catch {
        // Invalid for this network or already present: skip, keep the rest.
      }
    }
    return added;
  }
}
