// .npt names (app/names.ts): take one for an address of one's own, so that
// people can pay "alice.npt" instead of thousands of characters.

import { Button, Paper, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useApp } from '../app/AppContext';
import { addressKey, readGiven } from '../app/addressLabels';
import { errorText } from '../app/errorText';
import { cleanName, lookUpName, nameClaim, readNameClaim } from '../app/names';
import type { NameClaim, ScanSettings } from '../backend/types';
import { Caution, ErrorLine } from '../components/Notice';
import { abbreviateAddress } from '../util/address';

/** What goes to oneself along with the claim. */
const TO_SELF = '0.1';

export function Names() {
  const { services, account, history } = useApp();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ name: string; claim: NameClaim | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = history.flatMap((h) =>
    h.kind !== 'sent' || (h.status !== 'confirmed' && h.status !== 'pending') ? [] : (h.payments?.map((p) => p.recipient) ?? [h.recipient ?? '']).flatMap((r) => (readNameClaim(r) ? [{ name: readNameClaim(r)!.name, waiting: h.status === 'pending' }] : [])),
  );
  const look = async () => {
    const name = cleanName(text);
    setFound(null);
    if (!name) return setError('A name has 3 to 32 letters from a to z, digits or hyphens.');
    setError(null);
    setBusy(true);
    try {
      setFound({ name, claim: await lookUpName(services.node(), services.core, name, services.networkName()) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const take = async (name: string) => {
    if (!account) return;
    setBusy(true);
    try {
      // An address nobody has yet: the name makes it public.
      const scan = (await services.core.storeRead?.(account.id, 'scan')) as ScanSettings[] | undefined;
      const given = await readGiven(services.core, services.accounts.engine, account.id).catch(() => new Set<string>());
      let index = scan?.[0]?.nextKeyIndices.generation ?? 0;
      while (given.has(addressKey('generation', index))) index += 1;
      const address = await services.core.address('generation', index);
      navigate('/send', { state: { again: { payments: [{ recipient: nameClaim(name, address), amount: TO_SELF }], fee: '0.3', note: `The name ${name}.npt` } } });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Stack gap="md">
      <UnstyledButton component={Link} to="/" state={{ keepPlace: true }} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        <span className="sr-only">Back to </span>
        Home
      </UnstyledButton>
      <Title order={2}>Names</Title>
      <Paper>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void look();
          }}
        >
          <Stack>
            <Text size="sm">A name is written on the chain for good, and the first to take it keeps it. To pay someone by name, type it in Send as the recipient.</Text>
            <TextInput
              label="Name"
              value={text}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              rightSection={<span className="vault-unit">.npt</span>}
              rightSectionWidth={52}
              onChange={(e) => {
                setText(e.currentTarget.value);
                setFound(null);
                setError(null);
              }}
            />
            <Button type="submit" variant={found ? 'light' : 'filled'} loading={busy && !found} disabled={text.trim() === ''}>
              Look it up
            </Button>
            {error && <ErrorLine>{error}</ErrorLine>}
            {found?.claim && (
              <Text role="status">
                <b>{found.name}.npt</b> is taken. It leads to {abbreviateAddress(found.claim.address)}.
              </Text>
            )}
            {found && !found.claim && (
              <>
                <Text role="status">
                  <b>{found.name}.npt</b> is free.
                </Text>
                <Caution>Everyone can see a name and how many payments its address gets, though not the amounts. It cannot be changed or deleted later. Only Abyss reads these names for now.</Caution>
                <Button loading={busy} onClick={() => void take(found.name)}>
                  Take this name
                </Button>
                <Text size="sm" c="dimmed">
                  You send {TO_SELF} NPT to yourself with the name attached, and pay the network fee.
                </Text>
              </>
            )}
          </Stack>
        </form>
      </Paper>
      {mine.length > 0 && (
        <Paper>
          <Stack gap="sm">
            <Title order={3}>Yours</Title>
            {mine.map((m) => (
              <Text key={m.name}>
                <b>{m.name}.npt</b>
                {m.waiting ? <> · waiting for a block</> : ''}
              </Text>
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
