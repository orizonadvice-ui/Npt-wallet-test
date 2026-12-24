// .npt names (app/names.ts): take one for an address of one's own, so that
// people can pay "alice.npt" instead of thousands of characters.

import { Button, Paper, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useApp } from '../app/AppContext';
import { addressKey, readGiven } from '../app/addressLabels';
import { errorText } from '../app/errorText';
import { cleanName, lookUpName, nameClaim, readNameClaim } from '../app/names';
import type { NameClaim, ScanSettings } from '../backend/types';
import { trialsOn } from '../app/vaults';
import { Scene } from '../components/Scene';
import { Caution, ErrorLine } from '../components/Notice';
import { abbreviateAddress } from '../util/address';

/** What goes to oneself along with the claim. */
const TO_SELF = '0.1';

export function Names() {
  const { services, account, history, network } = useApp();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ name: string; claim: NameClaim | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = history.flatMap((h) =>
    h.kind !== 'sent' || (h.status !== 'confirmed' && h.status !== 'pending') ? [] : (h.payments?.map((p) => p.recipient) ?? [h.recipient ?? '']).flatMap((r) => (readNameClaim(r) ? [{ ...readNameClaim(r)!, waiting: h.status === 'pending' }] : [])),
  );
  // A claim that is in a block may still have come second: the chain says whose the name is.
  const [owned, setOwned] = useState<Record<string, boolean | null>>({});
  const settled = mine.filter((m) => !m.waiting).map((m) => `${m.name}|${m.address}`).join(' ');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const each of settled.split(' ').filter(Boolean)) {
        const [name, address] = each.split('|');
        const claim = await lookUpName(services.node(), services.core, name, services.networkName()).catch(() => null);
        if (!live) return;
        setOwned((now) => ({ ...now, [each]: claim && claim.address === address }));
      }
    })();
    return () => {
      live = false;
    };
  }, [services, settled]);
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
        <Scene of="name" />
        {!trialsOn(services.settings) && <Caution>Off for now: one node could still lie about whose a name is. To try it, turn on Trials with real NPT or Developer networks in Settings, Advanced.</Caution>}
        {trialsOn(services.settings) && network === 'main' && <Caution>A trial with real NPT. One node could lie about whose a name is: check the address with the person before you pay.</Caution>}
        {trialsOn(services.settings) && <form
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
        </form>}
      </Paper>
      {mine.length > 0 && (
        <Paper>
          <Stack gap="sm">
            <Title order={3}>Names you asked for</Title>
            {mine.map((m) => (
              <div key={`${m.name}|${m.address}`}>
                <Text>
                  <b>{m.name}.npt</b>
                </Text>
                {m.waiting ? (
                  <Text size="sm">Waiting for a block. Do not give the name to anyone yet.</Text>
                ) : owned[`${m.name}|${m.address}`] === undefined ? (
                  <Text size="sm">Checking whose it is…</Text>
                ) : owned[`${m.name}|${m.address}`] === null ? (
                  <Text size="sm">The node did not say whose it is. Do not give the name to anyone before it does.</Text>
                ) : owned[`${m.name}|${m.address}`] ? (
                  <Text size="sm">It is yours.</Text>
                ) : (
                  <Caution>Somebody else was first. Payments to this name go to them: do not give it to anyone.</Caution>
                )}
              </div>
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
