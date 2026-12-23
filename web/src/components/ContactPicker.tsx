// Pick a saved recipient for the Send screen.

import { Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconUsers } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Avatar } from './Avatar';
import { ContactSearch } from './ContactSearch';
import { Sheet } from './Sheet';
import { useApp } from '../app/AppContext';
import { CONTACT_SEARCH_FROM, searchContacts } from '../app/contacts';
import { PHONE, useLayout } from '../app/layout';
import type { ContactRecord } from '../storage/db';
import { abbreviateAddress, addressKindNote } from '../util/address';

/** `slot`: the Send recipient the picker is for, which a contact saved in Contacts comes back to. */
export function ContactPicker({ opened, onClose, onPick, slot = 0 }: { opened: boolean; onClose: () => void; onPick: (c: ContactRecord) => void; slot?: number }) {
  const { services, account } = useApp();
  const navigate = useNavigate();
  const [contacts, setContacts] = useState<ContactRecord[] | null>(null);
  // A long list is searched; on a wide screen the field has the focus, to type at once.
  const [query, setQuery] = useState('');
  const phone = useLayout(PHONE);
  const all = contacts ?? [];
  const searchable = all.length > CONTACT_SEARCH_FROM;
  const found = searchable ? searchContacts(all, query) : all;

  useEffect(() => {
    if (!opened || !account) return;
    setContacts(null);
    setQuery('');
    void services.contacts.list(account.id).then(setContacts);
  }, [opened, services, account]);

  return (
    <Sheet opened={opened} onClose={onClose} title="Contacts">
      {searchable && (
        <Stack mb="md">
          <ContactSearch value={query} onChange={setQuery} found={found.length} all={all.length} focused={!phone} />
        </Stack>
      )}
      <Stack gap={0}>
        {contacts && contacts.length === 0 && (
          <Text size="sm" c="dimmed">
            No contacts yet. Save a recipient after you send, or add one in Contacts.
          </Text>
        )}
        {found.map((c) => (
          <UnstyledButton key={c.key} className="vault-row vault-pick" onClick={() => onPick(c)}>
            <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
              <Avatar name={c.name} address={c.address} />
              <div style={{ minWidth: 0 }}>
                <Text size="md" fw={600} className="vault-row-title">
                  <bdi>{c.name}</bdi>
                </Text>
                <Text fz="var(--v-fs-mono)" c="dimmed" ff="monospace">
                  {abbreviateAddress(c.address)}
                </Text>
              </div>
            </Group>
            {/* The kind only when it is not Standard. */}
            {addressKindNote(c.address) && (
              <Text size="xs" c="dimmed">
                {addressKindNote(c.address)}
              </Text>
            )}
          </UnstyledButton>
        ))}
        <UnstyledButton
          c="var(--v-accent-text)"
          fz="sm"
          className="vault-tap-link vault-tap-link-start vault-link-icon vault-pick-manage"
          onClick={() => {
            onClose();
            // In place of the sheet's own history entry, so Back from Contacts returns to Send.
            navigate('/settings/contacts', { replace: true, state: { from: 'send', slot } });
          }}
        >
          <IconUsers size={16} aria-hidden />
          Manage contacts
        </UnstyledButton>
      </Stack>
    </Sheet>
  );
}
