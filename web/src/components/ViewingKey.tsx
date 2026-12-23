// What another wallet needs to watch one of this wallet's addresses: its
// viewing key and, to see its coins spent, its receiver preimage. Asked for
// with the password each time, as the seed phrase is, and gone once the
// sheet closes. Change goes to keys of its own, so what is watched is the
// one address, never the wallet.

import { Button, Group, Stack, Text } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import type { KeyKind, WatchAccess } from '../backend/types';
import { WrongPasswordError } from '../storage/envelope';
import { useCopied } from '../util/clipboard';
import { Caution } from './Notice';
import { PasswordField } from './PasswordField';
import { Sheet } from './Sheet';

/** The address type a watch-only wallet asks for, by the protocol's own names. */
const WATCH_TYPE: Record<KeyKind, string> = {
  generation: 'Generation',
  ec_hybrid: 'EC hybrid',
  viewing: 'Viewing address',
};

/** One of the two texts: what it is, what it gives away, the text in full, and Copy. */
function KeyText({ name, note, text, primary }: { name: string; note: string; text: string; primary?: boolean }) {
  const [copied, copy] = useCopied({ secret: true });
  return (
    <Stack gap={6}>
      <div>
        <Text size="sm" fw={600}>
          {name}
        </Text>
        <Text size="sm" c="dimmed">
          {note}
        </Text>
      </div>
      <div className="vault-address-box vault-key-box">
        <span className="vault-address-text">{text}</span>
      </div>
      <Button
        variant={primary ? 'filled' : 'light'}
        className={copied ? 'vault-copied' : undefined}
        leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
        onClick={() => void copy(text, `${name} copied`)}
        aria-label={copied ? `${name} copied` : `Copy the ${name.toLowerCase()}`}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </Stack>
  );
}

/**
 * `of` is the address asked about, or null while the sheet is closed;
 * `title` names it ("Standard main address"). `onShown` is told once its
 * keys are on the screen: from then on the address counts as given out.
 */
export function ViewingKeySheet({ of, title, onShown, onClose }: { of: { kind: KeyKind; index: number } | null; title: string; onShown: () => void; onClose: () => void }) {
  const { services, account } = useApp();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState<WatchAccess | null>(null);
  const opened = of !== null;
  // Nothing of one visit is left for the next.
  useEffect(() => {
    if (opened) return;
    setPassword('');
    setError(null);
    setAccess(null);
  }, [opened]);

  const show = async () => {
    if (!account || !of) return;
    setBusy(true);
    setError(null);
    try {
      setAccess(await services.accounts.watchAccess(account.id, password, of.kind, of.index));
      onShown();
    } catch (e) {
      setError(e instanceof WrongPasswordError ? 'Wrong password. Try again.' : errorText(e));
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  const own = of?.kind === 'viewing';
  return (
    <Sheet opened={opened} onClose={onClose} title="Viewing key">
      {of && !access && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void show();
          }}
        >
          <Stack>
            <Text size="sm">
              <Text span fw={600} display="block">
                {title}
              </Text>
              To watch this address from another wallet. Whoever has an address's viewing key can see every payment made to it, for good. It can never spend.
            </Text>
            <PasswordField label="Password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} error={error} errorProps={{ role: 'alert' }} autoComplete="current-password" data-autofocus />
            <Group grow>
              <Button variant="default" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} disabled={password === ''}>
                Show
              </Button>
            </Group>
          </Stack>
        </form>
      )}
      {of && access && (
        <Stack>
          <Caution title={title}>Give these only to a wallet of your own, or to someone who may watch this address.</Caution>
          <KeyText
            primary
            name="Viewing key"
            note={`${own ? 'A View-only address is its own viewing key.' : 'Shows every payment made to this address.'} Its type, where the other wallet asks for one: ${WATCH_TYPE[of.kind]}.`}
            text={access.viewingKey}
          />
          <KeyText name="Receiver preimage" note="Optional. With it, the other wallet also sees when the coins paid to this address are spent, and so this address's balance, not the whole wallet's." text={access.receiverPreimage} />
          <Button variant="default" onClick={onClose}>
            Done
          </Button>
        </Stack>
      )}
    </Sheet>
  );
}
