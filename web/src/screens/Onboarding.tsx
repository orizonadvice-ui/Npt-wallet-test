// Account creation and import: generate or enter a phrase,
// confirm it word by word, set a password.

import { Anchor, Button, Group, Paper, Radio, Select, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight, IconCode, IconEye, IconFileUpload, IconLock, IconUserOff } from '@tabler/icons-react';
import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { AlreadyHereError, UnlockCancelledError, WALLET_NAME_MAX, WalletNameTakenError } from '../app/accounts';
import { showBlock, useApp } from '../app/AppContext';
import { useBackSteps } from '../app/backCloses';
import { errorText } from '../app/errorText';
import { nodeFor } from '../app/services';
import { PocLine } from '../components/PocNotice';
import { Logo } from '../components/Logo';
import { NewPasswordFields, newPasswordOk } from '../components/NewPasswordFields';
import { JoinParts } from '../components/RecoveryParts';
import { PhraseField, phraseWords } from '../components/PhraseField';
import { Caution, ErrorLine, Info } from '../components/Notice';
import { NATIVE } from '../app/platform';
import { installState } from '../app/install';
import { StartBlockPicker, type StartLookup } from '../components/StartBlockPicker';
import { MethodChoice } from '../components/MethodChoice';
import { CopyWords, WordGrid } from '../components/WordGrid';
import { CLIPBOARD_RISK, FAST_LEARNS, FAST_SCAN, MONTH_WHY, PASSWORD_RESET_DONE } from '../app/words';
import { NETWORK_LABELS, NETWORK_OPTIONS } from '../util/network';
import type { NodeClient } from '../node/rpc';
import { shownWallets, walletName, type AccountRecord, type Network } from '../storage/db';
import { notifications } from '@mantine/notifications';
import { MAX_BACKUP_BYTES, parseBackupFile, WrongPasswordError } from '../storage/envelope';
import { Spoken } from '../components/Spoken';
import { PasswordField } from '../components/PasswordField';
import { Sheet } from '../components/Sheet';
import { useScreenWakeLock } from '../app/wakeLock';

type Step = 'welcome' | 'existing' | 'show' | 'confirm' | 'password' | 'import' | 'file' | 'parts' | 'twin' | 'twinPassword';

/** Change is gone once pressed: the focus goes to the choice now made, in the card it was in. */
function openChoice(e: MouseEvent<HTMLElement>, open: () => void) {
  const card = e.currentTarget.closest('.mantine-Paper-root');
  open();
  requestAnimationFrame(() => card?.querySelector<HTMLInputElement>('input[type=radio]:checked')?.focus());
}

// A seed phrase being set up, new or typed in, lives only in this screen's
// memory. Browsers write session and local storage to disk, where deleting
// does not erase, and phone backups copy them, so a phrase kept there could
// be read once it guards funds. A reload during setup therefore starts again
// with a new phrase, and a mark that holds no words lets the first screen say
// so, in case the old one was written down.
const UNFINISHED_KEY = 'neptune-vault.setup-unfinished';
const LEGACY_DRAFT_KEY = 'neptune-vault.onboarding-draft';
function setupUnfinished(): boolean {
  try {
    return localStorage.getItem(UNFINISHED_KEY) === '1';
  } catch {
    return false;
  }
}
function markUnfinished(unfinished: boolean) {
  try {
    if (unfinished) localStorage.setItem(UNFINISHED_KEY, '1');
    else localStorage.removeItem(UNFINISHED_KEY);
  } catch {
    // Storage unavailable: only the reminder after a reload is lost.
  }
}
function dropLegacyDraft() {
  try {
    sessionStorage.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    // Nothing to drop.
  }
}

