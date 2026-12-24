// Shared vaults (app/shared.ts): NPT that several people hold together, of
// whom some number must agree before it moves. They pass texts to each other
// in any messenger: keys, then the vault's code, then approvals.

import { Button, Paper, Stack, Text, Textarea, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { NAU_PER_COIN, showNau, useApp } from '../app/AppContext';
import { cashCheque, findCheque, type CashStage, type FoundCheque } from '../app/cheques';
import { errorText } from '../app/errorText';
import { RequiresLustrationError, SEND_NOTE_MAX } from '../app/send';
import { changeShared, findCode, readShared, sharedState, usedKeys, withoutVault, type SharedVault } from '../app/shared';
import { trialsOn, TRIAL_NPT } from '../app/vaults';
import { useScreenWakeLock } from '../app/wakeLock';
import type { SharedShown } from '../backend/types';
import { ChoiceField } from '../components/ChoiceField';
import { Scene } from '../components/Scene';
import { Caution, Done, ErrorLine } from '../components/Notice';
import { Sheet } from '../components/Sheet';
import { abbreviateAddress } from '../util/address';
import { decimalsProblem, typedTotalNau } from '../util/amount';
import { useCopied } from '../util/clipboard';

const FEE = '0.3';
const GROUPS = [
  { value: '2/2', name: '2 of 2', note: 'Two people, both must agree' },
  { value: '2/3', name: '2 of 3', note: 'Three people, any two must agree' },
  { value: '3/5', name: '3 of 5', note: 'Five people, any three must agree' },
];

type Change = (how: (all: SharedVault[]) => SharedVault[]) => Promise<void>;
type Open = { is: 'make' } | { is: 'escrow' } | { is: 'key' } | { is: 'read' } | { is: 'vault'; id: string } | { is: 'approval'; text: string };

const payShared = (v: SharedVault) => ({ state: { again: { payments: [{ recipient: v.code, amount: v.amount }], fee: FEE, note: v.label ? `Shared vault: ${v.label}` : 'Shared vault' } } });

const TITLES: Record<Open['is'], string> = { make: 'Make a shared vault', escrow: 'Protected payment', key: 'My key', read: 'Read a text', vault: 'Shared vault', approval: 'Pay from the vault' };

export function Shared() {
  const { services, account, network } = useApp();
  const [all, setAll] = useState<SharedVault[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const id = account?.id;
  const change = useCallback<Change>(
    async (how) => {
      if (id) setAll(await changeShared(services.core, services.accounts.engine, id, how));
    },
    [services, id],
  );
  useEffect(() => {
    if (!id) return;
    let live = true;
    void readShared(services.core, services.accounts.engine, id).then((kept) => live && setAll(kept), () => undefined);
    return () => {
      live = false;
    };
  }, [services, id]);
  const vault = open?.is === 'vault' ? all.find((v) => v.id === open.id) : undefined;
  return (
    <Stack gap="md">
      <UnstyledButton component={Link} to="/" state={{ keepPlace: true }} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        <span className="sr-only">Back to </span>
        Home
      </UnstyledButton>
      <Title order={2}>Shared vaults</Title>
      <Paper>
        <Scene of="shared" />
        <Stack>
          <Text size="sm">NPT that several people hold together: a couple, a club, a company. It moves only when enough of them agree, for example two out of three. Nobody gives their seed phrase to anybody.</Text>
          {!trialsOn(services.settings) && <Caution>Off for now: the rule that guards the money is new, and nobody else has checked it. To try it, turn on Trials with real NPT or Developer networks in Settings, Advanced.</Caution>}
          {trialsOn(services.settings) && network === 'main' && <Caution>A trial with real NPT, 5 at most. Nobody else has checked this rule: with a mistake in it, the money stays locked for good, for you too.</Caution>}
          {trialsOn(services.settings) && (
            <>
              <Button onClick={() => setOpen({ is: 'make' })}>Make a shared vault</Button>
              <Button variant="light" onClick={() => setOpen({ is: 'escrow' })}>
                Pay someone, protected
              </Button>
              <Button variant="light" onClick={() => setOpen({ is: 'key' })}>
                Give my key to join one
              </Button>
              <Button variant="light" onClick={() => setOpen({ is: 'read' })}>
                Someone sent me a text
              </Button>
            </>
          )}
        </Stack>
      </Paper>
      {all.some((v) => !v.hidden) && (
        <Paper>
          <Stack gap="sm">
            <Title order={3}>Your shared vaults</Title>
            {all.filter((v) => !v.hidden)
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((v) => (
                <UnstyledButton key={v.id} className="vault-stats-link-head" onClick={() => setOpen({ is: 'vault', id: v.id })}>
                  <span>
                    <Text span fw={600} display="block">
                      {v.amount} NPT{v.label ? <> · <bdi>{v.label}</bdi></> : ''}
                    </Text>
                    <Text span size="sm" c="dimmed" display="block">
                      {v.goneAt ? 'Paid out' : `${v.need} of ${v.of} must agree`}
                    </Text>
                  </span>
                  <IconChevronRight size={20} aria-hidden />
                </UnstyledButton>
              ))}
          </Stack>
        </Paper>
      )}
      <Sheet opened={open !== null} onClose={() => setOpen(null)} title={open ? TITLES[open.is] : ''}>
        {open?.is === 'make' && <Make key="make" onChange={change} />}
        {open?.is === 'escrow' && <Make key="escrow" escrow onChange={change} />}
        {open?.is === 'key' && <MyKey />}
        {open?.is === 'read' && <Read all={all} onChange={change} onOpen={setOpen} />}
        {vault && <One key={vault.id} vault={vault} onChange={change} onOpen={setOpen} />}
        {open?.is === 'approval' && <Approval key={open.text.length} text={open.text} all={all} onChange={change} />}
      </Sheet>
    </Stack>
  );
}

/** A text to pass on. None of these is worth money by itself. */
function PassOn({ text, said }: { text: string; said: string }) {
  const [copied, copy] = useCopied();
  return (
    <Stack gap="xs">
      <Text ff="monospace" size="sm" c="dimmed" style={{ wordBreak: 'break-all' }}>
        {text.length > 90 ? `${text.slice(0, 60)}…${text.slice(-20)}` : text}
      </Text>
      <Button onClick={() => void copy(text, said)}>{copied ? 'Copied' : 'Copy the text'}</Button>
    </Stack>
  );
}

function MyKey() {
  const { services } = useApp();
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void services.core.sharedKey!().then((k) => live && setKey(k), (e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [services]);
  return (
    <Stack>
      <Text size="sm">Send this to the person who makes the vault. It is new each time, and it is not a secret: nobody can take anything with it.</Text>
      {key && <PassOn text={key} said="Key copied" />}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Stack>
  );
}

/** `escrow`: the same vault, 2 of 3, for a purchase: the buyer pays in, and the seller and a referee hold the other keys. */
function Make({ escrow = false, onChange }: { escrow?: boolean; onChange: Change }) {
  const { services } = useApp();
  const navigate = useNavigate();
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const [group, setGroup] = useState('2/3');
  const [keys, setKeys] = useState<string[]>(['', '', '', '']);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [need, of] = group.split('/').map(Number);
  const make = async () => {
    setError(null);
    const text = amount.trim().replace(',', '.');
    const nau = typedTotalNau([text], NAU_PER_COIN);
    if (!nau) return setError(decimalsProblem(text) ?? 'Enter an amount, for example 5');
    if (services.settings.network === 'main' && nau > TRIAL_NPT * NAU_PER_COIN) return setError('A trial with real NPT holds 5 NPT at most.');
    if (nau < NAU_PER_COIN / 2n) return setError('At least 0.5 NPT: taking it out costs a network fee.');
    const others = keys.slice(0, of - 1).map((k) => findCode(k, 'key'));
    if (others.some((k) => k === null)) return setError('Paste the key of each of the others. They find it under Shared vaults, Give my key.');
    setBusy(true);
    try {
      const mine = await services.core.sharedKey!();
      const { height } = await services.node().tipHeader();
      const code = await services.core.sharedNew!(need, nau.toString(), height, [mine, ...(others as string[])]);
      const vault: SharedVault = { id: crypto.randomUUID(), code, amount: text, need, of, height, label: label.trim() || (escrow ? 'Protected payment' : ''), createdAt: Date.now(), signed: [] };
      // Kept before a coin goes to it: without its code, its money cannot be found.
      await onChange((all) => [...all, vault]);
      navigate('/send', payShared(vault));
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
        {escrow ? (
          <Text size="sm">You buy something. The money waits in a vault of three: you, the seller, and a referee you both trust. When it has arrived, you and the seller approve the payment. If you disagree, the referee decides with one of you.</Text>
        ) : (
          <ChoiceField label="How many must agree" value={group} choices={GROUPS} onChoose={setGroup} />
        )}
        <TextInput label="Amount" inputMode="decimal" autoComplete="off" rightSection={<span className="vault-unit">NPT</span>} rightSectionWidth={52} value={amount} onChange={(e) => setAmount(e.currentTarget.value)} />
        <TextInput label="What for (optional)" description="Only you see this." value={label} maxLength={SEND_NOTE_MAX - 16} onChange={(e) => setLabel(e.currentTarget.value)} />
        {Array.from({ length: of - 1 }, (_, i) => (
          <Textarea
            key={i}
            label={escrow ? (i === 0 ? 'Key of the seller' : 'Key of the referee') : `Key of person ${i + 2}`}
            value={keys[i]}
            rows={2}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setKeys((all) => all.map((k, at) => (at === i ? value : k)));
            }}
          />
        ))}
        <Caution>Make sure each key really comes from that person: ask them out loud. A key slipped in by someone else would count as theirs.</Caution>
        <Text size="sm" c="dimmed">
          You are the first person. Next you review and send it like any payment. Then give the vault's text to the others: without it they cannot find it.
        </Text>
        <Button type="submit" loading={busy}>
          Continue
        </Button>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}

const kept = (shown: SharedShown): SharedVault => ({ id: crypto.randomUUID(), code: shown.vault, amount: showNau(BigInt(shown.amountNau)), need: shown.need, of: shown.of, height: shown.height, label: '', createdAt: Date.now(), signed: [] });

function Read({ all, onChange, onOpen }: { all: SharedVault[]; onChange: Change; onOpen: (open: Open) => void }) {
  const { services } = useApp();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const read = async () => {
    setError(null);
    const approval = findCode(text, 'approve');
    const code = approval ?? findCode(text, 'shared');
    if (!code) return setError(findCode(text, 'key') ? 'This is a member’s key. It is for the person who makes the vault.' : 'There is no text of a shared vault in this.');
    setBusy(true);
    try {
      const shown = await services.core.sharedShow!(code);
      if (shown.network.replace(/-\d+$/, '') !== services.networkName()) throw new Error('This vault is on another network than this wallet.');
      if (shown.mine === null) throw new Error('This wallet is not a member of this vault.');
      let vault = all.find((v) => v.code === shown.vault);
      if (!vault) {
        vault = kept(shown);
        const added = vault;
        await onChange((now) => [...now, added]);
      } else if (vault.hidden) {
        const { id } = vault;
        await onChange((now) => now.map(({ hidden, ...v }) => (hidden && v.id !== id ? { ...v, hidden } : v)));
      }
      onOpen(approval ? { is: 'approval', text: approval } : { is: 'vault', id: vault.id });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Stack>
      <Textarea label="Paste the text here" description="The vault's own text, or a payment to approve." value={text} rows={4} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setText(e.currentTarget.value)} data-autofocus />
      <Button loading={busy} disabled={text.trim() === ''} onClick={() => void read()}>
        Read it
      </Button>
      {error && <ErrorLine>{error}</ErrorLine>}
    </Stack>
  );
}

/** What the chain says of the vault now. */
function useFound(code: string, height: number) {
  const { services } = useApp();
  const [found, setFound] = useState<FoundCheque | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let live = true;
    setFound(null);
    setError(null);
    void findCheque(services.node(), services.core, services.core.vault!(code), height).then((f) => live && setFound(f), (e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [services, code, height, asked]);
  return { found, error, again: () => setAsked((n) => n + 1) };
}

function One({ vault, onChange, onOpen }: { vault: SharedVault; onChange: Change; onOpen: (open: Open) => void }) {
  const { services, history } = useApp();
  const navigate = useNavigate();
  const { found, error: lookError, again } = useFound(vault.code, vault.height);
  const [to, setTo] = useState('');
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paid = sharedState(vault, history);
  const gone = found !== null && found.everPaid && found.totalNau === 0n;
  useEffect(() => {
    if (gone && !vault.goneAt) void onChange((all) => all.map((v) => (v.id === vault.id ? { ...v, goneAt: Date.now() } : v)));
  }, [gone, vault, onChange]);
  const start = async () => {
    setError(null);
    const address = to.trim();
    try {
      if (!(await services.core.isValidAddress(address, services.networkName())) || address.includes(':')) return setError('Enter the address of the person to pay.');
      onOpen({ is: 'approval', text: await services.core.sharedSpend!(vault.code, address, typedTotalNau([FEE], NAU_PER_COIN)!.toString()) });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Stack>
      <Text>
        <b>{vault.amount} NPT</b> · {vault.need} of {vault.of} must agree
      </Text>
      {!found && !lookError && <Text c="dimmed">Looking for the vault…</Text>}
      {found && !found.everPaid && <Text size="sm">{paid === 'unpaid' ? 'Nothing in it yet.' : 'Nothing in it yet: a block has to confirm it first, about ten minutes.'}</Text>}
      {gone && <Text size="sm">It has been paid out.</Text>}
      {found && found.totalNau > 0n && <Text size="sm">The money is there.</Text>}
      {found && !found.everPaid && paid === 'unpaid' && (
        <Button variant="light" onClick={() => navigate('/send', payShared(vault))}>
          Pay into it
        </Button>
      )}
      {!gone && (
        <>
          <Text size="sm">Give this text to every member, once:</Text>
          <PassOn text={vault.code} said="Vault copied" />
        </>
      )}
      {found && found.totalNau > 0n && !paying && (
        <Button variant="default" onClick={() => setPaying(true)}>
          Pay from the vault
        </Button>
      )}
      {paying && (
        <Stack gap="sm">
          <TextInput label="Address to pay" description={`All of it goes there, less a fee of ${FEE} NPT. To take it back yourself, use an address of yours from Receive.`} value={to} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setTo(e.currentTarget.value)} />
          <Button disabled={to.trim() === ''} onClick={() => void start()}>
            Continue
          </Button>
        </Stack>
      )}
      {(gone || (found && !found.everPaid && paid === 'unpaid')) && (
        <Button variant="default" onClick={() => void onChange((all) => withoutVault(all, vault.id)).then(() => onOpen({ is: 'read' }))}>
          Remove from the list
        </Button>
      )}
      {(error ?? lookError) && <ErrorLine>{error ?? lookError}</ErrorLine>}
      {lookError && (
        <Button variant="light" onClick={again}>
          Look again
        </Button>
      )}
    </Stack>
  );
}

const STAGES: Record<CashStage, string> = { building: 'Getting ready…', proving: 'Proving. Keep the app open…', submitting: 'Handing it to the node…' };

/** A payment from a vault: what it is, one's own approval, and once there are enough, the send. */
function Approval({ text: given, all, onChange }: { text: string; all: SharedVault[]; onChange: Change }) {
  const { services, network, sendJob, checkIncoming } = useApp();
  const [text, setText] = useState(given);
  const [shown, setShown] = useState<SharedShown | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<CashStage | 'done' | null>(null);
  const [publicAsked, setPublicAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = stage !== null && stage !== 'done';
  useScreenWakeLock(running);
  useEffect(() => {
    if (!running) return;
    services.accounts.holdIdleLock(true, 'shared');
    return () => services.accounts.holdIdleLock(false, 'shared');
  }, [services, running]);
  useEffect(() => {
    let live = true;
    void services.core.sharedShow!(text).then((s) => live && setShown(s), (e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [services, text]);
  if (stage === 'done') return <Done>Sent. A block confirms it in about ten minutes.</Done>;
  if (!shown) return error ? <ErrorLine>{error}</ErrorLine> : <Text c="dimmed">Checking the approvals…</Text>;
  const to = shown.to ?? '';
  const feeNau = BigInt(shown.feeNau ?? '0');
  const mineIn = shown.mine !== null && shown.signed.includes(shown.mine);
  const missing = shown.need - shown.signed.length;
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      const vault = all.find((v) => v.code === shown.vault);
      if (!vault) throw new Error('Read the vault’s own text first.');
      // Written down before the signature exists: a one-time key must never sign twice.
      const payment = `${to}|${shown.feeNau}`;
      const { used, before } = usedKeys(all, vault, payment);
      const one = before ?? (await services.core.sharedChoose!(text, used));
      if (before === null) await onChange((now) => now.map((v) => (v.id === vault.id ? { ...v, signed: [...v.signed, `${one}|${payment}`] } : v)));
      setText(await services.core.sharedApprove!(text, one));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setError(null);
    setStage('building');
    try {
      const guest = services.core.vault!(text);
      const found = await findCheque(services.node(), services.core, guest, shown.height);
      if (found.coins.length === 0) throw new Error(found.everPaid ? 'This vault has already been paid out.' : 'Nothing in this vault yet.');
      // Paid twice by mistake, a vault holds two coins: an approval moves one.
      const coin = { ...found, coins: found.coins.slice(0, 1), totalNau: BigInt(found.coins[0].amount_nau) };
      await cashCheque({ node: services.node(), core: services.core, prover: services.prover, network: services.networkName(), mock: network === 'regtest' }, guest, coin, to, feeNau, setStage, publicAsked);
      setStage('done');
      void checkIncoming().catch(() => undefined);
    } catch (e) {
      setStage(null);
      if (e instanceof RequiresLustrationError) return setPublicAsked(true);
      setError(errorText(e));
    }
  };
  return (
    <Stack>
      <Text>
        Pay <b>{showNau(BigInt(shown.amountNau) - feeNau)} NPT</b> to <b>{abbreviateAddress(to)}</b>
      </Text>
      <Text size="sm" c="dimmed">
        Network fee {showNau(feeNau)} NPT. Approved by {shown.signed.length} of the {shown.need} needed.
      </Text>
      {!mineIn && missing > 0 && (
        <>
          <Caution>Check the address with the person who asks, out loud. Your approval cannot be taken back.</Caution>
          <Button loading={busy} onClick={() => void approve()}>
            Approve this payment
          </Button>
        </>
      )}
      {mineIn && missing > 0 && (
        <>
          <Done>You approved it.</Done>
          <Text size="sm">Now send this text to another member, who reads it under Shared vaults, Someone sent me a text:</Text>
          <PassOn text={text} said="Approval copied" />
        </>
      )}
      {missing <= 0 && (
        <>
          <Text size="sm">Enough people agree. Any of them can send it now.</Text>
          {publicAsked && !running && <Caution>The network asks for this coin to be made public: anyone could read its amount. Press again to go on.</Caution>}
          <Button loading={running} disabled={Boolean(sendJob && !sendJob.done)} onClick={() => void send()}>
            {publicAsked ? 'Send it anyway' : 'Send it'}
          </Button>
          {running && (
            <Text size="sm" c="dimmed" role="status">
              {STAGES[stage as CashStage]}
            </Text>
          )}
        </>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Stack>
  );
}
