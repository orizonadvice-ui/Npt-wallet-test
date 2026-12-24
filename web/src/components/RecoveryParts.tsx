// The seed phrase cut into parts for people one trusts: two of three, say,
// bring the wallet back, and one alone does nothing. `PartsSheet` makes them
// (Settings, Backup) and checks them; `JoinParts` puts them back together,
// there and when a wallet is restored (Onboarding).

import { Button, Group, NumberInput, Stack, Text, Textarea, UnstyledButton } from '@mantine/core';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

import { useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import { useSecureScreen } from '../app/secureScreen';
import { useScreenWakeLock } from '../app/wakeLock';
import { WrongPasswordError } from '../storage/envelope';
import type { RecoveryPart } from '../backend/types';
import { partText, readPart } from '../util/recoveryPart';
import { ChoiceField } from './ChoiceField';
import { Caution, Done, ErrorLine } from './Notice';
import { PasswordField } from './PasswordField';
import { PhraseField, phraseWords } from './PhraseField';
import { QrScanner } from './QrScanner';
import { Sheet } from './Sheet';
import { WordGrid } from './WordGrid';

const SPLITS = [
  { value: '2-3', name: '2 of 3', note: 'Three parts, any two bring the wallet back' },
  { value: '3-5', name: '3 of 5', note: 'Five parts, any three bring the wallet back' },
];

export function PartsSheet({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  return (
    <Sheet opened={opened} onClose={onClose} title="Recovery parts">
      {opened && <MakeParts onClose={onClose} />}
    </Sheet>
  );
}

function MakeParts({ onClose }: { onClose: () => void }) {
  const { services, account } = useApp();
  const [choice, setChoice] = useState('2-3');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState<RecoveryPart[] | null>(null);
  const [at, setAt] = useState(0);
  const [stage, setStage] = useState<'make' | 'check' | 'checked'>('make');
  // Handing parts out looks idle to the app: the idle lock waits, and the screen stays on.
  const showing = parts !== null;
  useScreenWakeLock(showing);
  useEffect(() => {
    if (!showing) return;
    services.accounts.holdIdleLock(true, 'parts');
    const hide = () => document.hidden && setParts(null);
    document.addEventListener('visibilitychange', hide);
    return () => {
      services.accounts.holdIdleLock(false, 'parts');
      document.removeEventListener('visibilitychange', hide);
    };
  }, [services, showing]);

  if (!account) return null;
  const [need, of] = choice.split('-').map(Number);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const phrase = await services.accounts.revealPhrase(account.id, password);
      if (!services.core.splitPhrase) throw new Error('This device cannot make recovery parts.');
      setParts(await services.core.splitPhrase(phrase, need, of));
      setAt(0);
    } catch (e) {
      if (e instanceof WrongPasswordError) setPasswordError('Wrong password. Try again.');
      else setError(errorText(e));
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  if (stage === 'checked') {
    return (
      <Stack>
        <Done>These parts bring this wallet back.</Done>
        <Button onClick={onClose}>Done</Button>
      </Stack>
    );
  }
  if (stage === 'check') {
    return (
      <JoinParts
        done="Check"
        onPhrase={async (words) => {
          try {
            await services.accounts.checkSeedPhrase(account.id, words);
          } catch {
            throw new Error('These parts fit together, but they are for another wallet.');
          }
          setStage('checked');
        }}
      />
    );
  }
  if (parts) {
    const part = parts[at];
    const last = at === parts.length - 1;
    return (
      <Stack>
        <PartCard key={part.index} part={part} />
        <Group grow>
          <Button variant="default" disabled={at === 0} onClick={() => setAt(at - 1)}>
            Previous
          </Button>
          {last ? (
            <Button
              onClick={() => {
                setParts(null);
                setStage('check');
              }}
            >
              Check them
            </Button>
          ) : (
            <Button onClick={() => setAt(at + 1)}>Next part</Button>
          )}
        </Group>
      </Stack>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <Stack>
        <Text size="sm">Cut your seed phrase into parts and give them to people you trust. One part alone does nothing. If you lose your phone and your 18 words, the parts bring the wallet back.</Text>
        <ChoiceField label="How many" value={choice} choices={SPLITS} onChoose={setChoice} />
        <Caution>
          Any {need} people who put their parts together can take everything in this wallet. Parts cannot be taken back: to make old ones useless, move your coins to a new wallet.
        </Caution>
        <PasswordField
          label="Password"
          value={password}
          onChange={(e) => {
            setPassword(e.currentTarget.value);
            setPasswordError(null);
          }}
          error={passwordError}
          errorProps={{ role: 'alert' }}
          autoComplete="current-password"
        />
        <Button type="submit" loading={busy} disabled={password === ''}>
          Make the parts
        </Button>
        <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start" onClick={() => setStage('check')}>
          Check parts I already have
        </UnstyledButton>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}

function PartCard({ part }: { part: RecoveryPart }) {
  useSecureScreen();
  const [qr, setQr] = useState('');
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(partText(part), { type: 'image/png', width: 800, margin: 2, errorCorrectionLevel: 'M' }).then((url) => live && setQr(url), () => undefined);
    return () => {
      live = false;
    };
  }, [part]);
  return (
    <Stack gap="sm">
      <Text fw={600} size="lg">
        Part {part.index} of {part.of}
      </Text>
      <Text size="sm">
        For one person. They scan this code with their phone and keep the text, or write down the 18 words with this line: <b>Abyss recovery part {part.index} of {part.of}, {part.need} needed</b>.
      </Text>
      {qr && <img src={qr} alt={`Recovery part ${part.index} as a QR code`} className="vault-part-qr" />}
      <WordGrid words={part.words} />
      <Text size="sm" c="dimmed">
        These are not a seed phrase: on their own they open an empty wallet.
      </Text>
    </Stack>
  );
}

/** Collects parts, scanned, pasted or typed, and hands over the phrase they give back. `onPhrase` may refuse it with an error to show. */
export function JoinParts({ done, onPhrase }: { done: string; onPhrase: (words: string[]) => void | Promise<void> }) {
  const { services } = useApp();
  useSecureScreen();
  const [parts, setParts] = useState<RecoveryPart[]>([]);
  const [scanning, setScanning] = useState(false);
  const [typing, setTyping] = useState(false);
  const [pasted, setPasted] = useState('');
  const [words, setWords] = useState('');
  const [wordsError, setWordsError] = useState<string | null>(null);
  const [number, setNumber] = useState<number | string>('');
  const [needed, setNeeded] = useState<number | string>(2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const need = parts[0]?.need ?? null;
  const add = (part: RecoveryPart) => {
    setError(null);
    if (parts.some((p) => p.index === part.index)) return setError(`Part ${part.index} is already here. Add another one.`);
    if (parts[0]?.set && part.set && parts[0].set !== part.set) return setError('This part was made at another time, so it does not fit the others.');
    setParts([...parts, part]);
    setPasted('');
    setWords('');
    setNumber('');
    setTyping(false);
  };
  const addText = (text: string) => {
    const part = readPart(text);
    if (part) add(part);
    else setError('This is not a recovery part.');
  };
  const addTyped = async () => {
    const typed = phraseWords(words);
    const problem = await services.core.phraseProblem(typed);
    if (problem) return setWordsError(problem.replace(/seed phrase/g, 'part'));
    add({ index: Number(number), of: Math.max(Number(number), Number(needed)), need: need ?? Number(needed), words: typed });
  };
  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!services.core.joinParts) throw new Error('This device cannot read recovery parts.');
      await onPhrase(await services.core.joinParts(parts));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack>
      <Text aria-live="polite">{parts.length === 0 ? 'Add the first part.' : `${parts.length} of ${need} parts added: ${parts.map((p) => `number ${p.index}`).join(', ')}.`}</Text>
      {(need === null || parts.length < need) && !typing && (
        <>
          <Button variant="light" onClick={() => setScanning(true)}>
            Scan a part
          </Button>
          <Textarea label="Or paste a part" value={pasted} autosize minRows={2} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setPasted(e.currentTarget.value)} />
          <Group grow>
            <Button variant="default" onClick={() => setTyping(true)}>
              Type its words
            </Button>
            <Button disabled={pasted.trim() === ''} onClick={() => addText(pasted)}>
              Add
            </Button>
          </Group>
        </>
      )}
      {typing && (
        <Stack>
          <Group grow>
            <NumberInput label="Part number" value={number} min={1} max={20} allowDecimal={false} onChange={setNumber} />
            {need === null && <NumberInput label="Parts needed" value={needed} min={2} max={20} allowDecimal={false} onChange={setNeeded} />}
          </Group>
          <PhraseField label="The part's 18 words" text={words} onText={setWords} error={wordsError} onError={setWordsError} checkPhrase={(w) => services.core.phraseProblem(w)} />
          <Group grow>
            <Button variant="default" onClick={() => setTyping(false)}>
              Cancel
            </Button>
            <Button disabled={!(Number(number) >= 1) || !(Number(needed) >= 2) || phraseWords(words).length !== 18} onClick={() => void addTyped()}>
              Add
            </Button>
          </Group>
        </Stack>
      )}
      {need !== null && parts.length >= need && (
        <Button loading={busy} onClick={() => void join()}>
          {done}
        </Button>
      )}
      {parts.length > 0 && (
        <UnstyledButton
          c="var(--v-accent-text)"
          fz="sm"
          className="vault-tap-link vault-tap-link-start"
          onClick={() => {
            setParts([]);
            setError(null);
          }}
        >
          Start again
        </UnstyledButton>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
      <QrScanner
        opened={scanning}
        onClose={() => setScanning(false)}
        onResult={(text) => {
          setScanning(false);
          addText(text);
        }}
      />
    </Stack>
  );
}