export function Onboarding() {
  const { services, account, setAccount, switchNetwork, switchAccount, adoptNetwork, pauseSync, network: currentNetwork } = useApp();
  const navigate = useNavigate();
  // Setup ends on Home, in place of the entry its steps keep for Back.
  const leave = () => navigate('/', { replace: true });
  // Adding a wallet next to an existing one: same steps, a way back to it.
  const location = useLocation();
  const adding = Boolean(account) && new URLSearchParams(location.search).has('add');
  const [step, setStep] = useState<Step>('welcome');
  const [interrupted, setInterrupted] = useState(setupUnfinished);
  useEffect(dropLegacyDraft, []);
  // Writing the words down by hand looks idle to the app, and a lock would
  // take the new phrase with it: while it is shown or checked, the open
  // wallet's idle lock waits.
  useEffect(() => {
    if (step !== 'show' && step !== 'confirm') return;
    services.accounts.holdIdleLock(true, 'setup');
    return () => services.accounts.holdIdleLock(false, 'setup');
  }, [services, step]);
  // The screen stays on meanwhile: one that goes dark counts as leaving the app.
  useScreenWakeLock(step === 'show' || step === 'confirm');
  // The network the new wallet goes on. Without Developer networks it is
  // Mainnet, and nobody is asked. With it, setup asks, starting on Mainnet,
  // or on the network picked in the wallet menu when that one has no wallet
  // yet (that is why setup is open). The app moves there once it is made.
  const developer = services.settings.developerNetworks === true;
  const [chosen, setChosen] = useState<Network>(adding ? 'main' : currentNetwork);
  const network: Network = developer ? chosen : 'main';
  const shownNetwork = useRef(currentNetwork);
  useEffect(() => {
    if (shownNetwork.current === currentNetwork) return;
    shownNetwork.current = currentNetwork;
    if (!adding) setChosen(currentNetwork);
  }, [currentNetwork, adding]);
  // That network's node, which need not be the app's yet.
  const node = () => nodeFor(services.settings.nodeUrls[network], network);
  const [phrase, setPhrase] = useState<string[]>([]);
  const [imported, setImported] = useState(false);
  const [birthday, setBirthday] = useState<number | string>(1);
  // When an imported phrase first received a payment: not known (find
  // everything), a month (scan from its first block), or never (start at the
  // tip; 0 = unknown, resolved at first sync).
  const [when, setWhen] = useState<FirstFunds>('unknown');
  const [month, setMonth] = useState('');
  const [fast, setFast] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // On a first visit the wallet engine, a few megabytes, downloads while the
  // welcome is read rather than after Create is pressed; a slow start says so.
  const [warming, setWarming] = useState(false);
  useEffect(() => {
    if (adding || !services.core.warmUp) return;
    let live = true;
    const slow = setTimeout(() => live && setWarming(true), 1500);
    void services.core
      .warmUp(!account)
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(slow);
        if (live) setWarming(false);
      });
    return () => {
      live = false;
      clearTimeout(slow);
    };
    // Once, as setup opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A restore that turned out to be a wallet already here, found before anything was made, and whether a file led to it.
  const [twin, setTwin] = useState<{ account: AccountRecord; viaFile: boolean } | null>(null);
  // Networks other than the app's that have a wallet on this device: after
  // a switch to an empty network, the way back.
  const [elsewhere, setElsewhere] = useState<Network[]>([]);
  useEffect(() => {
    void services.db.getAll('accounts').then((all) => setElsewhere([...new Set(shownWallets(all, account).map((a) => a.network))].filter((n) => n !== currentNetwork)));
  }, [services, currentNetwork]);
  // Adding a wallet beside others offers a name; this is the one it gets otherwise.
  const [defaultName, setDefaultName] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => {
    if (!adding) return;
    void services.accounts.nextName(network).then(setDefaultName, () => setDefaultName(null));
  }, [adding, services, network]);

  // A new step starts at its top, with focus on its heading: the steps swap
  // content in place, and the button that led here (often at the foot of a
  // long step) is gone. An error belongs to the step it was made on.
  const stepsRef = useRef<HTMLDivElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    setError(null);
    window.scrollTo(0, 0);
    stepsRef.current?.querySelector<HTMLElement>('.vault-step-title')?.focus({ preventScroll: true });
  }, [step]);

  // Confirmation: CHECKS random positions are blanked and their words go
  // into a shuffled bank; the user taps them back into place (as the desktop
  // wallet does). A wrong placement can be undone by tapping the slot.
  const [checks, setChecks] = useState<number[]>([]);
  const [slots, setSlots] = useState<Record<number, Chip>>({});
  const [bank, setBank] = useState<Chip[]>([]);
  // Where focus goes once the chips have changed: a chip by its place in the
  // phrase, Continue, or the first slot.
  const focusNext = useRef<number | 'continue' | 'slot' | null>(null);
  const chipRefs = useRef(new Map<number, HTMLButtonElement>());
  const continueRef = useRef<HTMLButtonElement>(null);
  // Each placement is said aloud, since a tapped word leaves the bank and
  // appears in a slot elsewhere on the screen.
  const [placed, setPlaced] = useState('');
  // Words go into the empty slots in order; this is the one that fills next.
  const nextSlot = checks.find((i) => slots[i] === undefined);

  // A new phrase is covered until "Show the words"; shown once, it stays
  // shown when the person comes back to it from the check.
  const [revealed, setRevealed] = useState(false);
  const [revealAsked, setRevealAsked] = useState(false);
  const wordsRef = useRef<HTMLDivElement>(null);
  const showRef = useRef<HTMLButtonElement>(null);
  const reveal = () => {
    setRevealed(true);
    // The button goes with the cover: the words take the focus, to be read from the start.
    setTimeout(() => wordsRef.current?.focus(), 0);
  };

  const startCreate = async () => {
    setBusy(true);
    try {
      const words = await services.accounts.generatePhrase();
      setPhrase(words);
      setRevealed(false);
      setRevealAsked(false);
      setImported(false);
      markUnfinished(true);
      setInterrupted(false);
      setStep('show');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const startConfirm = () => {
    const positions = new Set<number>();
    while (positions.size < CHECKS) positions.add(Math.floor(Math.random() * phrase.length));
    const sorted = [...positions].sort((a, b) => a - b);
    setChecks(sorted);
    setSlots({});
    setPlaced('');
    setBank(shuffle(sorted.map((i) => ({ word: phrase[i], at: i }))));
    setStep('confirm');
  };

  const pick = (bankIndex: number) => {
    const target = nextSlot;
    if (target === undefined) return;
    const chip = bank[bankIndex];
    const nextSlots = { ...slots, [target]: chip };
    const rest = bank.filter((_, i) => i !== bankIndex);
    setSlots(nextSlots);
    setBank(rest);
    // The chip is gone: focus goes to the one now in its place, or once all
    // are placed to Continue, or to the first slot when the order is wrong.
    const done = rest.length === 0;
    const right = done && checks.every((i) => nextSlots[i]?.word === phrase[i]);
    focusNext.current = done ? (right ? 'continue' : 'slot') : (rest[Math.min(bankIndex, rest.length - 1)]?.at ?? null);
    setPlaced(`Word ${target + 1}: ${chip.word}.${done ? (right ? ' All five words are in place. Continue is available.' : ' Some words are in the wrong place. Choose a word in the grid to take it out.') : ''}`);
  };

  const unpick = (position: number) => {
    const chip = slots[position];
    if (chip === undefined) return;
    const rest = { ...slots };
    delete rest[position];
    setSlots(rest);
    setBank([...bank, chip]);
    focusNext.current = chip.at;
    setPlaced(`Word ${position + 1} emptied`);
  };

  useEffect(() => {
    const target = focusNext.current;
    if (target === null) return;
    focusNext.current = null;
    if (target === 'continue') continueRef.current?.focus();
    else if (target === 'slot') stepsRef.current?.querySelector<HTMLElement>('.vault-word-slot')?.focus();
    else chipRefs.current.get(target)?.focus();
  }, [bank, slots]);

  const allPlaced = bank.length === 0 && checks.length > 0;
  const confirmed = allPlaced && checks.every((i) => slots[i]?.word === phrase[i]);

  const finish = async (password: string, name: string) => {
    setBusy(true);
    setError(null);
    setNameError(null);
    try {
      // The coin index finds everything whatever the date: the date is asked only for a private restore.
      const fastRestore = imported && fast;
      const fromTip = !fast && when === 'never';
      // A start above the chain was refused on the seed phrase step, before the password was asked for.
      let height = imported && (fromTip || fastRestore) ? 0 : when === 'unknown' ? 1 : Number(birthday) || 1;
      if (!imported) {
        // A fresh account has nothing before the current tip. If the node
        // cannot be reached now, or keeps the question without answering, 0
        // marks the height as unknown and the first successful sync starts
        // at the tip it sees.
        try {
          height = Math.max(1, await node().probe(TIP_WAIT_MS));
        } catch {
          height = 0;
        }
      }
      await pauseSync();
      const record = await services.accounts.createAccount(phrase, password, network, height, { fastRestore, name: adding ? name : undefined });
      markUnfinished(false);
      await services.accounts.markBackupConfirmed(record.id);
      await services.updateSettings({ currentAccountId: record.id, network: record.network });
      setAccount({ ...record, backupConfirmed: true });
      // Made on another network than the app was on: the app goes with it.
      if (record.network !== currentNetwork) adoptNetwork(record.network);
      leave();
    } catch (e) {
      if (e instanceof WalletNameTakenError) setNameError(e.message);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File, password: string, fast: boolean) => {
    setBusy(true);
    setError(null);
    try {
      // Looked at before it is read, and checked before the password is used on it.
      if (file.size > MAX_BACKUP_BYTES) throw new Error('This file is too large to be an Abyss backup file.');
      const parsed = parseBackupFile(await file.text());
      await pauseSync();
      const record = await services.accounts.importFile(parsed, password, { fastRestore: fast });
      markUnfinished(false);
      await services.updateSettings({ currentAccountId: record.id, network: record.network });
      setAccount(record);
      if (record.network !== currentNetwork) {
        adoptNetwork(record.network);
        notifications.show({ color: 'green', message: `Restored on ${NETWORK_LABELS[record.network]}. The app is now on ${NETWORK_LABELS[record.network]}.` });
      }
      // Files from before version 3 carry their contacts and their start
      // block unprotected: anyone who could write to where the file was
      // kept could have changed them. The restore cannot tell, so it says so.
      if (parsed.version < 3) {
        notifications.show({
          color: 'yellow',
          title: 'Restored from an older backup file',
          message: 'Its contacts and start block were not protected against changes. Check a contact\'s address before you pay them, and export a fresh backup file in Settings.',
          autoClose: false,
        });
      }
      leave();
    } catch (e) {
      if (e instanceof AlreadyHereError) {
        setTwin({ account: e.account, viaFile: true });
        setStep('twin');
      } else setError(e instanceof WrongPasswordError ? 'Wrong password. Use the password the backup file was exported with.' : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // The wallet a restore turned out to be: opened, rather than copied.
  const openTwin = async () => {
    if (!twin) return;
    setPhrase([]);
    leave();
    if (services.accounts.currentAccountId !== twin.account.id) await switchAccount(twin.account.id);
  };

  // A forgotten password, set anew with the seed phrase just typed; the wallet keeps its contacts, notes and History.
  const resetTwin = async (password: string) => {
    if (!twin) return;
    setBusy(true);
    setError(null);
    try {
      await pauseSync();
      await services.accounts.resetPassword(twin.account.id, phrase, password);
      notifications.show({ color: 'green', message: PASSWORD_RESET_DONE, autoClose: false });
    } catch (e) {
      // Overtaken by a lock after the new password was set: it stays set, and the wallet locked.
      if (!(e instanceof UnlockCancelledError)) {
        setError(errorText(e));
        setBusy(false);
        return;
      }
      notifications.show({ color: 'green', message: 'Password changed. Unlock with the new one.', autoClose: 10_000 });
    }
    setPhrase([]);
    await services.updateSettings({ currentAccountId: twin.account.id, network: twin.account.network });
    setAccount((await services.db.get('accounts', twin.account.id)) ?? twin.account);
    if (twin.account.network !== currentNetwork) adoptNetwork(twin.account.network);
    setBusy(false);
    leave();
  };

  // Each step's way back, for its Back link and for the phone's or the
  // browser's Back, which would otherwise leave setup and its phrase.
  const [discardAsked, setDiscardAsked] = useState(false);
  const discardPhrase = () => {
    setDiscardAsked(false);
    markUnfinished(false);
    setPhrase([]);
    setRevealed(false);
    setStep('welcome');
  };
  const before: Record<Exclude<Step, 'welcome' | 'show'>, Step> = {
    existing: 'welcome',
    confirm: 'show',
    password: imported ? 'import' : 'confirm',
    import: 'existing',
    parts: 'existing',
    file: 'existing',
    twin: twin?.viaFile ? 'file' : 'import',
    twinPassword: 'twin',
  };
  const stepBack = () => {
    if (busy || step === 'welcome') return;
    if (step !== 'show') setStep(before[step]);
    // Words that were shown may be on paper by now: asked before they go.
    else if (revealed) setDiscardAsked(true);
    else discardPhrase();
  };
  useBackSteps(step !== 'welcome', stepBack);

  const interruptedNotice = interrupted && (
    <Caution
      title="The last setup did not finish"
      onClose={() => {
        markUnfinished(false);
        setInterrupted(false);
      }}
      closeLabel="Dismiss"
    >
      Its seed phrase was not kept. If you wrote it down, cross it out: it belongs to no wallet. A new wallet gets a new phrase.
    </Caution>
  );
  // The network is asked only with Developer networks on (Settings,
  // Advanced): other people never meet the question, and a first wallet
  // goes on Mainnet. A quiet line, open when it is not Mainnet, so a tester
  // sees where the wallet will go. Nothing changes until the wallet is
  // made: the open wallet, when adding one, stays open until then.
  const networkLine = (
    <details className="vault-setting vault-setup-network" open={network !== 'main'}>
      <summary>
        <IconChevronRight size={16} className="vault-setting-chevron" aria-hidden />
        Network: {NETWORK_LABELS[network]}
      </summary>
      <div className="vault-setting-body">
        <Select
          aria-label="Network"
          data={NETWORK_OPTIONS}
          value={network}
          onChange={(v) => {
            if (v) setChosen(v as Network);
          }}
        />
      </div>
    </details>
  );

  return (
    <Stack gap="md" ref={stepsRef}>
      {/* The first screen, as an introduction: the mark, the name and what
          the app is, three facts, and the two ways in at the foot, where
          the thumb is, with the early-version warning under them. */}
      {step === 'welcome' && !adding && (
        <div className="vault-welcome">
          <div className="vault-welcome-hero">
            <span className="vault-welcome-mark">
              <Logo kind="mark" size={84} />
            </span>
            <Title order={2} tabIndex={-1} className="vault-step-title">
              Abyss
            </Title>
            <Text c="dimmed" maw={300}>
              A Neptune Cash wallet that keeps your keys on this device.
            </Text>
            <Text size="sm" c="var(--v-accent-text)">
              What is yours stays in the deep.
            </Text>
          </div>
          <ul className="vault-welcome-facts">
            <li>
              <span aria-hidden>
                <IconLock size={20} />
              </span>
              Your keys never leave this device
            </li>
            <li>
              <span aria-hidden>
                <IconUserOff size={20} />
              </span>
              No account, no sign-up
            </li>
            <li>
              <span aria-hidden>
                <IconCode size={20} />
              </span>
              Open source
            </li>
          </ul>
          <Stack gap="sm" className="vault-welcome-foot">
            {/* A Home Screen app has storage of its own: a wallet made in Safari would not be in it. */}
            {installState().kind === 'ios-share' && (
              <Caution title="Add the app to your Home Screen first">Tap Share, then Add to Home Screen, and start there. A wallet made here stays in Safari, which deletes it if you do not open it for about a week.</Caution>
            )}
            {interruptedNotice}
            {elsewhere.length > 0 && (
              <Info>
                Your {elsewhere.map((n) => NETWORK_LABELS[n]).join(' and ')} {elsewhere.length === 1 ? 'wallet is' : 'wallets are'} still on this device.
                <Group gap="sm" mt={4}>
                  {elsewhere.map((n) => (
                    <Button key={n} variant="light" size="compact-sm" className="vault-tap" onClick={() => void switchNetwork(n)}>
                      Switch to {NETWORK_LABELS[n]}
                    </Button>
                  ))}
                </Group>
              </Info>
            )}
            {/* Two doors: a new wallet, or one that exists; which way to bring
                one back is asked behind the second door. */}
            <Button onClick={startCreate} loading={busy}>
              Create a new wallet
            </Button>
            {error && <ErrorLine>{error}</ErrorLine>}
            <Button variant="light" onClick={() => setStep('existing')}>
              I already have a wallet
            </Button>
            {warming && !busy && !error && (
              <Text size="sm" c="dimmed" ta="center" role="status">
                Getting the wallet ready…
              </Text>
            )}
            {developer && networkLine}
            <PocLine />
            {/* Before a wallet exists there is no Settings to find these in.
                Report a problem is open without a wallet on purpose, for whoever
                cannot get started: it holds the details a report needs. */}
            <Group gap={6} justify="center">
              <Anchor component="button" type="button" size="sm" className="vault-tap-link" onClick={() => navigate('/privacy')}>
                Privacy statement
              </Anchor>
              <Text span size="sm" c="dimmed" aria-hidden>
                ·
              </Text>
              <Anchor component="button" type="button" size="sm" className="vault-tap-link" onClick={() => navigate('/diagnostics')}>
                Report a problem
              </Anchor>
            </Group>
          </Stack>
        </div>
      )}
      {step === 'welcome' && adding && (
        <Paper>
          <Stack>
            <StepTop onBack={() => (location.key !== 'default' ? navigate(-1) : navigate('/'))} />
            <Title order={2} tabIndex={-1} className="vault-step-title">
              Add a wallet
            </Title>
            <Text size="sm" c="dimmed">
              Another wallet on this device, with its own seed phrase and password.
            </Text>
            {interruptedNotice}
            <Button onClick={startCreate} loading={busy}>
              Create a new wallet
            </Button>
            {error && <ErrorLine>{error}</ErrorLine>}
            <Button variant="light" onClick={() => setStep('existing')}>
              I already have a wallet
            </Button>
            {/* Without Developer networks a wallet is added on Mainnet, even
                beside a test network's wallet (still in the menu, to reach
                it): said before it is made, as the app goes to Mainnet too. */}
            {!developer && currentNetwork !== 'main' && (
              <Text size="sm" c="dimmed">
                Adds to Mainnet. To add on {NETWORK_LABELS[currentNetwork]}, turn on Developer networks in Settings, Advanced.
              </Text>
            )}
          </Stack>
        </Paper>
      )}
      {step === 'existing' && (
        <Paper>
          <Stack>
            <StepTop onBack={stepBack} />
            <Title order={2} tabIndex={-1} className="vault-step-title">Restore your wallet</Title>
            <Text size="sm" c="dimmed">
              The seed phrase is the 18 words you wrote down; a backup file is the encrypted copy this app saves.
            </Text>
            <Button variant="light" onClick={() => setStep('import')}>With the seed phrase</Button>
            <Button variant="light" onClick={() => setStep('file')}>From a backup file</Button>
            <Button variant="light" onClick={() => setStep('parts')}>With recovery parts</Button>
          </Stack>
        </Paper>
      )}
      {step === 'welcome' && adding && developer && networkLine}

      {step === 'show' && (
        <Paper>
          <Stack>
            <StepTop count="Step 1 of 3" onBack={stepBack} />
            <Title order={2} tabIndex={-1} className="vault-step-title">
              <span className="sr-only">Step 1 of 3: </span>
              Write down these 18 words: your seed phrase
            </Title>
            <Text size="sm" c="dimmed">In order, on paper. Anyone with these words can spend your coins. {NATIVE ? 'If this device is lost, only what you write down brings the wallet back.' : 'Clearing the browser deletes everything except what you write down.'}</Text>
            {/* Covered until asked for, so whoever is looking, or a recording
                of the screen, gets nothing until the person is ready: the
                cells hold dots meanwhile, not the words. */}
            <div className="vault-words-cover-host">
              {/* Takes the focus once the words show. Beside them, not around
                  them: Android reads a focused block as one text, cut at 100
                  characters, which left out the last words. */}
              <div className="sr-only" ref={wordsRef} tabIndex={-1}>
                {revealed ? 'Your seed phrase' : ''}
              </div>
              <div inert={!revealed || undefined} aria-hidden={!revealed || undefined}>
                <WordGrid words={revealed ? phrase : phrase.map(() => '••••••')} month={Date.now()} />
              </div>
              {!revealed && (
                <div className="vault-words-cover">
                  <Button ref={showRef} radius="xl" leftSection={<IconEye size={16} />} onClick={reveal} aria-describedby="words-cover-note">
                    Show the words
                  </Button>
                  <Text id="words-cover-note" size="sm" c="dimmed" maw={260}>
                    {revealAsked ? 'Show the words first, and write them down. Check that no one can see your screen.' : 'Check that no one can see your screen.'}
                  </Text>
                </div>
              )}
            </div>
            {/* Pressed before the words were shown, it says so rather than wait disabled. */}
            <Button
              onClick={() => {
                if (revealed) return startConfirm();
                setRevealAsked(true);
                showRef.current?.focus();
              }}
            >
              I have written them down
            </Button>
            {/* Under the step's button, so the words and the way on share the first screen; then what copying means, and the month. */}
            {revealed && (
              <Stack gap={6} align="flex-start">
                <CopyWords words={phrase} />
                <Text size="sm" c="dimmed">
                  {CLIPBOARD_RISK}
                </Text>
                <Text size="sm" c="dimmed">
                  {MONTH_WHY}
                </Text>
              </Stack>
            )}
          </Stack>
          <Sheet opened={discardAsked} onClose={() => setDiscardAsked(false)} title="Discard this seed phrase?">
            <Stack>
              <Text size="sm">These 18 words will not be kept, and a new wallet gets a new phrase. If you wrote them down, cross them out: they belong to no wallet.</Text>
              <Group grow>
                <Button variant="default" onClick={() => setDiscardAsked(false)} data-autofocus>
                  Keep it
                </Button>
                <Button color="red" onClick={discardPhrase}>
                  Discard
                </Button>
              </Group>
            </Stack>
          </Sheet>
        </Paper>
      )}

      {step === 'confirm' && (
        <Paper>
          <Stack>
            <StepTop label="Show the words again" count="Step 2 of 3" onBack={stepBack} />
            <Title order={2} tabIndex={-1} className="vault-step-title">
              <span className="sr-only">Step 2 of 3: </span>
              Check your seed phrase
            </Title>
            <Text size="sm" c="dimmed">
              {nextSlot === undefined
                ? 'Choose a word in the grid to take it out again.'
                : Object.keys(slots).length === 0
                  ? `Choose the missing words in order, starting with word ${nextSlot + 1}.`
                  : `Next: word ${nextSlot + 1}.`}
            </Text>
            {/* Only the five missing places, by their numbers, with the words to
                tap right beneath them: the phrase is not shown a second time. */}
            <WordGrid
              words={phrase.map((w, i) => (checks.includes(i) ? (slots[i]?.word ?? '') : w))}
              blanks={checks}
              only={checks}
              next={nextSlot}
              onClear={unpick}
            />
            <div className="sr-only" aria-live="polite">
              {placed}
            </div>
            <Group gap="xs" justify="center" mih={44}>
              {bank.map((chip, i) => (
                <Button
                  key={chip.at}
                  ref={(el: HTMLButtonElement | null) => {
                    if (el) chipRefs.current.set(chip.at, el);
                    else chipRefs.current.delete(chip.at);
                  }}
                  variant="default"
                  className="vault-chip"
                  onClick={() => pick(i)}
                >
                  {chip.word}
                </Button>
              ))}
            </Group>
            {allPlaced && !confirmed && (
              <Caution>Some words are in the wrong place. Choose a word to take it out and try again.</Caution>
            )}
            {/* The step's one main button spans the card, as on every other step. */}
            <Button ref={continueRef} disabled={!confirmed} onClick={() => setStep('password')}>Continue</Button>
          </Stack>
        </Paper>
      )}

      {step === 'password' && (
        <PasswordStep
          busy={busy}
          error={error}
          onSubmit={finish}
          stepLabel={imported ? 'Step 2 of 2' : 'Step 3 of 3'}
          actionLabel={imported ? 'Restore wallet' : 'Create wallet'}
          onBack={stepBack}
          defaultName={adding ? defaultName : undefined}
          nameError={nameError}
          onNameEdit={() => setNameError(null)}
        />
      )}

      {step === 'parts' && (
        <Paper>
          <Stack>
            <StepTop onBack={stepBack} />
            <Title order={2} tabIndex={-1} className="vault-step-title">Put the parts together</Title>
            <Text size="sm" c="dimmed">
              Ask the people you gave them to. Once there are enough, your 18 words come back: write them down again.
            </Text>
            <JoinParts
              done="Bring the wallet back"
              onPhrase={(words) => {
                setPhrase(words);
                setImported(true);
                setStep('import');
              }}
            />
          </Stack>
        </Paper>
      )}

      {step === 'import' && (
        <ImportStep
          birthday={birthday}
          setBirthday={setBirthday}
          when={when}
          setWhen={setWhen}
          month={month}
          setMonth={setMonth}
          fast={fast}
          setFast={setFast}
          node={node}
          network={network}
          initialText={imported ? phrase.join(' ') : ''}
          checkPhrase={(words) => services.core.phraseProblem(words)}
          findTwin={(words) => services.accounts.findTwin(words, network)}
          onPhrase={(words, already) => {
            setPhrase(words);
            setImported(true);
            if (already) {
              setTwin({ account: already, viaFile: false });
              setStep('twin');
            } else setStep('password');
          }}
          onBack={stepBack}
        />
      )}

      {step === 'file' && <FileStep busy={busy} error={error} onFile={importFile} onBack={stepBack} onPicking={() => services.accounts.holdBackgroundLock()} />}

      {step === 'twin' && twin && (
        <TwinStep
          twin={twin.account}
          viaFile={twin.viaFile}
          open={services.accounts.currentAccountId === twin.account.id}
          onOpen={() => void openTwin()}
          onNewPassword={() => setStep('twinPassword')}
          onBack={stepBack}
        />
      )}

      {step === 'twinPassword' && twin && (
        <PasswordStep
          busy={busy}
          error={error}
          onSubmit={(password) => void resetTwin(password)}
          actionLabel="Set password and open"
          onBack={stepBack}
          title={`A new password for ${walletName(twin.account)}`}
          lead="The seed phrase you typed proves the wallet is yours. Its contacts, notes and History stay as they are."
        />
      )}
    </Stack>
  );
}

// Restore from a backup file made by this app: the file carries the seed,
// the network, the start block and the contacts; its password opens it.
function FileStep({ busy, error, onFile, onBack, onPicking }: { busy: boolean; error: string | null; onFile: (file: File, password: string, fast: boolean) => void; onBack: () => void; onPicking: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [fast, setFast] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);
  // A file dragged from the desktop onto this step is taken as if chosen.
  const [dragging, setDragging] = useState(false);
  const carriesFiles = (e: DragEvent<HTMLDivElement>) => Array.from(e.dataTransfer.types).includes('Files');
  return (
    <Paper
      className={dragging ? 'vault-dropping' : undefined}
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
        if (dropped && !busy) setFile(dropped);
      }}
    >
      <Stack>
        <StepTop onBack={onBack} disabled={busy} />
        <Title order={2} tabIndex={-1} className="vault-step-title">Restore from a backup file</Title>
        <input ref={fileInput} type="file" aria-label="Backup file" accept="application/json,.json" hidden onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)} />
        <Group align="center">
          <Button
            variant="default"
            leftSection={<IconFileUpload size={16} />}
            onClick={() => {
              onPicking();
              fileInput.current?.click();
            }}
          >
            Choose backup file
          </Button>
          <Text size="sm" c={file ? undefined : 'dimmed'} role="status" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {file ? (
              file.name
            ) : (
              <>
                <span className="vault-drop-hint">Or drop it here</span>
                <span className="vault-drop-none">No file chosen</span>
              </>
            )}
          </Text>
        </Group>
        {/* The restored wallet keeps the file's password: said here, so an old password does not surprise at the next unlock. */}
        <PasswordField label="Backup file password" description="It also unlocks the wallet after restoring." value={password} onChange={(e) => setPassword(e.currentTarget.value)} autoComplete="current-password" />
        {/* How to restore, as one line with its choice; Change opens the choice. */}
        {optionsOpen ? (
          <Stack gap={6}>
            <MethodChoice what="restore" fast={fast} onChange={setFast} />
            <Text size="sm" c="dimmed">
              {fast
                ? FAST_SCAN
                : 'Every block from the start block in the file is downloaded and scanned on this device. The node learns nothing about your coins.'}
            </Text>
          </Stack>
        ) : (
          <Stack gap={6}>
            <Text size="sm" c="dimmed">
              {fast ? `Restores in seconds. ${FAST_LEARNS}` : "Scans every block from the file's start on this device. The node learns nothing about your coins."}
            </Text>
            <UnstyledButton onClick={(e) => openChoice(e, () => setOptionsOpen(true))} aria-expanded={false} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
              Change how to restore
            </UnstyledButton>
          </Stack>
        )}
        <Button disabled={!file || !password} loading={busy} onClick={() => file && onFile(file, password, fast)}>
          Restore wallet
        </Button>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </Paper>
  );
}

/**
 * A restore of a wallet that is already on this device: nothing was made,
 * and the way on is that wallet, not a second copy of it.
 */
function TwinStep({ twin, viaFile, open, onOpen, onNewPassword, onBack }: { twin: AccountRecord; viaFile: boolean; open: boolean; onOpen: () => void; onNewPassword: () => void; onBack: () => void }) {
  const name = walletName(twin);
  const where = twin.network === 'main' ? '' : ` on ${NETWORK_LABELS[twin.network]}`;
  return (
    <Paper>
      <Stack>
        <StepTop onBack={onBack} />
        <Title order={2} tabIndex={-1} className="vault-step-title">
          This wallet is already here
        </Title>
        <Text size="sm">
          {viaFile ? 'The file and its password work, and it belongs to ' : 'This seed phrase belongs to '}
          <b>
            <bdi>{name}</bdi>
          </b>
          {where}, {open ? 'the wallet open now.' : 'a wallet already on this device.'} Restoring it again would make a second copy that lists the same coins, with contacts and notes of its own.
        </Text>
        <Button onClick={onOpen}>{open ? `Go to ${name}` : `Open ${name}`}</Button>
        {!open && !viaFile && (
          <Button variant="light" onClick={onNewPassword}>
            Forgot its password? Set a new one
          </Button>
        )}
        {viaFile && (
          <Text size="sm" c="dimmed">
            To replace <bdi>{name}</bdi> with this file, remove it in Settings first, then restore the file.
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

/**
 * The top of a setup step: the way back, as a Settings page has it, and how
 * far along the step is, for a screen reader in the title under it.
 */
function StepTop({ onBack, disabled = false, label = 'Back', count }: { onBack: () => void; disabled?: boolean; label?: string; count?: string }) {
  return (
    <div className="vault-step-top">
      <UnstyledButton type="button" onClick={onBack} disabled={disabled} c={disabled ? 'var(--v-faint)' : 'var(--v-accent-text)'} fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        {label}
      </UnstyledButton>
      {count && (
        <span className="vault-eyebrow" aria-hidden>
          {count}
        </span>
      )}
    </div>
  );
}

/** A word of the phrase in the confirmation bank, with its place in the phrase: what keeps its chip the same chip. */
interface Chip {
  word: string;
  at: number;
}

const CHECKS = 5;
/** How long making a new wallet waits for the node to say where the chain is: a node in order answers at once, and the wallet can be made without the answer. */
const TIP_WAIT_MS = 5000;

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function PasswordStep({
  busy,
  error,
  onSubmit,
  stepLabel,
  actionLabel,
  onBack,
  defaultName,
  nameError,
  onNameEdit,
  title = 'Choose a password',
  lead = 'You will use it to unlock this wallet. If you forget it, your seed phrase can set a new one.',
}: {
  busy: boolean;
  error: string | null;
  onSubmit: (password: string, name: string) => void;
  stepLabel?: string;
  actionLabel: string;
  onBack: () => void;
  title?: string;
  lead?: string;
  /** When adding a wallet beside others: the name it gets if none is typed, and the field to type one. */
  defaultName?: string | null;
  nameError?: string | null;
  onNameEdit?: () => void;
}) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [name, setName] = useState('');
  const [checked, setChecked] = useState(0);
  const ok = newPasswordOk(password, again);
  return (
    <Paper>
      <Stack>
        <StepTop count={stepLabel} onBack={onBack} disabled={busy} />
        <Title order={2} tabIndex={-1} className="vault-step-title">
          {stepLabel && <span className="sr-only">{stepLabel}: </span>}
          {title}
        </Title>
        <Text size="sm" c="dimmed">
          {lead}
        </Text>
        {/* A second wallet is told apart by its name; the first needs none yet. */}
        {defaultName !== undefined && (
          <TextInput
            label="Wallet name (optional)"
            placeholder={defaultName ?? undefined}
            description={defaultName ? `Left empty, it is called ${defaultName}. You can rename it in Settings.` : undefined}
            maxLength={WALLET_NAME_MAX}
            value={name}
            error={nameError}
            errorProps={{ role: 'alert' }}
            onChange={(e) => {
              setName(e.currentTarget.value);
              onNameEdit?.();
            }}
          />
        )}
        <NewPasswordFields password={password} onPassword={setPassword} again={again} onAgain={setAgain} checked={checked} />
        {/* Pressed early, it says what is missing rather than stay disabled without a reason. */}
        <Button loading={busy} onClick={() => (ok ? onSubmit(password, name) : setChecked((n) => n + 1))}>{actionLabel}</Button>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </Paper>
  );
}

/** When an imported seed phrase first received a payment, as far as the person knows. */
type FirstFunds = 'unknown' | 'month' | 'never';

function ImportStep({
  birthday,
  setBirthday,
  when,
  setWhen,
  month,
  setMonth,
  fast,
  setFast,
  node,
  network,
  initialText,
  checkPhrase,
  findTwin,
  onPhrase,
  onBack,
}: {
  birthday: number | string;
  setBirthday: (v: number | string) => void;
  when: FirstFunds;
  setWhen: (v: FirstFunds) => void;
  /** The month chosen, as YYYY-MM, or ''. */
  month: string;
  setMonth: (v: string) => void;
  fast: boolean;
  setFast: (v: boolean) => void;
  node: () => NodeClient;
  /** The network the wallet is restored on. */
  network: Network;
  /** The phrase typed before, when coming back from the password step. */
  initialText: string;
  /** Why the words cannot be a phrase, or null; asked before the step advances. */
  checkPhrase: (words: string[]) => Promise<string | null>;
  /** The wallet on this device the words already belong to, or null. */
  findTwin: (words: string[]) => Promise<AccountRecord | null>;
  onPhrase: (words: string[], already: AccountRecord | null) => void;
  onBack: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [phraseError, setPhraseError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const words = phraseWords(text);

  // How to restore, folded until asked for, and said in one line meanwhile.
  const [optionsOpen, setOptionsOpen] = useState(false);
  const monthName = /^\d{4}-\d{2}$/.test(month) ? new Date(`${month}-01T00:00:00`).toLocaleString('en-GB', { month: 'long', year: 'numeric' }) : null;
  const restoreSummary = fast
    ? `Finds all your payments in seconds. ${FAST_LEARNS}`
    : when === 'unknown'
      ? 'Finds all your payments by scanning every block on this device, about 8 to 10 GB on Mainnet. The node learns nothing about your coins.'
      : when === 'month'
        ? `Looks for payments from ${monthName ?? (Number(birthday) > 1 ? `block ${showBlock(Number(birthday))}` : 'the date you choose')}.`
        : 'Starts now: this seed phrase has never received a payment.';
  // How the month lookup stands: Continue waits for it.
  const [lookup, setLookup] = useState<StartLookup>('idle');
  // A start above the chain, found before the password step rather than after it.
  const [startError, setStartError] = useState<string | null>(null);
  // A month, or a block typed instead, before the scan has somewhere to start.
  const startKnown = fast || when !== 'month' || (lookup !== 'looking' && (lookup === 'found' || Number(birthday) > 1));

  const continueWithPhrase = async () => {
    setChecking(true);
    try {
      const problem = await checkPhrase(words);
      if (problem) {
        setPhraseError(problem);
        return;
      }
      // A wallet already here needs no start date: it is opened, not restored.
      const already = await findTwin(words);
      if (already) {
        onPhrase(words, already);
        return;
      }
      if (!fast && when === 'month') {
        try {
          const tip = await node().probe();
          if ((Number(birthday) || 1) > tip) {
            setStartError(`The chain is only at block ${showBlock(tip)}; enter that or a lower block.`);
            return;
          }
        } catch {
          // Node unreachable: the sync clamps the height on first contact.
        }
      }
      onPhrase(words, null);
    } catch (e) {
      setPhraseError(errorText(e));
    } finally {
      setChecking(false);
    }
  };
  return (
    <Paper>
      <Stack>
        <StepTop count="Step 1 of 2" onBack={onBack} />
        <Title order={2} tabIndex={-1} className="vault-step-title">
          <span className="sr-only">Step 1 of 2: </span>
          Restore with a seed phrase
        </Title>
        <PhraseField text={text} onText={setText} error={phraseError} onError={setPhraseError} checkPhrase={checkPhrase} />
        {/* How to restore, as one line with its current choice: most people
            restore everything, fast, and need decide nothing. Change opens
            the method first; a private restore then asks the question
            people can answer, instead of a block number. */}
        {!optionsOpen && (
          <Stack gap={6}>
            <Text size="sm" c="dimmed">
              <Spoken text={restoreSummary} />
            </Text>
            <UnstyledButton onClick={(e) => openChoice(e, () => setOptionsOpen(true))} aria-expanded={false} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
              Change how to restore
            </UnstyledButton>
          </Stack>
        )}
        {optionsOpen && (
          <Stack gap={6}>
            <MethodChoice what="restore" fast={fast} onChange={setFast} />
            <Text size="sm" c="dimmed">
              {fast ? FAST_SCAN : 'Blocks are downloaded and scanned on this device, from the date you choose below. The node learns nothing about your coins.'}
            </Text>
          </Stack>
        )}
        {optionsOpen && !fast && (
          <Radio.Group label="When did this wallet first receive a payment?" value={when} onChange={(v) => setWhen(v as FirstFunds)}>
            <Stack gap="xs" mt="xs">
              <Radio value="unknown" label="I don't know: scan every block" description="About 8 to 10 GB on Mainnet." />
              <Radio value="month" label="I know roughly when" />
              <Radio value="never" label="Never: this seed phrase is new" />
            </Stack>
          </Radio.Group>
        )}
        {optionsOpen && !fast && when === 'month' && (
          <StartBlockPicker
            value={birthday}
            onChange={(v) => {
              setBirthday(v);
              setStartError(null);
            }}
            node={node}
            network={network}
            month={month}
            onMonthChange={setMonth}
            onLookup={setLookup}
            error={startError}
          />
        )}
        {optionsOpen && !fast && when === 'never' && (
          <Text size="sm" c="dimmed">
            The wallet starts at the current block. Anything paid to this seed phrase before now would not show.
          </Text>
        )}
        <Button disabled={words.length !== 18 || !startKnown} loading={checking} onClick={() => void continueWithPhrase()}>Continue with this seed phrase</Button>
      </Stack>
    </Paper>
  );
}
