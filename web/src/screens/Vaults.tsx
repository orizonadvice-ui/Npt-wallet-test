// Vaults with an heir (app/vaults.ts): NPT set aside that the owner can take
// back whenever they like, and that a chosen person can take from a date on.

import { Button, Group, Paper, Stack, Text, Textarea, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { NAU_PER_COIN, showNau, useApp } from '../app/AppContext';
import { findCheque, type ChequeState } from '../app/cheques';
import { errorText } from '../app/errorText';
import { SEND_NOTE_MAX } from '../app/send';
import { changeVaults, readVaultCode, readVaults, trialsOn, TRIAL_NPT, vaultState, type Vault, type VaultCode } from '../app/vaults';
import { Scene } from '../components/Scene';
import { Caution, ErrorLine } from '../components/Notice';
import { QrScanner } from '../components/QrScanner';
import { Sheet } from '../components/Sheet';
import { decimalsProblem, typedTotalNau } from '../util/amount';
import { formatDate } from '../util/time';
import { CodeCard, TakeOut } from './Cheques';

const STATES: Record<ChequeState, string> = { unpaid: 'Not paid for yet', waiting: 'Waiting for a block', open: 'Closed', gone: 'Opened' };
const DAY = 86_400_000;

type Change = (how: (all: Vault[]) => Vault[]) => Promise<void>;

/** The day a date field holds, at its start on this device, or null. */
function dayOf(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const at = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
  return Number.isFinite(at) ? at : null;
}

const dayText = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const payVault = (vault: Vault) => ({ state: { again: { payments: [{ recipient: vault.code, amount: vault.amount }], fee: '0.3', note: vault.label ? `Vault for ${vault.label}` : 'Vault' } } });

export function Vaults() {
  const { services, account, history, network } = useApp();
  const [vaults, setVaults] = useState<Vault[] | null>(null);
  const [sheet, setSheet] = useState<'make' | 'open' | Vault | null>(null);
  const id = account?.id;
  const change = useCallback<Change>(
    async (how) => {
      if (id) setVaults(await changeVaults(services.core, services.accounts.engine, id, how));
    },
    [services, id],
  );
  useEffect(() => {
    if (!id) return;
    let live = true;
    void readVaults(services.core, services.accounts.engine, id).then((all) => live && setVaults(all), () => live && setVaults([]));
    return () => {
      live = false;
    };
  }, [services, id]);
  const shown = typeof sheet === 'object' ? sheet : null;
  const on = trialsOn(services.settings);
  return (
    <Stack gap="md">
      <UnstyledButton component={Link} to="/" state={{ keepPlace: true }} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        <span className="sr-only">Back to </span>
        Home
      </UnstyledButton>
      <Title order={2}>Vaults with an heir</Title>
      <Paper>
        <Scene of="heir" />
        <Stack>
          <Text size="sm">Set NPT aside for someone. You can take it back whenever you like. From the date you choose, they can take it with the code you gave them. The network itself applies this rule: no company, no notary.</Text>
          {!on && <Caution>Off for now: the rule that guards the money is new, and nobody else has checked it. To try it, turn on Trials with real NPT or Developer networks in Settings, Advanced.</Caution>}
          {trialsOn(services.settings) && network === 'main' && <Caution>A trial with real NPT, 5 at most. Nobody else has checked this rule: with a mistake in it, the money stays locked for good, for you too.</Caution>}
          {on && (
            <Group grow>
              <Button onClick={() => setSheet('make')}>Make a vault</Button>
              <Button variant="light" onClick={() => setSheet('open')}>
                I am the heir
              </Button>
            </Group>
          )}
        </Stack>
      </Paper>
      {vaults && vaults.length > 0 && (
        <Paper>
          <Stack gap="sm">
            <Title order={3}>Made here</Title>
            {[...vaults]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((v) => (
                <UnstyledButton key={v.id} className="vault-stats-link-head" onClick={() => setSheet(v)}>
                  <span>
                    <Text span fw={600} display="block">
                      {v.amount} NPT{v.label ? <> for <bdi>{v.label}</bdi></> : ''}
                    </Text>
                    <Text span size="sm" c="dimmed" display="block">
                      {STATES[vaultState(v, history)]} · {v.dateMs > Date.now() ? 'theirs from' : 'theirs since'} {formatDate(v.dateMs)}
                    </Text>
                  </span>
                  <IconChevronRight size={20} aria-hidden />
                </UnstyledButton>
              ))}
          </Stack>
        </Paper>
      )}
      <Sheet opened={sheet === 'make'} onClose={() => setSheet(null)} title="Make a vault">
        {sheet === 'make' && <MakeVault onChange={change} />}
      </Sheet>
      <Sheet opened={sheet === 'open'} onClose={() => setSheet(null)} title="Open a vault">
        {sheet === 'open' && <OpenVault />}
      </Sheet>
      <Sheet opened={shown !== null} onClose={() => setSheet(null)} title={shown ? `${shown.amount} NPT vault` : ''}>
        {shown && <OwnVault key={shown.id} vault={vaults?.find((v) => v.id === shown.id) ?? shown} onChange={change} onClose={() => setSheet(null)} />}
      </Sheet>
    </Stack>
  );
}

function MakeVault({ onChange }: { onChange: Change }) {
  const { services } = useApp();
  const navigate = useNavigate();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => dayText(Date.now() + 365 * DAY));
  const [label, setLabel] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const text = amount.trim().replace(',', '.');
    const nau = typedTotalNau([text], NAU_PER_COIN);
    const at = dayOf(date);
    if (!nau) return setAmountError(decimalsProblem(text) ?? 'Enter an amount, for example 5');
    if (services.settings.network === 'main' && nau > TRIAL_NPT * NAU_PER_COIN) return setAmountError('A trial with real NPT holds 5 NPT at most.');
    if (nau < NAU_PER_COIN / 2n) return setAmountError('At least 0.5 NPT: taking it out costs a network fee.');
    if (at === null || at <= Date.now()) return setDateError('Choose a day after today.');
    setBusy(true);
    setError(null);
    try {
      if (!services.core.vaultNew) throw new Error('This device cannot make vaults.');
      const { height } = await services.node().tipHeader();
      const made = await services.core.vaultNew(at, nau.toString(), height);
      const vault: Vault = { id: crypto.randomUUID(), code: made.vault, heirCode: made.heir, amount: text, dateMs: at, label: label.trim(), createdAt: Date.now(), height };
      // Kept before a coin goes to it: without its code, money in a vault cannot be found.
      await onChange((all) => [...all, vault]);
      navigate('/send', payVault(vault));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <Stack>
        <TextInput
          label="Amount"
          inputMode="decimal"
          autoComplete="off"
          rightSection={<span className="vault-unit">NPT</span>}
          rightSectionWidth={52}
          value={amount}
          error={amountError}
          errorProps={{ role: 'alert' }}
          onChange={(e) => {
            setAmount(e.currentTarget.value);
            setAmountError(null);
          }}
          data-autofocus
        />
        <TextInput
          type="date"
          label="Theirs from"
          description="Before this day only you can take it out. After it, both of you can. To push the day back, take the money out and make a new vault."
          value={date}
          min={dayText(Date.now() + DAY)}
          error={dateError}
          errorProps={{ role: 'alert' }}
          onChange={(e) => {
            setDate(e.currentTarget.value);
            setDateError(null);
          }}
        />
        <TextInput label="Your heir (optional)" description="Only you see this." value={label} maxLength={SEND_NOTE_MAX - 12} onChange={(e) => setLabel(e.currentTarget.value)} />
        <Text size="sm" c="dimmed">
          Next you review and send it like any payment. Then the code for your heir is here. Save a new backup file afterwards: your seed phrase alone does not find a vault.
        </Text>
        <Button type="submit" loading={busy}>
          Continue
        </Button>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}

function OwnVault({ vault, onChange, onClose }: { vault: Vault; onChange: Change; onClose: () => void }) {
  const { services, history } = useApp();
  const navigate = useNavigate();
  const state = vaultState(vault, history);
  const [back, setBack] = useState(false);
  const [code, setCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gone = () => onChange((all) => all.map((v) => (v.id === vault.id ? { ...v, goneAt: Date.now() } : v)));
  // As for a cheque: the chain is asked before a vault is paid again or thrown away.
  const unlessPaid = async (then: () => void | Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      const found = await findCheque(services.node(), services.core, services.core.vault!(vault.code), vault.height);
      if (found.totalNau > 0n) setBack(true);
      else if (found.everPaid) await gone();
      else await then();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    await onChange((all) => all.filter((v) => v.id !== vault.id));
    onClose();
  };
  if (back) return <TakeOut kind="vault" id={vault.code} open={() => services.core.vault!(vault.code)} height={vault.height} own onGone={gone} />;
  if (code) {
    return (
      <CodeCard text={vault.heirCode} alt="The heir's code as a QR code" said="Code copied">
        <Text size="sm">Print it or write it down for your heir. From {formatDate(vault.dateMs)} on they open Abyss, choose Vaults with an heir, then I am the heir, and scan it.</Text>
        <Caution>Whoever holds this code can take the money from that day on. Before it, the code opens nothing.</Caution>
      </CodeCard>
    );
  }
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        {STATES[state]} · {vault.dateMs > Date.now() ? 'theirs from' : 'theirs since'} {formatDate(vault.dateMs)}
        {vault.label ? <> · for <bdi>{vault.label}</bdi></> : ''}
      </Text>
      {(state === 'open' || state === 'waiting') && <Button onClick={() => setCode(true)}>Show the code for my heir</Button>}
      {state === 'open' && (
        <Button variant="default" onClick={() => setBack(true)}>
          See if it is still there, or take it back
        </Button>
      )}
      {state === 'unpaid' && (
        <Group grow>
          <Button variant="default" disabled={busy} onClick={() => void unlessPaid(remove)}>
            Delete
          </Button>
          <Button loading={busy} onClick={() => void unlessPaid(() => navigate('/send', payVault(vault)))}>
            Pay into it
          </Button>
        </Group>
      )}
      {state === 'gone' && (
        <Button variant="default" onClick={() => void remove()}>
          Remove from the list
        </Button>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Stack>
  );
}

/** The heir's side: the code, what the vault holds, and from its day on the money. */
function OpenVault() {
  const { services } = useApp();
  const [text, setText] = useState('');
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState<VaultCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const take = async (given: string) => {
    setError(null);
    const read = readVaultCode(given);
    if (!read) return setError('This is not the code of a vault.');
    if (read.kind === 'vault') return setError('This code only pays into the vault. Ask for the code made for the heir.');
    if (read.network.replace(/-\d+$/, '') !== services.networkName()) return setError('This vault is on another network than this wallet.');
    try {
      // The core reads it in full, and says so when a letter is wrong.
      await services.core.vault!(read.text).announcementFlags({ generation: 0, ec_hybrid: 0, viewing: 0 });
      setCode(read);
    } catch {
      setError('This code is damaged or cut short. Check it against the paper.');
    }
  };
  if (code) {
    const early = code.dateMs > Date.now();
    return (
      <Stack>
        <Text>
          A vault of <b>{showNau(BigInt(code.amountNau))} NPT</b>, yours {early ? 'from' : 'since'} <b>{formatDate(code.dateMs)}</b>.
        </Text>
        <TakeOut kind="vault" id={code.text} open={() => services.core.vault!(code.text)} height={code.height} blocked={early ? 'The network refuses to open it before that day. Keep the code safe until then.' : null} />
      </Stack>
    );
  }
  return (
    <Stack>
      <Text size="sm">Scan or paste the code you were given.</Text>
      <Button variant="light" onClick={() => setScanning(true)}>
        Scan the code
      </Button>
      <Textarea label="Or paste it" value={text} autosize minRows={3} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setText(e.currentTarget.value)} />
      <Button disabled={text.trim() === ''} onClick={() => void take(text)}>
        Look it up
      </Button>
      {error && <ErrorLine>{error}</ErrorLine>}
      <QrScanner
        opened={scanning}
        onClose={() => setScanning(false)}
        onResult={(given) => {
          setScanning(false);
          void take(given);
        }}
      />
    </Stack>
  );
}
