// A wallet's contacts out to a spreadsheet file and in from one
// (util/contactsCsv.ts): the two sheets the Contacts page opens. An import
// shows what the file would add before anything is added, and never changes
// a contact that is here already.

import { Button, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconDownload, IconFileUpload } from '@tabler/icons-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';

import { useApp } from '../app/AppContext';
import type { ImportPlan } from '../app/contacts';
import { errorText } from '../app/errorText';
import { NATIVE } from '../app/platform';
import { Avatar } from '../components/Avatar';
import { Caution, Done, ErrorLine } from '../components/Notice';
import { Sheet } from '../components/Sheet';
import { walletName, type AccountRecord, type ContactRecord } from '../storage/db';
import { abbreviateAddress, addressKindNote } from '../util/address';
import { contactsCsv, decodeCsv, MAX_CONTACTS_BYTES, parseContactsCsv, type FileContact } from '../util/contactsCsv';
import { csvDate } from '../util/historyCsv';
import { networkLabel } from '../util/network';

export const contactsCount = (n: number) => `${n} ${n === 1 ? 'contact' : 'contacts'}`;

/** Through the system's Save dialog in the apps, and as a download in a browser. */
export function ExportContacts({ opened, onClose, account, contacts }: { opened: boolean; onClose: () => void; account: AccountRecord; contacts: ContactRecord[] }) {
  const { services } = useApp();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ done: boolean; text: string } | null>(null);
  useEffect(() => {
    if (opened) setSaid(null);
  }, [opened]);
  const save = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const text = contactsCsv(contacts);
      const slug = walletName(account).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const fileName = `neptune-onyx-${account.network}-${slug}-contacts-${csvDate(Date.now()).slice(0, 10)}.csv`;
      if (NATIVE) {
        const { saveFile } = await import('../backend/native/appClient');
        const where = await saveFile(fileName, text, services.accounts);
        setSaid(where ? { done: true, text: `Saved to ${where}.` } : { done: false, text: 'Not saved.' });
        return;
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setSaid({ done: true, text: `${contactsCount(contacts.length)} saved as ${fileName}.` });
    } catch (e) {
      setSaid({ done: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet opened={opened} onClose={onClose} title="Export contacts">
      <Stack>
        <Text size="sm">
          A spreadsheet of this wallet's {contactsCount(contacts.length)}: one row for each, with its name and address. Open it in a spreadsheet app, or import it into Neptune Onyx on another device.
        </Text>
        <Caution title="The file is not encrypted">Anyone who opens it sees who you pay. It holds no keys and cannot spend anything.</Caution>
        <Button leftSection={<IconDownload size={16} />} loading={busy} onClick={() => void save()}>
          Save contacts (CSV)
        </Button>
        <div role="status">{said && (said.done ? <Done role={undefined}>{said.text}</Done> : <ErrorLine role={undefined}>{said.text}</ErrorLine>)}</div>
      </Stack>
    </Sheet>
  );
}

/** How many rows of a group the review lists before "Show all". */
const LISTED = 50;

/**
 * Two steps in one sheet: the file, chosen or dropped, then what it holds,
 * in three groups: new contacts, those saved already, and rows that cannot
 * be added, each with its reason.
 */
export function ImportContacts({ opened, onClose, account, onAdded }: { opened: boolean; onClose: () => void; account: AccountRecord; onAdded: (count: number, fileName: string) => void }) {
  const { services } = useApp();
  const [read, setRead] = useState<{ fileName: string; rows: FileContact[]; plan: ImportPlan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [all, setAll] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!opened) return;
    setRead(null);
    setBusy(false);
    setError(null);
    setDragging(false);
  }, [opened]);
  // The review replaces the step that had the focus: its first line takes it, and is read out.
  useEffect(() => {
    if (read) summary.current?.focus();
  }, [read]);

  const network = networkLabel(account.network);
  const take = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      if (file.size > MAX_CONTACTS_BYTES) throw new Error('This file is too large to be a contacts file.');
      const rows = parseContactsCsv(decodeCsv(new Uint8Array(await file.arrayBuffer())));
      const plan = await services.contacts.planImport(account.id, rows);
      // Nothing in it reads as a contact: some other kind of file, or contacts of another network.
      if (plan.add.length + plan.known.length === 0 && plan.refused.every((r) => r.why === 'no-address' || r.why === 'invalid')) {
        throw new Error(`No ${network} addresses found in ${file.name}. A contacts file has a name and an address in each row.`);
      }
      setAll(false);
      setRead({ fileName: file.name, rows, plan });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (!read) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await services.contacts.importRows(account.id, read.rows), read.fileName);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const carriesFiles = (e: DragEvent<HTMLDivElement>) => Array.from(e.dataTransfer.types).includes('Files');
  const listed = <T,>(group: T[]) => (all ? group : group.slice(0, LISTED));
  const rest = (group: unknown[]) =>
    !all &&
    group.length > LISTED && (
      <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start" onClick={() => setAll(true)}>
        Show all {group.length}
      </UnstyledButton>
    );
  const why = (r: ImportPlan['refused'][number]) =>
    r.why === 'no-address' ? 'no address.' : r.why === 'no-name' ? 'no name.' : r.why === 'repeat' ? `the same address as row ${r.earlier}.` : `not a valid ${network} address.`;
  const plan = read?.plan;

  return (
    <Sheet opened={opened} onClose={onClose} title="Import contacts">
      <input
        ref={fileInput}
        type="file"
        aria-label="Contacts file"
        accept=".csv,text/csv,text/comma-separated-values,text/plain"
        hidden
        onChange={(e) => {
          const chosen = e.currentTarget.files?.[0];
          // Emptied, so that choosing the same file again is a change too.
          e.currentTarget.value = '';
          if (chosen) void take(chosen);
        }}
      />
      {!read || !plan ? (
        <Stack
          className={dragging ? 'vault-drop-zone vault-dropping' : 'vault-drop-zone'}
          onDragOver={(e) => {
            if (!carriesFiles(e) || busy) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(e) => {
            if (!carriesFiles(e)) return;
            e.preventDefault();
            setDragging(false);
            const dropped = e.dataTransfer.files[0];
            if (dropped && !busy) void take(dropped);
          }}
        >
          <Text size="sm">Adds contacts from a spreadsheet file (CSV) with a name and an address in each row, as Neptune Onyx exports it.</Text>
          <Group align="center">
            <Button
              variant="default"
              leftSection={<IconFileUpload size={16} />}
              loading={busy}
              data-autofocus
              onClick={() => {
                // The system's file dialog takes the app to the background on a phone.
                services.accounts.holdBackgroundLock();
                fileInput.current?.click();
              }}
            >
              Choose file
            </Button>
            <Text size="sm" c="dimmed">
              <span className="vault-drop-hint">Or drop it here</span>
              <span className="vault-drop-none">No file chosen</span>
            </Text>
          </Group>
          <Text size="sm" c="dimmed">
            Nothing is added until you have seen the list. Use a file you trust: its addresses are where your payments would go.
          </Text>
          {error && <ErrorLine>{error}</ErrorLine>}
        </Stack>
      ) : (
        <Stack>
          <Text size="sm" ref={summary} tabIndex={-1} className="vault-step-title">
            <bdi>{read.fileName}</bdi>: {contactsCount(read.rows.length)} found.{plan.add.length === 0 && ' Nothing new to add.'}
          </Text>
          {plan.add.length > 0 && (
            <div>
              <Text size="sm" fw={600} mb={4}>
                {plan.add.length} to add
              </Text>
              {listed(plan.add).map((c) => (
                <div className="vault-row vault-contact" key={c.row}>
                  <Avatar name={c.name} address={c.address} />
                  <div className="vault-contact-text">
                    <Text size="sm" fw={600} className="vault-row-title">
                      <bdi>{c.name}</bdi>
                    </Text>
                    <Text fz="var(--v-fs-mono)" c="dimmed" ff="monospace">
                      {abbreviateAddress(c.address)}
                    </Text>
                    {addressKindNote(c.address) && (
                      <Text size="xs" c="dimmed">
                        {addressKindNote(c.address)}
                      </Text>
                    )}
                    {c.was && (
                      <Text size="xs" c="dimmed">
                        Called <bdi>{c.was}</bdi> in the file. {c.takenBy === 'contact' ? 'You already have a contact by that name.' : 'An earlier row has that name.'}
                      </Text>
                    )}
                  </div>
                </div>
              ))}
              {rest(plan.add)}
            </div>
          )}
          {plan.known.length > 0 && (
            <div>
              <Text size="sm" fw={600} mb={4}>
                {plan.known.length} already saved
              </Text>
              {listed(plan.known).map((c) => (
                <Text size="sm" c="dimmed" key={c.row}>
                  {c.fileName ? (
                    <>
                      <bdi>{c.fileName}</bdi>: your contact <bdi>{c.name}</bdi> has this address. Your name is kept.
                    </>
                  ) : (
                    <bdi>{c.name}</bdi>
                  )}
                </Text>
              ))}
              {rest(plan.known)}
            </div>
          )}
          {plan.refused.length > 0 && (
            <div>
              <Text size="sm" fw={600} mb={4}>
                {plan.refused.length} cannot be added
              </Text>
              {listed(plan.refused).map((r) => (
                <Text size="sm" c="dimmed" key={r.row}>
                  Row {r.row}
                  {r.name && (
                    <>
                      , <bdi>{r.name}</bdi>
                    </>
                  )}
                  : {why(r)}
                </Text>
              ))}
              {rest(plan.refused)}
            </div>
          )}
          {plan.add.length > 0 ? (
            <Group grow>
              <Button variant="default" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              {/* Short, to fit beside Cancel on a phone; the heading above says of what. */}
              <Button loading={busy} aria-label={`Add ${contactsCount(plan.add.length)}`} onClick={() => void add()}>
                Add {plan.add.length}
              </Button>
            </Group>
          ) : (
            <Group grow>
              <Button variant="default" onClick={() => setRead(null)}>
                Another file
              </Button>
              <Button onClick={onClose}>Close</Button>
            </Group>
          )}
          {error && <ErrorLine>{error}</ErrorLine>}
        </Stack>
      )}
    </Sheet>
  );
}
