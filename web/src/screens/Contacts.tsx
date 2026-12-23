// Contacts: saved recipients for this wallet. Add by paste or scan, rename,
// remove, start a send to one, and carry the list to or from a file. A page
// of Settings (Settings.tsx), which gives it its title and the way back.

import { ActionIcon, Button, Group, Menu, Paper, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { IconArrowUpRight, IconCopy, IconDownload, IconFileUpload, IconPencil, IconPlus, IconScan, IconTrash } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Avatar } from '../components/Avatar';
import { ContactSearch } from '../components/ContactSearch';
import { MoreButton } from '../components/MoreButton';
import { iconSection } from '../app/layout';
import { Sheet } from '../components/Sheet';
import { useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import { CONTACT_SEARCH_FROM, searchContacts } from '../app/contacts';
import { ownAddresses } from '../app/ownAddresses';
import { Done, ErrorLine } from '../components/Notice';
import { QrScanner } from '../components/QrScanner';
import type { ContactRecord } from '../storage/db';
import { abbreviateAddress, addressKindNote, parsePaymentText } from '../util/address';
import { asPaymentText } from '../app/sharedLinks';
import { copyText } from '../util/clipboard';
import { networkLabel } from '../util/network';
import { contactsCount, ExportContacts, ImportContacts } from './ContactsFile';

export function ContactsPanel({ onChanged }: { /** The number of contacts has changed. */ onChanged?: () => void }) {
  const { services, account } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [contacts, setContacts] = useState<ContactRecord[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<ContactRecord | null>(null);
  const [removing, setRemoving] = useState<ContactRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  // After a dialog opened from a row's menu closes, the menu is gone: focus
  // goes back to that row's button by hand, or after a removal to the next
  // row's (to New contact when none is left), and what happened is said.
  const moreButtons = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  const [said, setSaid] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  // A long list is searched, by a part of a name or of an address.
  const [query, setQuery] = useState('');
  const searchable = (contacts?.length ?? 0) > CONTACT_SEARCH_FROM;
  const listed = searchable ? searchContacts(contacts ?? [], query) : (contacts ?? []);
  const refocus = (key: string | null) => {
    setTimeout(() => (key ? moreButtons.current.get(key) : null)?.focus() ?? addRef.current?.focus(), 0);
  };

  const load = useCallback(async () => {
    if (!account) return;
    setContacts(await services.contacts.list(account.id));
  }, [services, account]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async () => {
    if (!removing) return;
    const at = listed.findIndex((c) => c.key === removing.key);
    const next = listed[at + 1] ?? listed[at - 1] ?? null;
    try {
      await services.contacts.remove(removing.key);
      setSaid(`${removing.name} removed.`);
    } catch (e) {
      setError(errorText(e));
    }
    setRemoving(null);
    await load();
    onChanged?.();
    refocus(next?.key ?? null);
  };

  return (
    <>
      <Paper>
        <Stack>
          <div className="sr-only" role="status">
            {said}
          </div>
          {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
          {contacts !== null && contacts.length === 0 && (
            <Text size="sm" c="dimmed">
              No contacts yet. Add one below, or save a recipient after you send.
            </Text>
          )}
          {/* One pattern for adding to a list, as Receive's addresses: the
              rows, then "+ New contact" as the last one. */}
          {contacts !== null && searchable && <ContactSearch value={query} onChange={setQuery} found={listed.length} all={contacts.length} />}
          {contacts !== null && (
            <div>
              {listed.map((c) => (
                <div className="vault-row vault-contact" key={c.key}>
                  <Avatar name={c.name} address={c.address} />
                  <div className="vault-contact-text">
                    <div className="vault-contact-head">
                      <Text size="md" fw={600} className="vault-row-title">
                        <bdi>{c.name}</bdi>
                      </Text>
                      <Group gap={4} wrap="nowrap" className="vault-contact-actions">
                        {/* Stays while the pointer moves onto it, so it can be read. */}
                        <Tooltip label="Send to this contact" interactive>
                          <ActionIcon variant="subtle" size="lg" className="vault-tap" aria-label={`Send to ${c.name}`} onClick={() => navigate('/send', { state: { recipient: c.address } })}>
                            <IconArrowUpRight size={20} />
                          </ActionIcon>
                        </Tooltip>
                        <Menu position="bottom-end">
                          <MoreButton
                            label={`More for ${c.name}`}
                            buttonRef={(el: HTMLButtonElement | null) => {
                              if (el) moreButtons.current.set(c.key, el);
                              else moreButtons.current.delete(c.key);
                            }}
                          />
                          <Menu.Dropdown>
                            {/* The row shows the address shortened; this copies it whole, to hand on or paste into another wallet. */}
                            <Menu.Item leftSection={<IconCopy size={16} />} onClick={() => void copyText(c.address, 'Address copied')}>
                              Copy address
                            </Menu.Item>
                            <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => setRenaming(c)}>
                              Rename
                            </Menu.Item>
                            <Menu.Item leftSection={<IconTrash size={16} />} c="var(--v-danger-text)" className="danger" onClick={() => setRemoving(c)}>
                              Remove
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      </Group>
                    </div>
                    <Text fz="var(--v-fs-mono)" c="dimmed" ff="monospace">
                      {abbreviateAddress(c.address)}
                    </Text>
                    {/* The kind in plain words, and only when it is not Standard. */}
                    {addressKindNote(c.address) && (
                      <Text size="xs" c="dimmed">
                        {addressKindNote(c.address)}
                      </Text>
                    )}
                  </div>
                </div>
              ))}
              <div className="vault-row vault-address-row vault-new-contact">
                <UnstyledButton ref={addRef} className="vault-address-show vault-address-new" onClick={() => setAdding(true)}>
                  <span className="vault-address-mark" aria-hidden>
                    <IconPlus size={16} />
                  </span>
                  <span className="vault-address-title">
                    <Text span display="block" size="sm" fw={600}>
                      New contact
                    </Text>
                  </span>
                </UnstyledButton>
              </div>
            </div>
          )}
          {/* The whole list out to a file or in from one: quiet, under the list. */}
          {contacts !== null && account && (
            <Group gap="xl">
              <UnstyledButton
                c="var(--v-accent-text)"
                fz="sm"
                className="vault-tap-link vault-tap-link-start vault-link-icon"
                onClick={() => {
                  setAdded(null);
                  setImporting(true);
                }}
              >
                <IconFileUpload size={16} aria-hidden />
                Import contacts
              </UnstyledButton>
              {contacts.length > 0 && (
                <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-link-icon" onClick={() => setExporting(true)}>
                  <IconDownload size={16} aria-hidden />
                  Export contacts
                </UnstyledButton>
              )}
            </Group>
          )}
          {added && (
            <Done focusOnMount onClose={() => setAdded(null)}>
              {added}
            </Done>
          )}
        </Stack>
      </Paper>

      {account && contacts && <ExportContacts opened={exporting} onClose={() => setExporting(false)} account={account} contacts={contacts} />}
      {account && (
        <ImportContacts
          opened={importing}
          onClose={() => setImporting(false)}
          account={account}
          onAdded={(count, fileName) => {
            setImporting(false);
            setAdded(count > 0 ? `${contactsCount(count)} added from ${fileName}.` : `Nothing added from ${fileName}: its contacts are saved already.`);
            void load().then(onChanged);
          }}
        />
      )}

      <ContactForm
        opened={adding}
        onClose={() => setAdding(false)}
        onSave={async (name, address) => {
          if (!account) return;
          await services.contacts.add(account.id, name, address);
          setAdding(false);
          // Opened from Send's picker: the new contact goes back into the recipient that opened it.
          const fromSend = location.state as { from?: string; slot?: number } | null;
          if (fromSend?.from === 'send') {
            navigate('/send', { replace: true, state: { pick: { address: address.trim().toLowerCase(), slot: fromSend.slot ?? 0 } } });
            return;
          }
          await load();
          onChanged?.();
        }}
      />

      <Sheet
        opened={renaming !== null}
        onClose={() => {
          refocus(renaming?.key ?? null);
          setRenaming(null);
        }}
        title="Rename contact"
        returnFocus={false}
      >
        {renaming && (
          <RenameForm
            initial={renaming.name}
            onCancel={() => {
              refocus(renaming.key);
              setRenaming(null);
            }}
            onSave={async (name) => {
              await services.contacts.rename(renaming.key, name);
              setSaid('Contact renamed.');
              refocus(renaming.key);
              setRenaming(null);
              await load();
            }}
          />
        )}
      </Sheet>

      <Sheet
        opened={removing !== null}
        onClose={() => {
          refocus(removing?.key ?? null);
          setRemoving(null);
        }}
        title="Remove contact"
        returnFocus={false}
      >
        <Stack>
          <Text size="sm">
            Remove <bdi>{removing?.name}</bdi>? Only this saved contact is removed from this device. Past payments are not affected.
          </Text>
          <Group grow>
            <Button
              variant="default"
              onClick={() => {
                refocus(removing?.key ?? null);
                setRemoving(null);
              }}
            >
              Cancel
            </Button>
            <Button color="red" onClick={() => void remove()}>
              Remove
            </Button>
          </Group>
        </Stack>
      </Sheet>
    </>
  );
}

/** Add-contact dialog; also used from the Send screen to save a recipient. */
export function ContactForm({
  opened,
  onClose,
  onSave,
  fixedAddress,
  initialName,
}: {
  opened: boolean;
  onClose: () => void;
  onSave: (name: string, address: string) => Promise<void>;
  /** When set, the address is given and only a name is asked for. */
  fixedAddress?: string;
  /** A name to start from: the one a payment request gave, for the person to accept or change. */
  initialName?: string;
}) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState(fixedAddress ?? '');
  const [error, setError] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  // A name already taken is said at the name, like every other problem with a field.
  const [nameError, setNameError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  // What a scan did to the form, said in a region that is always there.
  const [said, setSaid] = useState('');
  // The address came from a payment request: 'named' when its unverified name filled the empty name field too.
  const [fromRequest, setFromRequest] = useState<'named' | 'plain' | null>(null);
  // A payment request or a /pay link, pasted or scanned: its address, and its name while none is typed.
  const takeRequest = (text: string, how: string): boolean => {
    const request = parsePaymentText(asPaymentText(text));
    if (request.error) {
      setAddressError(request.error);
      return false;
    }
    setAddress(request.address);
    const named = !name.trim() && Boolean(request.label?.trim());
    if (named) setName(request.label!.trim().slice(0, 80));
    setFromRequest(request.label || request.amount || request.message ? (named ? 'named' : 'plain') : null);
    setSaid(`Address filled ${how}.`);
    void checkAddress(request.address);
    return true;
  };
  const [busy, setBusy] = useState(false);
  const { services, account } = useApp();
  // Whether the address is one of this wallet's own: allowed, and said.
  const [own, setOwn] = useState(false);
  useEffect(() => {
    const text = address.trim().toLowerCase();
    if (!account || !text) {
      setOwn(false);
      return;
    }
    let live = true;
    void ownAddresses(services.core, account).then((set) => live && setOwn(set.has(text)), () => undefined);
    return () => {
      live = false;
    };
  }, [services, account, address]);

  useEffect(() => {
    if (opened) {
      setName(initialName ?? '');
      setAddress(fixedAddress ?? '');
      setError(null);
      setAddressError(null);
      setNameError(null);
    }
  }, [opened, fixedAddress, initialName]);

  // Same check as the Send screen: required, valid for the current network.
  // A scan passes the address it filled in, since the state has not caught up yet.
  const checkAddress = async (value: string = address): Promise<boolean> => {
    const text = value.trim();
    if (text === '') {
      setAddressError('Enter the address');
      return false;
    }
    const ok = await services.core.isValidAddress(text, services.networkName());
    setAddressError(ok ? null : `Not a valid ${networkLabel(services.settings.network)} address`);
    return ok;
  };

  const nameField = useRef<HTMLInputElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const save = async () => {
    // Pressed early, Save says what is missing rather than stay disabled without a reason.
    const unnamed = !name.trim();
    if (unnamed) setNameError('Enter a name');
    const addressOk = Boolean(fixedAddress) || (await checkAddress());
    if (unnamed) return void nameField.current?.focus();
    if (!addressOk) return void addressField.current?.focus();
    setBusy(true);
    setError(null);
    try {
      await onSave(name, address);
    } catch (e) {
      const message = errorText(e);
      // Said at the field it is about; anything else under the buttons.
      if (/already have a contact called/.test(message)) setNameError(message);
      else if (/already saved/.test(message) && !fixedAddress) setAddressError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet opened={opened} onClose={onClose} title={fixedAddress ? 'Save recipient' : 'New contact'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Stack>
          <TextInput
            ref={nameField}
            label="Name"
            value={name}
            error={nameError}
            errorProps={{ role: 'alert' }}
            onChange={(e) => {
              setName(e.currentTarget.value);
              setNameError(null);
            }}
            data-autofocus
          />
          {fixedAddress ? (
            <Text fz="var(--v-fs-mono)" c="dimmed" ff="monospace">
              {abbreviateAddress(fixedAddress)}
            </Text>
          ) : (
            <TextInput
              ref={addressField}
              label="Address"
              classNames={{ input: 'vault-address-input' }}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={address}
              onChange={(e) => {
                const text = e.currentTarget.value;
                setAddressError(null);
                if (/^\s*[a-z]+:/i.test(text) && text.includes('1') && takeRequest(text, 'from the payment request')) return;
                setAddress(text);
                setFromRequest(null);
              }}
              onBlur={() => void checkAddress()}
              error={addressError}
              errorProps={{ role: 'alert' }}
              description={
                addressError
                  ? undefined
                  : own
                    ? 'This is one of your own addresses.'
                    : fromRequest === 'named'
                      ? 'Read from a payment request. Its name is unverified: change it if it is not right.'
                      : fromRequest === 'plain'
                        ? 'Read from a payment request.'
                        : undefined
              }
              rightSectionWidth={iconSection(1)}
              rightSection={
                <Tooltip label="Scan a QR code" interactive>
                  <ActionIcon variant="subtle" size="lg" className="vault-tap" aria-label="Scan a QR code" onClick={() => setScanning(true)}>
                    <IconScan size={20} />
                  </ActionIcon>
                </Tooltip>
              }
            />
          )}
          <Group grow>
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </Group>
          {error && <ErrorLine>{error}</ErrorLine>}
          <div role="status" className="sr-only">
            {said}
          </div>
        </Stack>
      </form>
      <QrScanner
        opened={scanning}
        onClose={() => setScanning(false)}
        onResult={(text) => {
          setScanning(false);
          // Checked at once: an "Enter the address" left from before the scan would keep Save disabled.
          takeRequest(text, 'from the QR code');
        }}
      />
    </Sheet>
  );
}

function RenameForm({ initial, onSave, onCancel }: { initial: string; onSave: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) {
          setNameError('Enter a name');
          nameField.current?.focus();
          return;
        }
        onSave(name).catch((err: Error) => (/already have a contact called/.test(err.message) ? setNameError(err.message) : setError(errorText(err))));
      }}
    >
      <Stack>
        <TextInput
          ref={nameField}
          label="Name"
          value={name}
          error={nameError}
          errorProps={{ role: 'alert' }}
          onChange={(e) => {
            setName(e.currentTarget.value);
            setNameError(null);
          }}
          data-autofocus
        />
        <Group grow>
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit">Save</Button>
        </Group>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}
