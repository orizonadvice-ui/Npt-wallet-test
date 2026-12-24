// NPT cheques: money sent by a code, to someone who may not have a wallet
// yet (app/cheques.ts). Make one, cash one, and see or take back one's own.

import { Button, Group, Paper, Stack, Text, Textarea, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { NAU_PER_COIN, showNau, useApp } from '../app/AppContext';
import { cashCheque, changeCheques, ChequeUnconfirmedError, chequeState, chequeText, findCheque, readCheque, readCheques, type CashStage, type Cheque, type ChequeCode, type ChequeState, type FoundCheque, type Guest } from '../app/cheques';
import { errorText } from '../app/errorText';
import { useSecureScreen } from '../app/secureScreen';
import { RequiresLustrationError, SEND_NOTE_MAX } from '../app/send';
import { useScreenWakeLock } from '../app/wakeLock';
import { ChoiceField } from '../components/ChoiceField';
import { Banknote, Scene } from '../components/Scene';
import { Caution, Done, ErrorLine } from '../components/Notice';
import { QrScanner } from '../components/QrScanner';
import { Sheet } from '../components/Sheet';
import { paymentUri } from '../util/address';
import { decimalsProblem, typedTotalNau } from '../util/amount';
import { useCopied } from '../util/clipboard';
import { networkLabel } from '../util/network';
import { formatDate } from '../util/time';

const FEES = [
  { value: '0.1', name: 'Low' },
  { value: '0.3', name: 'Medium' },
  { value: '0.5', name: 'High' },
];
const STATES: Record<ChequeState, string> = { unpaid: 'Not paid for yet', waiting: 'Waiting for a block', open: 'Ready to give', gone: 'Cashed or taken back' };
const STAGES: Record<CashStage, string> = { building: 'Getting ready…', proving: 'Proving. Keep the app open…', submitting: 'Handing it to the node…' };

export function Cheques() {
  const { services, account } = useApp();
  const [cheques, setCheques] = useState<Cheque[] | null>(null);
  // Home's buttons open a sheet at once.
  const asked = (useLocation().state as { open?: unknown } | null)?.open;
  const [sheet, setSheet] = useState<'make' | 'cash' | Cheque | null>(asked === 'make' || asked === 'cash' ? asked : null);
  const { history } = useApp();
  const id = account?.id;
  const change = useCallback(
    async (how: (all: Cheque[]) => Cheque[]) => {
      if (id) setCheques(await changeCheques(services.core, services.accounts.engine, id, how));
    },
    [services, id],
  );
  useEffect(() => {
    if (!id) return;
    let live = true;
    void readCheques(services.core, services.accounts.engine, id).then((all) => live && setCheques(all), () => live && setCheques([]));
    return () => {
      live = false;
    };
  }, [services, id]);
  const shown = typeof sheet === 'object' ? sheet : null;
  return (
    <Stack gap="md">
      <UnstyledButton component={Link} to="/" state={{ keepPlace: true }} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        <span className="sr-only">Back to </span>
        Home
      </UnstyledButton>
      <Title order={2}>Cheques</Title>
      <Paper>
        <Scene of="cheque" />
        <Stack>
          <Text size="sm">Send NPT by a code, even to someone without a wallet. Whoever has the code can take the money, like a banknote: use small amounts.</Text>
          <Group grow>
            <Button onClick={() => setSheet('make')}>Make a cheque</Button>
            <Button variant="light" onClick={() => setSheet('cash')}>
              Cash a cheque
            </Button>
          </Group>
        </Stack>
      </Paper>
      {cheques && cheques.length > 0 && (
        <Paper>
          <Stack gap="sm">
            <Title order={3}>Made here</Title>
            {[...cheques]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((c) => (
                <UnstyledButton key={c.id} className="vault-stats-link-head" onClick={() => setSheet(c)}>
                  <span>
                    <Text span fw={600} display="block">
                      {c.amount} NPT{c.label ? <> for <bdi>{c.label}</bdi></> : ''}
                    </Text>
                    <Text span size="sm" c="dimmed" display="block">
                      {STATES[chequeState(c, history)]} · {formatDate(c.createdAt)}
                    </Text>
                  </span>
                  <IconChevronRight size={20} aria-hidden />
                </UnstyledButton>
              ))}
          </Stack>
        </Paper>
      )}
      <Sheet opened={sheet === 'make'} onClose={() => setSheet(null)} title="Make a cheque">
        {sheet === 'make' && <MakeCheque onChange={change} />}
      </Sheet>
      <Sheet opened={sheet === 'cash'} onClose={() => setSheet(null)} title="Cash a cheque">
        {sheet === 'cash' && <CashAny />}
      </Sheet>
      <Sheet opened={shown !== null} onClose={() => setSheet(null)} title={shown ? `${shown.amount} NPT cheque` : ''}>
        {shown && <OwnCheque key={shown.id} cheque={cheques?.find((c) => c.id === shown.id) ?? shown} onChange={change} onClose={() => setSheet(null)} />}
      </Sheet>
    </Stack>
  );
}

function MakeCheque({ onChange }: { onChange: (how: (all: Cheque[]) => Cheque[]) => Promise<void> }) {
  const { services, network } = useApp();
  const navigate = useNavigate();
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const text = amount.trim().replace(',', '.');
    const nau = typedTotalNau([text], NAU_PER_COIN);
    if (!nau) return setAmountError(decimalsProblem(text) ?? 'Enter an amount, for example 5');
    if (nau < NAU_PER_COIN / 2n) return setAmountError('At least 0.5 NPT: cashing it costs a network fee.');
    setBusy(true);
    setError(null);
    try {
      if (!services.core.guest) throw new Error('This device cannot make cheques.');
      const words = await services.core.generatePhrase();
      const address = await services.core.guest(words, services.networkName()).address();
      const { height } = await services.node().tipHeader();
      // Kept before a coin goes to it: a cheque nobody kept is money lost.
      await onChange((all) => [...all, { id: crypto.randomUUID(), network, height, words, address, amount: text, label: label.trim(), createdAt: Date.now() }]);
      navigate('/send', { state: { link: paymentUri(address, text, label.trim() ? `Cheque for ${label.trim()}` : 'Cheque') } });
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
          description="The fee for cashing it comes out of this."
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
        <TextInput label="Who for (optional)" description="Only you see this." value={label} maxLength={SEND_NOTE_MAX - 12} onChange={(e) => setLabel(e.currentTarget.value)} />
        <Text size="sm" c="dimmed">
          Next you review and send it like any payment. Then the code is here, under Cheques, ready to give once a block has it. Save a new backup file afterwards: your seed phrase does not bring back a cheque that nobody has cashed.
        </Text>
        <Button type="submit" loading={busy}>
          Continue
        </Button>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}

/** One of this wallet's cheques: its code, and the way to take the money back. */
function OwnCheque({ cheque, onChange, onClose }: { cheque: Cheque; onChange: (how: (all: Cheque[]) => Cheque[]) => Promise<void>; onClose: () => void }) {
  const { services, history } = useApp();
  const navigate = useNavigate();
  const state = chequeState(cheque, history);
  const [back, setBack] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const gone = () => onChange((all) => all.map((c) => (c.id === cheque.id ? { ...c, goneAt: Date.now() } : c)));
  // After a restore History may not say what paid into it: the chain is asked before it is paid again or thrown away.
  const unlessPaid = async (then: () => void | Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      const found = await findCheque(services.node(), services.core, services.core.guest!(cheque.words, services.networkName()), cheque.height);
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
    await onChange((all) => all.filter((c) => c.id !== cheque.id));
    onClose();
  };
  if (back) return <CashOne code={cheque} own onGone={gone} />;
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        {STATES[state]} · made {formatDate(cheque.createdAt)}
        {cheque.label ? <> for <bdi>{cheque.label}</bdi></> : ''}
      </Text>
      {state !== 'gone' && <Banknote amount={cheque.amount} />}
      {(state === 'open' || state === 'waiting') && <ChequeCard code={cheque} waiting={state === 'waiting'} />}
      {state === 'open' && (
        <Button variant="default" onClick={() => setBack(true)}>
          See if it was cashed, or take it back
        </Button>
      )}
      {state === 'unpaid' && (
        <Group grow>
          <Button variant="default" disabled={busy} onClick={() => void unlessPaid(remove)}>
            Delete
          </Button>
          <Button loading={busy} onClick={() => void unlessPaid(() => navigate('/send', { state: { link: paymentUri(cheque.address, cheque.amount, cheque.label ? `Cheque for ${cheque.label}` : 'Cheque') } }))}>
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

/** A code worth money, as a QR code and to copy: kept out of screenshots. */
export function CodeCard({ text, alt, said, children }: { text: string; alt: string; said: string; children: ReactNode }) {
  useSecureScreen();
  const [qr, setQr] = useState('');
  const [copied, copy] = useCopied({ secret: true });
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(text, { type: 'image/png', width: 800, margin: 2, errorCorrectionLevel: 'M' }).then((url) => live && setQr(url), () => undefined);
    return () => {
      live = false;
    };
  }, [text]);
  return (
    <Stack gap="sm">
      {qr && <img src={qr} alt={alt} className="vault-part-qr" />}
      {children}
      <Button variant="light" onClick={() => void copy(text, said)}>
        {copied ? 'Copied' : 'Copy the code'}
      </Button>
    </Stack>
  );
}

function ChequeCard({ code, waiting }: { code: ChequeCode; waiting: boolean }) {
  return (
    <CodeCard text={chequeText(code)} alt="The cheque as a QR code" said="Cheque copied">
      <Text size="sm">
        They open Abyss, choose Cheques, then Cash a cheque, and scan this code or paste it.{waiting ? ' It can be cashed once a block has it, in about ten minutes.' : ''}
      </Text>
      <Caution>Anyone who sees this code can take the money. Give it to one person, privately.</Caution>
    </CodeCard>
  );
}

/** A cheque someone gave: scanned or pasted, then looked up. */
function CashAny() {
  const { network } = useApp();
  const [text, setText] = useState('');
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState<ChequeCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const take = (given: string) => {
    const read = readCheque(given);
    if (!read) return setError('This is not an Abyss cheque.');
    if (read.network !== network) return setError(`This cheque is for ${networkLabel(read.network)}, and this wallet is on ${networkLabel(network)}.`);
    setError(null);
    setCode(read);
  };
  if (code) return <CashOne code={code} />;
  return (
    <Stack>
      <Button variant="light" onClick={() => setScanning(true)}>
        Scan the code
      </Button>
      <Textarea label="Or paste it" value={text} autosize minRows={3} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setText(e.currentTarget.value)} />
      <Button disabled={text.trim() === ''} onClick={() => take(text)}>
        Look it up
      </Button>
      {error && <ErrorLine>{error}</ErrorLine>}
      <QrScanner
        opened={scanning}
        onClose={() => setScanning(false)}
        onResult={(given) => {
          setScanning(false);
          take(given);
        }}
      />
    </Stack>
  );
}

function CashOne({ code, own = false, onGone }: { code: ChequeCode; own?: boolean; onGone?: () => Promise<void> }) {
  const { services } = useApp();
  return <TakeOut kind="cheque" id={code.words.join(' ')} open={() => services.core.guest!(code.words, services.networkName())} height={code.height} own={own} onGone={onGone} />;
}

const SAID = {
  cheque: {
    looking: 'Looking for the cheque…',
    none: 'Nothing on this cheque yet. If it was just made, a block has to confirm it first: about ten minutes.',
    gone: 'This cheque has already been cashed.',
    own: 'Not cashed yet. Taking it back makes the code worthless.',
    holds: 'On the cheque:',
    theirs: 'Until you cash it, whoever gave it to you can still take it back.',
    take: 'Cash it',
    taken: 'Cashed.',
  },
  vault: {
    looking: 'Looking for the vault…',
    none: 'Nothing in this vault yet. If it was just made, a block has to confirm it first: about ten minutes.',
    gone: 'This vault is empty: the money was taken out.',
    own: 'The money is still there. Taking it back makes the code of your heir worthless.',
    holds: 'In the vault:',
    theirs: 'Until you take it, its owner can still take it back.',
    take: 'Take the money',
    taken: 'Taken out.',
  },
};

/** Look at what a cheque or a vault holds, and take it to the open wallet. */
export function TakeOut({ kind, id, open, height, own = false, blocked = null, onGone }: { kind: keyof typeof SAID; id: string; open: () => Guest; height: number; own?: boolean; blocked?: string | null; onGone?: () => Promise<void> }) {
  const said = SAID[kind];
  const { services, account, network, sendJob, checkIncoming } = useApp();
  const [found, setFound] = useState<FoundCheque | null>(null);
  const [asked, setAsked] = useState(0);
  const [fee, setFee] = useState('0.3');
  const [stage, setStage] = useState<CashStage | 'done' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publicAsked, setPublicAsked] = useState(false);
  const busy = stage !== null && stage !== 'done';
  useScreenWakeLock(busy);
  useEffect(() => {
    if (!busy) return;
    services.accounts.holdIdleLock(true, kind);
    return () => services.accounts.holdIdleLock(false, kind);
  }, [services, busy, kind]);
  useEffect(() => {
    let live = true;
    setFound(null);
    setError(null);
    void findCheque(services.node(), services.core, open(), height).then(
      (f) => {
        if (!live) return;
        setFound(f);
        if (f.everPaid && f.totalNau === 0n) void onGone?.();
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
    // Looked up when opened, and when asked again; not each time the screen above draws.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services, id, asked]);
  if (!account) return null;
  const feeNau = typedTotalNau([fee], NAU_PER_COIN) ?? 0n;
  const cash = async () => {
    if (!found) return;
    setError(null);
    setStage('building');
    try {
      // A key nobody was given, as for a send's change; or the first address when there is none.
      const key = (await services.core.ledger?.(account.id, { op: 'changeKey' })) ?? null;
      const to = await services.core.address(key === null ? 'generation' : 'viewing', key ?? 0);
      await cashCheque(
        { node: services.node(), core: services.core, prover: services.prover, network: services.networkName(), mock: network === 'regtest' },
        open(),
        found,
        to,
        feeNau,
        setStage,
        publicAsked,
      );
      setStage('done');
      void checkIncoming().catch(() => undefined);
    } catch (e) {
      setStage(null);
      if (e instanceof RequiresLustrationError) return setPublicAsked(true);
      setError(errorText(e));
      if (e instanceof ChequeUnconfirmedError) setFound(null);
    }
  };
  if (stage === 'done') {
    return (
      <Stack>
        <Done>{own ? 'On its way back to you.' : said.taken} It is in your balance once a block confirms it, in about ten minutes.</Done>
      </Stack>
    );
  }
  return (
    <Stack>
      {!found && !error && <Text c="dimmed">{said.looking}</Text>}
      {found && found.totalNau === 0n && (
        <>
          <Text>{found.everPaid ? said.gone : said.none}</Text>
          {!found.everPaid && (
            <Button variant="light" onClick={() => setAsked((n) => n + 1)}>
              Look again
            </Button>
          )}
        </>
      )}
      {found && found.totalNau > 0n && (
        <>
          {own && <Text>{said.own}</Text>}
          <Text>
            {said.holds} <b>{showNau(found.totalNau)} NPT</b>
          </Text>
          <ChoiceField label="Network fee" value={fee} choices={FEES.map((f) => ({ ...f, note: `${f.value} NPT` }))} onChoose={setFee} />
          <Text>
            You receive: <b>{found.totalNau > feeNau ? showNau(found.totalNau - feeNau) : '0'} NPT</b>
          </Text>
          {!own && (
            <Text size="sm" c="dimmed">
              {said.theirs}
            </Text>
          )}
          {publicAsked && !busy && <Caution>The network asks for this coin to be made public: anyone could read its amount. Press again to go on.</Caution>}
          <Button loading={busy} disabled={blocked !== null || found.totalNau <= feeNau || Boolean(sendJob && !sendJob.done)} onClick={() => void cash()}>
            {own ? 'Take it back' : said.take}
            {publicAsked ? ' anyway' : ''}
          </Button>
          {busy && (
            <Text size="sm" c="dimmed" role="status">
              {STAGES[stage as CashStage]}
            </Text>
          )}
          {blocked && <Text size="sm" c="dimmed">{blocked}</Text>}
          {sendJob && !sendJob.done && <Text size="sm" c="dimmed">A send is running. Wait until that is done.</Text>}
        </>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
      {error && !found && (
        <Button variant="light" onClick={() => setAsked((n) => n + 1)}>
          Look again
        </Button>
      )}
    </Stack>
  );
}
