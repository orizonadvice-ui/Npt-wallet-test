// A search above a list of contacts, offered once the list is long
// (CONTACT_SEARCH_FROM): the field History's search uses, narrowing the
// rows under it by a part of a name or of an address.

import { ActionIcon, Text, TextInput } from '@mantine/core';
import { IconSearch, IconX } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';

/** `found` of `all` contacts match; `focused` takes the focus when a sheet opens with it. */
export function ContactSearch({ value, onChange, found, all, focused = false }: { value: string; onChange: (value: string) => void; found: number; all: number; focused?: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  // The contacts are read after the sheet has opened, so the sheet's own first focus comes too early for this field.
  useEffect(() => {
    if (focused) field.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const narrowed = value.trim() !== '';
  return (
    <div>
      <TextInput
        ref={field}
        aria-label="Search contacts"
        placeholder="Name or address"
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        data-autofocus={focused || undefined}
        leftSection={<IconSearch size={16} />}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        rightSection={
          narrowed ? (
            <ActionIcon
              variant="subtle"
              size="lg"
              className="vault-tap"
              aria-label="Clear search"
              onClick={() => {
                onChange('');
                field.current?.focus();
              }}
            >
              <IconX size={18} />
            </ActionIcon>
          ) : undefined
        }
      />
      {/* Always there, so the count is announced as it changes. */}
      <div className="sr-only" role="status">
        {narrowed ? (found === 0 ? 'No contacts found.' : `${found} of ${all} contacts.`) : ''}
      </div>
      {narrowed && found === 0 && (
        <Text size="sm" c="dimmed" mt="sm">
          No contact has this in its name or address.
        </Text>
      )}
    </div>
  );
}
