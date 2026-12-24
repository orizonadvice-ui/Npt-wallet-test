// Send screen: a recipient and an amount (or several, paid by one
// transaction), a fee; validation before a review step; the proof itself
// runs as a job in the app context so it survives this screen being
// unmounted (backgrounding locks the app).

import { YOURSELF } from '../i18n/translate';
import { ActionIcon, Badge, Button, Checkbox, Divider, Group, Input, Paper, Stack, Text, TextInput, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconArrowsExchange, IconCheck, IconCircle, IconCircleCheck, IconCircleDot, IconFingerprint, IconInfoCircle, IconPlus, IconScan, IconUser, IconUsers, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Sheet } from '../components/Sheet';
import { formatNau, NAU_PER_COIN, showBlock, showNau, useApp } from '../app/AppContext';
import { trialsOn } from '../app/vaults';
import { lookUpName, nameIn } from '../app/names';
import { errorText } from '../app/errorText';
import { COINS_AT_ONCE } from '../app/joinCoins';
import { clearSendDraft, keepSendDraft, sendDraft, type ExtraPayee, type SendDraft } from '../app/sendDraft';
import { useGlide } from '../app/glide';
import { DESKTOP } from '../app/platform';
import { iconSection, PHONE, useLayout } from '../app/layout';
import { formatAbout, formatDuration, formatTime, timeAgo } from '../util/time';
import { QUOTE_OLD_MS, useQuote } from '../app/price';
import { decimalsProblem, typedTotalNau } from '../util/amount';
import { fiatOf, fiatOfTyped, fiatParts, formatFiat } from '../util/fiat';
import { cleanNote, givenUpRivals, handOver, MAX_PAYMENTS, paymentsTotalNau, proofEstimate, SEND_NOTE_MAX, RequiresLustrationError, sameSentRecently, SendBusyError, SendUnconfirmedError, type SendStage } from '../app/send';
import { isCancellation } from '../app/passkey';
import { WrongPasswordError } from '../storage/envelope';
import { ContactPicker } from '../components/ContactPicker';
import { Amount } from '../components/Amount';
import { Avatar } from '../components/Avatar';
import { Spoken } from '../components/Spoken';
import { ChoiceField } from '../components/ChoiceField';
import { Caution, Done, ErrorLine, headingNear, Info, WarnLine } from '../components/Notice';
import { notSentReason, PASSKEY_NAME, PREPARING_SEND, PROVING_IS, SENDING_UNTIL_CONFIRMED, SENT_WAITING, sendStageText } from '../app/words';
import { UnansweredSend } from '../components/UnansweredSend';
import { usePendingSends } from '../app/pending';
import { QrScanner } from '../components/QrScanner';
import { PasswordField } from '../components/PasswordField';
import { ContactForm } from './Contacts';
import { abbreviateAddress, addressKindNote, parsePaymentText } from '../util/address';
import { asPaymentText } from '../app/sharedLinks';
import { networkLabel } from '../util/network';
import { confirmsSends, type ContactRecord, type HistoryRecord, type JoinCoins, SendAgain } from '../storage/db';

// Fee presets. Every level clears the default proof-upgrader floor of
// about 0.017 NPT; the spread is for when upgraders or composers have
// transactions to choose between.
const FEE_PRESETS: { value: string; label: string; fee: string }[] = [
  { value: 'low', label: 'Low', fee: '0.1' },
  { value: 'medium', label: 'Medium', fee: '0.3' },
  { value: 'high', label: 'High', fee: '0.5' },
  { value: 'custom', label: 'Custom', fee: '' },
];
/**
 * Below this, nodes usually do not finish proving a send (the proof
 * upgraders' default floor is about 0.017 NPT), so it may never confirm.
 */
const REFILLED = 'The form is filled in again from the send that failed. Nothing was sent.';
const LOW_FEE = '0.02';
const DEFAULT_PRESET = 'medium';
const DEFAULT_FEE = FEE_PRESETS.find((p) => p.value === DEFAULT_PRESET)!.fee;

/**
 * The fee as a share of what it pays for, said once it is over a fifth: the
 * default fee is 60% of a 0.5 NPT send. Figures for reading, not for money.
 */
function feeShareNote(feeNpt: number, amountNpt: number, several: boolean): string | null {
  if (!(feeNpt > 0) || !(amountNpt > 0) || feeNpt <= amountNpt / 5) return null;
  const of = several ? 'the amounts together' : 'the amount';
  return feeNpt > amountNpt ? `The fee is larger than ${of}.` : `The fee is ${Math.round((feeNpt / amountNpt) * 100)}% of ${of}.`;
}

/** A typed amount in NPT, for reading; null when it is not one yet. */
function typedNpt(text: string): number | null {
  const plain = text.replace(/[\s  ]/g, '');
  return /^(\d+(\.\d*)?|\.\d+)$/.test(plain) ? Number(plain) : null;
}
const presetFee = (preset: string, custom: string | undefined) =>
  preset === 'custom' ? (custom ?? '') : (FEE_PRESETS.find((p) => p.value === preset)?.fee ?? DEFAULT_FEE);

type Step = 'form' | 'review';

// Where an amount's or a fee's estimate in another currency sits: under the
// field, and above any error, like the other notes about a field.
const UNDER_THE_FIELD: ('label' | 'input' | 'description' | 'error')[] = ['label', 'input', 'description', 'error'];

/**
 * Choose contact and Scan inside an address field: each fills the field, so
 * they sit in it, as icons named for screen readers and in a tooltip.
 * Choose contact is offered once there is a contact: in a new wallet it
 * would open an empty list. `who` names the recipient when there are several.
 * A press leaves the focus in the field: a field left holding an address
 * turns into a card, which would take these buttons away mid-click.
 */
function FieldActions({ contacts, onPick, onScan, who }: { contacts: boolean; onPick: () => void; onScan: () => void; who: string | null }) {
  return (
    <Group gap={4} wrap="nowrap">
      {contacts && (
        <Tooltip label="Choose contact" interactive>
          <ActionIcon type="button" variant="subtle" size="lg" className="vault-tap" onMouseDown={(e) => e.preventDefault()} onClick={onPick} aria-label={who ? `Choose a contact for ${who}` : 'Choose contact'}>
            <IconUsers size={20} />
          </ActionIcon>
        </Tooltip>
      )}
      <Tooltip label="Scan a QR code" interactive>
        <ActionIcon type="button" variant="subtle" size="lg" className="vault-tap" onMouseDown={(e) => e.preventDefault()} onClick={onScan} aria-label={who ? `Scan a QR code for ${who}` : 'Scan a QR code'}>
          <IconScan size={20} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

/**
 * A recipient once its field holds a whole address and the person has left
 * it: who it is, by the saved contact's name or a request's (said to be
 * unverified), or that no contact has the address, with Change at the end
 * of that line, which brings the field back with the address selected,
 * Choose contact and Scan beside it; under it the address, shortened as
 * everywhere, across the card; and its kind when it is not Standard, as on
 * the review. `who` names it among several, where a heading stands for
 * its label.
 */
function RecipientCard({ address, name, requestName, who, onChange, changeRef }: { address: string; name: string | null; requestName: string | null; who: string | null; onChange: () => void; changeRef: (el: HTMLButtonElement | null) => void }) {
  const labelId = useId();
  const kind = addressKindNote(address);
  const shownName = name ?? requestName;
  return (
    <Input.Wrapper label="Recipient address" labelElement="div" size="md" labelProps={{ id: labelId, className: who ? 'sr-only' : undefined }}>
      <div className="vault-recipient" role="group" aria-labelledby={labelId}>
        {/* A saved contact shows as their circle; any other address as a plain
            one, and a name that came with a request says "unverified". */}
        {name ? (
          <Avatar name={name} address={address} />
        ) : (
          <span className="vault-row-icon out" aria-hidden>
            <IconUser size={20} />
          </span>
        )}
        <div className="vault-recipient-text">
          <div className="vault-recipient-head">
            {shownName ? (
              <div className="vault-recipient-name">
                <Text span fw={600} truncate>
                  <bdi>{shownName}</bdi>
                </Text>
                {/* Never cut off: a link can carry any name. */}
                {!name && (
                  <Text span size="sm" c="dimmed" style={{ flex: 'none' }}>
                    (unverified)
                  </Text>
                )}
              </div>
            ) : (
              <Text span size="sm" c="dimmed">
                Not in your contacts
              </Text>
            )}
            <UnstyledButton ref={changeRef} type="button" onClick={onChange} c="var(--v-accent-text)" fz="sm" className="vault-tap-link" aria-label={who ? `Change ${who}` : 'Change the recipient'}>
              Change
            </UnstyledButton>
          </div>
          <Text ff="monospace" size="sm" c={shownName ? 'dimmed' : undefined}>
            {abbreviateAddress(address)}
          </Text>
          {kind && (
            <Badge size="sm" variant="outline" color="gray" mt={6} className="vault-kind">
              {kind}
            </Badge>
          )}
        </div>
      </div>
    </Input.Wrapper>
  );
}

/** An estimate in another currency under a figure, as under the balance on Home. */
function Estimate({ id, figure, code }: { id?: string; figure: string; code: string }) {
  return (
    <span id={id} className="vault-amount-estimate">
      ≈ <Spoken text={figure} /> <span className="vault-unit">{code}</span>
    </span>
  );
}

interface AmountProps {
  inputRef: (el: HTMLInputElement | null) => void;
  who: string | null;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  error: string | null;
  estimate: { figure: string; code: string } | undefined;
  max: string;
  onMax: () => void;
  maxDisabled: boolean;
}

/**
 * The amount of the recipient being filled in, on a phone: large and centred,
 * the field as wide as what is typed and the unit after it, smaller as the
 * figure grows; under it its estimate in another currency, and the most it
 * can be, which a press fills in.
 */
function AmountHero({ inputRef, who, value, onChange, onBlur, error, estimate, max, onMax, maxDisabled }: AmountProps) {
  const id = useId();
  const estimateId = useId();
  const maxId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <div className="vault-amount-hero">
      <label htmlFor={id} className="sr-only">
        {who ? `Amount for ${who} (NPT)` : 'Amount (NPT)'}
      </label>
      {/* A tap anywhere on the figure or its unit is a tap on the field. */}
      <div className="vault-amount-line" style={{ '--chars': Math.max(4, value.length) } as CSSProperties} onClick={() => input.current?.focus()}>
        <span className="vault-amount-field">
          <span aria-hidden>{value || '0'}</span>
          <input
            id={id}
            ref={(el) => {
              input.current = el;
              inputRef(el);
            }}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            size={1}
            value={value}
            onChange={(e) => onChange(e.currentTarget.value)}
            onBlur={onBlur}
            aria-invalid={error ? true : undefined}
            aria-describedby={[estimate ? estimateId : null, maxId, error ? errorId : null].filter(Boolean).join(' ')}
          />
        </span>
        <span className="vault-amount-unit" aria-hidden>
          NPT
        </span>
      </div>
      <Text size="sm" c="dimmed">
        {estimate && (
          <>
            <Estimate id={estimateId} {...estimate} />
            <span className="vault-amount-dot" aria-hidden>
              {' · '}
            </span>
          </>
        )}
        {/* Its weight sets it apart from the estimate: their colours are too close. */}
        <UnstyledButton type="button" onMouseDown={(e) => e.preventDefault()} onClick={onMax} disabled={maxDisabled} c={maxDisabled ? 'var(--v-faint)' : 'var(--v-accent-text)'} fz="sm" fw={600} className="vault-tap-link">
          <span id={maxId}>
            <Spoken text={max} />
          </span>
        </UnstyledButton>
      </Text>
      {error && (
        <Input.Error id={errorId}>
          <Spoken text={error} />
        </Input.Error>
      )}
    </div>
  );
}

/**
 * The same amount on a card, among fields that each have a label: a field
 * too, labelled, the unit inside it, the most it can be at the label's end,
 * and its estimate and any error under it.
 */
function AmountField({ inputRef, who, value, onChange, onBlur, error, estimate, max, onMax, maxDisabled }: AmountProps) {
  const id = useId();
  const estimateId = useId();
  const maxId = useId();
  const errorId = useId();
  return (
    <div>
      <div className="vault-amount-head">
        <Input.Label htmlFor={id}>
          Amount<span className="sr-only">{who ? ` for ${who}` : ''} (NPT)</span>
        </Input.Label>
        <UnstyledButton type="button" onMouseDown={(e) => e.preventDefault()} onClick={onMax} disabled={maxDisabled} c={maxDisabled ? 'var(--v-faint)' : 'var(--v-accent-text)'} fz="sm" fw={600} className="vault-tap-link">
          <span id={maxId}>
            <Spoken text={max} />
          </span>
        </UnstyledButton>
      </div>
      <Input
        id={id}
        ref={inputRef}
        size="md"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        onBlur={onBlur}
        error={Boolean(error)}
        aria-describedby={[estimate ? estimateId : null, maxId, error ? errorId : null].filter(Boolean).join(' ')}
        rightSection={
          <span className="vault-amount-unit" aria-hidden>
            NPT
          </span>
        }
        rightSectionWidth={56}
        rightSectionPointerEvents="none"
        mt="calc(var(--mantine-spacing-xs) / 2)"
      />
      {estimate && (
        <Text size="sm" mt={6}>
          <Estimate id={estimateId} {...estimate} />
        </Text>
      )}
      {error && (
        <Input.Error id={errorId} mt={6}>
          <Spoken text={error} />
        </Input.Error>
      )}
    </div>
  );
}

/** The amounts as checked: each payment in nau (the first recipient's first), their sum, and the fee. */
interface Totals {
  amountNau: bigint;
  feeNau: bigint;
  feeHigh: boolean;
  feeLow: boolean;
  payments: bigint[];
}

/** A send as reviewed: each payment with its address, typed amount, nau and contact name, and the rest of the form. */
interface Reviewed {
  payees: { address: string; amount: string; nau: bigint; name: string | null }[];
  amountNau: bigint;
  feeNau: bigint;
  fee: string;
  feeHigh: boolean;
  feeLow: boolean;
  note: string | null;
  /** A payment link's name, shown unverified on a send to one recipient. */
  label: string | null;
  /** Sends given up on that may still go through: this send spends a coin of each (givenUpRivals). */
  rivals: HistoryRecord[];
  /** The small coins it joins into one, or null: the core picks. */
  coins: string[] | null;
}

export function Send() {
  const { services, account, balance, utxos, history, online, sync, syncNow, sendJob, screenAwake, startSend, cancelSend, dismissSendJob, dismissLastSend, dismissSendFailure, unanswered } = useApp();
  // The last send's row, which its result here follows: a send the node took, or one that got no answer.
  const sentRow = sendJob?.ending === 'sent' && sendJob.outcome ? history.find((h) => h.kind === 'sent' && h.txid === sendJob.outcome?.txid) : undefined;
  const jobRow = sendJob?.ending === 'unconfirmed' && sendJob.txid ? history.find((h) => h.kind === 'sent' && h.txid === sendJob.txid) : undefined;
  // A send that got no answer, once the node has been asked and does not have it: when that was.
  const unansweredCheckedAt = jobRow && jobRow.status === 'pending' && handOver(jobRow, unanswered) === 'absent' ? (jobRow.mempoolCheckedAt ?? null) : null;
  // Whether an address is this wallet's own, so a send to it says "yourself".
  const { isOwn, sends: pendingSends, onHoldNau } = usePendingSends();
  // Amounts hidden on Home stay hidden here where they are the wallet's own:
  // what is spendable, Max, and a send once it is under way. What the person
  // typed shows, on the form as on the review.
  const hidden = services.settings.hideBalance ?? false;
  const spendableText = `Spendable ${hidden ? '••••' : showNau(balance.spendableNau)} NPT`;
  // The node did not answer as a node at the last sync: sending would fail the same way.
  const nodeDown = sync?.phase === 'error' && sync.nodeDown === true;
  // A mouse or trackpad: a computer, where advice about touching the screen reads as a bug.
  const finePointer = useMediaQuery('(pointer: fine)');
  // Sends go out only once the person confirms with a password or passkey,
  // unless they turned that off for this wallet in Settings. It is asked on
  // the review, before anything starts: the proof is made only after it.
  const confirmEach = confirmsSends(account);
  const location = useLocation();
  const navigate = useNavigate();
  // `link`: a payment link opened from another app or a web page, in the
  // phone app (app/paymentLinks.ts), read below as a scanned code is.
  const arrival = location.state as { recipient?: string; fresh?: boolean; link?: string; refill?: boolean; again?: SendAgain; pick?: { address: string; slot: number } } | null;
  const prefill = arrival?.recipient;
  // "Send to" a contact, a new send by shortcut, or a payment link starts
  // with an empty form: a draft's amount or extra recipients were meant for
  // someone else.
  const draft = account && !prefill && !arrival?.fresh && !arrival?.link ? sendDraft(account.id) : undefined;
  // A contact or the shortcut is read once and taken off its history entry,
  // as a link is further down: what is typed after it is a draft like any
  // other, found again after a lock or on going back.
  useEffect(() => {
    if (arrival?.recipient === undefined && !arrival?.fresh) return;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const [step, setStep] = useState<Step>('form');
  const [recipient, setRecipient] = useState(prefill ?? draft?.recipient ?? '');
  // The last successfully sent recipient, offered for saving as a contact.
  // A send that finished while the app was locked is still offered.
  const [lastRecipient, setLastRecipient] = useState<string | null>(() =>
    sendJob?.done && sendJob.ending === 'sent' && sendJob.request.payments.length === 1 ? sendJob.request.payments[0].recipient.trim().toLowerCase() : null,
  );
  const [savedName, setSavedName] = useState<string | null>(null);
  // From a payment link: its name is shown as unverified and offered as the
  // contact's name after the send; its message fills the note in.
  const [linkMeta, setLinkMeta] = useState<{ label?: string; message?: string } | null>(prefill ? null : (draft?.linkMeta ?? null));
  // A note to self, kept with the send in History on this device only. A
  // request's message replaces it, as the request's amount replaces the
  // amount, and goes with the request when the recipient changes.
  const [note, setNote] = useState(prefill ? '' : (draft?.note ?? ''));
  const filledNote = useRef<string | null>(prefill ? null : (draft?.linkMeta?.message ?? null));
  // Most sends have no note, so its field waits behind "+ Add a note". It
  // shows once asked for, and by itself while it holds text: a request's
  // message, or a draft's note.
  const [noteOpen, setNoteOpen] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);
  const showNote = noteOpen || note !== '';
  // The name a request gave, offered for the contact after the send.
  const [lastLabel, setLastLabel] = useState<string | null>(null);
  // A phone: the review's password field waits for a tap, and Send is the
  // page itself rather than a card.
  const phone = useLayout(PHONE);
  const [saving, setSaving] = useState(false);

  // The wallet's contacts, so an address typed, pasted or scanned into a
  // recipient field is named when it is a saved one: the review is too late
  // to notice that the address is not the one meant.
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  // With the balance shown in another currency, each amount is too: as a
  // check on the NPT typed, never as what is sent. No price, or one over an
  // hour old, shows nothing.
  const quote = useQuote(services.settings.fiatCurrency);
  const estimateOf = (text: string) => {
    const value = quote ? fiatOfTyped(text, quote.price) : null;
    return quote && value !== null ? `≈ ${formatFiat(value, quote.currency)}` : undefined;
  };
  // The same in its two parts, where it sits under a figure.
  const estimatePartsOf = (text: string) => {
    const value = quote ? fiatOfTyped(text, quote.price) : null;
    return quote && value !== null ? fiatParts(value, quote.currency) : undefined;
  };
  const loadContacts = useCallback(() => {
    if (account) void services.contacts.list(account.id).then(setContacts);
  }, [services, account]);
  useEffect(loadContacts, [loadContacts]);
  /** The saved contact's name for an address, or null. */
  const contactName = (address: string): string | null => {
    const wanted = address.trim().toLowerCase();
    return (wanted && contacts.find((c) => c.address === wanted)?.name) || null;
  };
  /** Why a send is short when change of earlier sends is on its way back: what can go now, whose change the rest is, and when it comes. */
  const heldWhy = (feeNau: bigint): string => {
    const one = pendingSends.length === 1 ? pendingSends[0] : null;
    const from = one ? `your ${formatTime(one.timestampMs)} send${one.recipient ? ` to ${contactName(one.recipient) ?? abbreviateAddress(one.recipient)}` : ''}` : 'sends still waiting for a block';
    const back = `comes back once a block confirms ${one ? 'it' : 'them'}, usually within an hour.`;
    if (hidden) return `Part of your balance is change from ${from}, and ${back}`;
    const now = balance.spendableNau > feeNau ? balance.spendableNau - feeNau : 0n;
    return `You can send up to ${showNau(now)} NPT now. Another ${showNau(onHoldNau)} NPT is change from ${from}, and ${back}`;
  };
  // Who a send went to, as every notice about it names them, Home's too:
  // the contact, or the address shortened, and how many more.
  const whoOf = (request: { payments: { recipient: string }[] }): string => {
    const first = request.payments[0]?.recipient.trim() ?? '';
    const others = request.payments.length - 1;
    if (!others && first && isOwn(first)) return YOURSELF;
    const name = contacts.find((c) => c.address === first.toLowerCase())?.name ?? abbreviateAddress(first);
    return others ? `${name} and ${others} more` : name;
  };

  useEffect(() => {
    if (!account || !lastRecipient) return;
    void services.contacts.findByAddress(account.id, lastRecipient).then((c) => setSavedName(c?.name ?? null));
  }, [services, account, lastRecipient]);
  const [amount, setAmount] = useState(draft?.amount ?? '');
  // The fee level is remembered between sends (settings); a custom fee is
  // not. It was typed for one payment, and coming back to find an unusual
  // fee already chosen is how someone pays it twice without meaning to. A
  // draft of this session keeps its own, custom or not.
  const rememberedPreset = services.settings.feePreset && services.settings.feePreset !== 'custom' ? services.settings.feePreset : DEFAULT_PRESET;
  const [feePreset, setFeePreset] = useState(draft?.feePreset ?? rememberedPreset);
  const [fee, setFee] = useState(draft?.fee ?? presetFee(rememberedPreset, undefined));
  // An unusually high fee, or one so low the send may never confirm, must be
  // agreed to on the review sheet, in so many words.
  const [feeAgreed, setFeeAgreed] = useState(false);
  // The sentence behind what is left to spend, opened from its ⓘ on the review.
  const [changeWhy, setChangeWhy] = useState(false);
  // "Max" in exact nau: the shown text has eight decimals and the balance has more.
  // Small coins being joined into one: spent all of them and only them, while the form still says what they come to.
  const [joining, setJoining] = useState<JoinCoins | null>(null);
  const [maxExact, setMaxExact] = useState<{ text: string; nau: bigint } | null>(null);
  const [recipientError, setRecipientError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [feeError, setFeeError] = useState<string | null>(null);
  // Focused when Custom is chosen, for the fee to be typed next; not
  // whenever the field happens to mount.
  const customFeeRef = useRef<HTMLInputElement>(null);
  const feeLevel = FEE_PRESETS.find((p) => p.value === feePreset)?.label;
  const chooseFee = (value: string) => {
    if (value === feePreset) return;
    setFeePreset(value);
    const preset = FEE_PRESETS.find((p) => p.value === value);
    if (preset?.fee) setFee(preset.fee);
    else {
      setFee('');
      setTimeout(() => customFeeRef.current?.focus(), 0);
    }
    if (value !== 'custom') void services.updateSettings({ feePreset: value });
  };
  // The amount fields, by recipient (0 is the first), for where focus goes after a Remove.
  const amountRefs = useRef(new Map<number, HTMLInputElement>());
  // What the review sheet shows and Send sends: one reading of the form,
  // taken when Review was pressed and checked, so that a change made while
  // the checks run cannot pair one recipient with another's amount or name.
  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [askLustration, setAskLustration] = useState(false);
  // Which recipient Scan and Choose contact fill: 0 for the first, else an added one's id.
  const [scanFor, setScanFor] = useState<number | null>(null);
  const [pickFor, setPickFor] = useState<number | null>(null);
  // Recipients after the first. Several payments in one transaction take
  // one proof and one fee, and none has to wait for the change of another.
  const [extras, setExtras] = useState<ExtraPayee[]>(draft?.extras ?? []);
  const nextExtraId = useRef(1 + Math.max(0, ...(draft?.extras ?? []).map((x) => x.id)));
  const updateExtra = (id: number, patch: Partial<ExtraPayee>) => setExtras((all) => all.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const changeAmount = (id: number, value: string) => {
    if (id === 0) {
      setAmount(value);
      setAmountError(null);
    } else updateExtra(id, { amount: value, amountError: null });
  };
  const setAmountErrorOf = (id: number, message: string) => (id === 0 ? setAmountError(message) : updateExtra(id, { amountError: message }));
  // Every recipient, the first held on its own. With several, the one being
  // filled in is open, laid out as a send to one is; the rest are rows, and
  // so is that one once it is whole and the person has left it. A draft
  // comes back open only where it still lacks something.
  const payees = [{ id: 0, recipient, amount, recipientError, amountError }, ...extras];
  const [openId, setOpenId] = useState<number | null>(() => {
    const last = draft?.extras.at(-1);
    if (!draft || !last) return 0;
    return [draft, ...draft.extras].every((p) => p.recipient.trim() !== '' && p.amount.trim() !== '') ? null : last.id;
  });
  const openNow = extras.length === 0 ? 0 : payees.some((p) => p.id === openId) ? openId : null;
  // The address field to take the focus as it comes: a recipient just added,
  // so its fields are where the person is and not somewhere below them
  // unseen, or a card's on Change and the first one's on Clear.
  const focusField = useRef<number | null>(null);
  // The open recipient comes first: what it still needs is said there, so the
  // form never gathers empty rows.
  const addRecipient = async () => {
    const open = payees.find((p) => p.id === openNow);
    if (open) {
      const [addressOk, typed] = await Promise.all([open.id === 0 ? checkRecipient() : checkExtraRecipient(open.id), parsePositive(open.amount, 'amount')]);
      if ('message' in typed) setAmountErrorOf(open.id, typed.message);
      if (!addressOk || 'message' in typed) {
        focusFirstInvalid();
        return;
      }
    }
    const id = nextExtraId.current++;
    focusField.current = id;
    setExtras((all) => [...all, { id, recipient: '', amount: '', recipientError: null, amountError: null }]);
    setOpenId(id);
    // Exact to the last nau only for one recipient: it follows the fee, and
    // the others' amounts are what is typed.
    setMaxExact(null);
  };

  // A recipient field holding a valid address shows it as a card once the
  // person has left it. `editing`: the field they are in, 0 for the first,
  // else an added one's id. The addresses found valid on this network are
  // kept, lower case, so a card shows without waiting on a check it passed.
  const [editing, setEditing] = useState<number | null>(null);
  const [validAddresses, setValidAddresses] = useState<ReadonlySet<string>>(() => new Set());
  const addressList = [recipient, ...extras.map((x) => x.recipient)]
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .join('\n');
  useEffect(() => {
    if (!addressList) return;
    let live = true;
    const all = [...new Set(addressList.split('\n'))];
    void Promise.all(all.map(async (a) => ((await services.core.isValidAddress(a, services.networkName())) ? a : null))).then(
      (found) => {
        const valid = found.filter((a): a is string => a !== null);
        if (live && valid.length > 0) setValidAddresses((known) => (valid.every((a) => known.has(a)) ? known : new Set([...known, ...valid])));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [services, addressList]);
  const asCard = (id: number, address: string, error: string | null) => editing !== id && error === null && validAddresses.has(address.trim().toLowerCase());
  // Where focus goes as a field and its card trade places: into the field
  // (focusField), or to the card's Change once Choose contact or Scan filled
  // it. Their sheet hands focus back to the field as it closes; that is not
  // the person going back into it.
  const focusCard = useRef<number | null>(null);
  const justFilled = useRef<{ id: number; until: number } | null>(null);
  const enterField = (id: number) => {
    const filled = justFilled.current;
    if (filled && filled.id === id && Date.now() < filled.until) return;
    focusCard.current = null;
    setEditing(id);
  };
  const leaveField = (id: number) => setEditing((f) => (f === id ? null : f));
  const filledField = (id: number) => {
    justFilled.current = { id, until: Date.now() + 1000 };
    focusCard.current = id;
    leaveField(id);
  };
  const changeRecipient = (id: number) => {
    focusField.current = id;
    setEditing(id);
  };
  const cardChangeRef = (id: number) => (el: HTMLButtonElement | null) => {
    if (el && focusCard.current === id) {
      focusCard.current = null;
      el.focus();
    }
  };

  // The form as it stands, kept as this wallet's draft when the screen goes.
  const formNow = useRef<SendDraft>({ recipient, amount, extras, feePreset, fee, linkMeta, note });
  formNow.current = { recipient, amount, extras, feePreset, fee, linkMeta, note };
  const draftFor = useRef(account?.id ?? null);
  draftFor.current = account?.id ?? null;
  useEffect(
    () => () => {
      const id = draftFor.current;
      if (!id) return;
      // A form whose send is running is that send, not a draft: kept, it
      // would come back pre-filled after the payment went out. Once the
      // send is recorded, keepSendDraft refuses its form too.
      const job = sendJobRef.current;
      if (job && !job.done) return clearSendDraft(id);
      const f = formNow.current;
      const empty = f.recipient.trim() === '' && f.amount.trim() === '' && f.extras.length === 0;
      if (empty) clearSendDraft(id);
      else keepSendDraft(id, { ...f, extras: f.extras.map((x) => ({ ...x, recipientError: null, amountError: null })) });
    },
    [],
  );

  // Field checks run on blur and again on submit. On blur they judge only
  // what was typed: an empty field is not an error until Review, which then
  // takes the person to it, so nothing turns red on the way to a field. A
  // value in nau, or the message explaining why there is none.
  const parsePositive = async (raw: string, what: string): Promise<{ nau: bigint } | { message: string }> => {
    // A pasted "1 234.5" is fine; spaces (including the narrow ones the app shows) are grouping.
    const text = raw.replace(/[\s\u202F\u00A0]/g, '');
    if (text.trim() === '') return { message: `Enter the ${what}` };
    if (text.trim().startsWith('-')) return { message: `The ${what} must be greater than zero` };
    // No more decimals than the review can show: it must show what is sent.
    const tooPrecise = decimalsProblem(text);
    if (tooPrecise) return { message: tooPrecise };
    let nau: bigint;
    try {
      nau = BigInt(await services.core.parseAmount(text));
    } catch {
      return { message: `The ${what} must be a number, such as 1.5` };
    }
    if (nau <= 0n) return { message: `The ${what} must be greater than zero` };
    return { nau };
  };

  // Why an address cannot be paid, or null. `earlier` holds the addresses
  // above it in the form, lower case: the core pays each address once.
  const addressProblem = async (raw: string, earlier: string[]): Promise<string | null> => {
    const text = raw.trim();
    if (text === '') return 'Enter the recipient address';
    if (/\s/.test(text)) return 'This address has spaces or line breaks in it. Copy it again in one piece.';
    if (!(await services.core.isValidAddress(text, services.networkName()))) return `Not a valid ${networkLabel(services.settings.network)} address`;
    if (earlier.includes(text.toLowerCase())) return 'This address is already paid above. Pay it once, with the amounts together.';
    return null;
  };

  // A link left in a field because it did not read keeps its own message.
  const linkProblem = (text: string) => (/^\s*[a-z]+:/i.test(text) ? (parsePaymentText(asPaymentText(text)).error ?? null) : null);

  // An .npt name typed as the recipient gives way to its address, looked up
  // on the chain; the first recipient's card keeps the name beside it. The
  // person goes on from there: a send never starts on a name still unread.
  const takeName = async (name: string, id: number): Promise<boolean> => {
    const problem = (message: string) => (id === 0 ? setRecipientError(message) : updateExtra(id, { recipientError: message }));
    if (!trialsOn(services.settings)) {
      problem('Paying by name is off for now. Ask for the address.');
      return false;
    }
    try {
      const claim = await lookUpName(services.node(), services.core, name, services.networkName());
      if (!claim) {
        problem(`Nobody has the name ${name}.npt.`);
        return false;
      }
      if (id === 0) {
        setRecipient(claim.address);
        setRecipientError(null);
        setLinkMeta({ label: `${name}.npt` });
      } else updateExtra(id, { recipient: claim.address, recipientError: null });
      setFormSaid(`${name}.npt was found on the chain.`);
    } catch (e) {
      problem(errorText(e));
    }
    return false;
  };

  const checkRecipient = async (leaving = false): Promise<boolean> => {
    const name = nameIn(recipient);
    if (name) return takeName(name, 0);
    const empty = recipient.trim() === '';
    const message = empty && leaving ? null : empty && extras.length > 0 ? 'Enter the address, or remove this recipient' : (linkProblem(recipient) ?? (await addressProblem(recipient, [])));
    setRecipientError(message);
    return message === null;
  };

  const checkExtraRecipient = async (id: number, leaving = false): Promise<boolean> => {
    const at = extras.findIndex((x) => x.id === id);
    if (at < 0) return true;
    const name = nameIn(extras[at].recipient);
    if (name) return takeName(name, id);
    const earlier = [recipient, ...extras.slice(0, at).map((x) => x.recipient)].map((a) => a.trim().toLowerCase());
    const empty = extras[at].recipient.trim() === '';
    const message = empty ? (leaving ? null : 'Enter the address, or remove this recipient') : (linkProblem(extras[at].recipient) ?? (await addressProblem(extras[at].recipient, earlier)));
    updateExtra(id, { recipientError: message });
    return message === null;
  };

  // Every amount and the fee, against the spendable balance. On leaving a
  // field (`leaving`) an amount or a fee that is still empty is not an error
  // yet: the person may be on the way to it.
  const checkAmounts = async (leaving = false): Promise<{ ok: boolean; totals: Totals | null; bad: number[] }> => {
    const typed = await parsePositive(amount, 'amount');
    // Max means everything: the exact figure, not the eight decimals on screen.
    const a = maxExact && extras.length === 0 && maxExact.text === amount && 'nau' in typed ? { nau: maxExact.nau } : typed;
    const more = await Promise.all(extras.map((x) => parsePositive(x.amount, 'amount')));
    const f = await parsePositive(fee, 'fee');
    const messageOf = (text: string, parsed: { nau: bigint } | { message: string }) => {
      if (!('message' in parsed)) return null;
      if (text.trim() !== '') return parsed.message;
      return leaving ? null : extras.length > 0 ? 'Enter the amount, or remove this recipient' : parsed.message;
    };
    let amountMessage = messageOf(amount, a);
    const moreMessages = more.map((m, i) => messageOf(extras[i].amount, m));
    const feeMessage = 'message' in f ? (leaving && fee.trim() === '' ? null : f.message) : null;
    const parsed = [a, ...more];
    let totals: Totals | null = null;
    if (parsed.every((p) => 'nau' in p) && 'nau' in f) {
      const payments = parsed.map((p) => (p as { nau: bigint }).nau);
      const total = payments.reduce((sum, n) => sum + n, 0n);
      if (total + f.nau > balance.spendableNau) {
        // The figure itself only while amounts are shown.
        const spendable = hidden ? 'the spendable balance' : `the spendable balance of ${showNau(balance.spendableNau)} NPT`;
        // Said at the recipient open, the one being typed in, or the last.
        const at = openNow === null ? extras.length - 1 : extras.findIndex((x) => x.id === openNow);
        // Short only by change on its way back: what can go now, and when the rest comes.
        const held = onHoldNau > 0n && total + f.nau <= balance.spendableNau + onHoldNau ? heldWhy(f.nau) : null;
        if (extras.length === 0) amountMessage = held ?? `Amount plus fee exceeds ${spendable}`;
        else if (at < 0) amountMessage = held ?? `The amounts plus the fee exceed ${spendable}`;
        else moreMessages[at] = held ?? `The amounts plus the fee exceed ${spendable}`;
      } else {
        // Unusual: more than 1 NPT, or more than the payments themselves and above every preset.
        const one = BigInt(await services.core.parseAmount('1'));
        const topPreset = BigInt(await services.core.parseAmount(FEE_PRESETS.reduce((m, p) => (Number(p.fee) > Number(m) ? p.fee : m), '0')));
        const feeHigh = f.nau > one || (f.nau > total && f.nau > topPreset);
        const feeLow = f.nau < BigInt(await services.core.parseAmount(LOW_FEE));
        totals = { amountNau: total, feeNau: f.nau, feeHigh, feeLow, payments };
      }
    }
    setAmountError(amountMessage);
    setExtras((all) => all.map((x, i) => ({ ...x, amountError: moreMessages[i] ?? null })));
    setFeeError(feeMessage);
    const bad = [...(amountMessage ? [0] : []), ...extras.filter((_, i) => moreMessages[i]).map((x) => x.id)];
    return { ok: amountMessage === null && feeMessage === null && moreMessages.every((m) => m === null), totals, bad };
  };

  // Everything spendable minus the current fee and what the others get; the fee must parse first.
  const sendAll = async () => {
    const f = await parsePositive(fee, 'fee');
    if ('message' in f) {
      setFeeError(f.message);
      return;
    }
    const others = typedTotalNau(payees.filter((p) => p.id !== openNow).map((p) => p.amount), NAU_PER_COIN) ?? 0n;
    const from = joining ? joining.sumNau : balance.spendableNau;
    const max = from - f.nau - others;
    if (max <= 0n) {
      const spendable = hidden ? 'the spendable balance' : `the spendable balance of ${showNau(balance.spendableNau)} NPT`;
      setAmountErrorOf(openNow ?? 0, others > 0n ? `The fee and the other amounts take all of ${spendable}` : `The fee alone exceeds ${spendable}`);
      return;
    }
    const text = formatNau(max);
    changeAmount(openNow ?? 0, text);
    if (extras.length === 0) setMaxExact({ text, nau: max });
  };

  const formRef = useRef<HTMLFormElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  useGlide(formRef, cardRef, '.vault-send-form > .mantine-Stack-root > *, .vault-payees > *, .vault-send-first > *, .vault-amount-line');
  const [reviewing, setReviewing] = useState(false);
  // What stands in the way gets the focus: it may be below the fold.
  const focusFirstInvalid = () =>
    setTimeout(() => {
      const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      first?.focus();
      first?.scrollIntoView({ block: 'center' });
    }, 0);
  const review = async () => {
    if (reviewing) return;
    setReviewing(true);
    try {
      // The form as it was pressed, which the checks below judge too: what
      // they pass is what the review shows, whatever changes meanwhile.
      const form = { recipient, amount, extras, fee, note, linkMeta };
      const [amounts, addressesOk] = await Promise.all([checkAmounts(), Promise.all([checkRecipient(), ...extras.map((x) => checkExtraRecipient(x.id))])]);
      const totals = amounts.totals;
      if (!amounts.ok || !totals || !addressesOk.every(Boolean)) {
        // Review stays pressable, so what stands in its way is shown: the
        // first recipient it concerns opens.
        const first = payees.find((p, i) => !addressesOk[i] || amounts.bad.includes(p.id));
        if (first) setOpenId(first.id);
        focusFirstInvalid();
        return;
      }
      const addresses = [form.recipient, ...form.extras.map((x) => x.recipient)].map((a) => a.trim());
      const typed = [form.amount, ...form.extras.map((x) => x.amount)].map((a) => a.trim());
      const names = await Promise.all(addresses.map(async (a) => (account ? ((await services.contacts.findByAddress(account.id, a))?.name ?? null) : null)));
      const free = new Set(utxos.filter((u) => u.spentHeight === null && u.pendingTxid === null).map((u) => u.hash));
      const spent = new Set(utxos.filter((u) => u.spentHeight !== null).map((u) => u.hash));
      setReviewed({
        payees: addresses.map((address, i) => ({ address, amount: typed[i], nau: totals.payments[i], name: names[i] })),
        amountNau: totals.amountNau,
        feeNau: totals.feeNau,
        fee: form.fee.trim(),
        feeHigh: totals.feeHigh,
        feeLow: totals.feeLow,
        note: cleanNote(form.note) || null,
        label: form.linkMeta?.label ?? null,
        rivals: givenUpRivals(history, free, (coin) => spent.has(coin)),
        coins: joining && totals.amountNau + totals.feeNau === joining.sumNau ? joining.coins : null,
      });
      setFeeAgreed(false);
      setStep('review');
    } finally {
      setReviewing(false);
    }
  };

  // A second tap while the first is being taken up does nothing at all.
  const [starting, setStarting] = useState(false);
  // The password or passkey, asked on the review before the send starts.
  // Once given it holds until the review closes, so a send that turns out
  // to need its coins published ("Send anyway") is not asked again.
  const [approvedHere, setApprovedHere] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  // The checkbox that agrees to an unusual fee, and what Send says there while it is not ticked.
  const feeBox = useRef<HTMLInputElement>(null);
  const [feeAgreeError, setFeeAgreeError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [passkeyOffered, setPasskeyOffered] = useState<boolean | null>(null);
  useEffect(() => {
    void services.accounts.passkeySupported().then(setPasskeyOffered, () => setPasskeyOffered(false));
  }, [services]);
  const hasPasskey = Boolean(account?.passkey) && passkeyOffered === true;
  useEffect(() => {
    if (step === 'review') return;
    setApprovedHere(false);
    setPassword('');
    setPasswordError(null);
    setPasskeyError(null);
    setFeeAgreeError(null);
    setChangeWhy(false);
    // Consent to publish the coins is given on the review it was asked on.
    setAskLustration(false);
  }, [step]);
  const needsApproval = confirmEach && !approvedHere;
  // An unusually high or low fee goes out only once agreed to, however the send is started.
  const feeNeedsAgreement = Boolean(reviewed && (reviewed.feeHigh || reviewed.feeLow) && !feeAgreed);
  // Pressed before that, Send says so at the checkbox rather than stay disabled without a reason.
  const feeNotAgreed = () => {
    if (!feeNeedsAgreement) return false;
    setFeeAgreeError('Tick this box to send with this fee');
    feeBox.current?.focus();
    return true;
  };
  const send = async (acceptLustration: boolean) => {
    if (!account || starting || running || !reviewed || feeNeedsAgreement) return;
    const sending = reviewed;
    setStarting(true);
    setAskLustration(false);
    try {
      // Saving as a contact is offered after a send to one recipient.
      const sentTo = sending.payees.length === 1 ? sending.payees[0].address.toLowerCase() : null;
      // The exact figures the review sheet showed go with the request, so the
      // core sends those and never parses the texts a second time, its own way.
      await startSend(
        {
          payments: sending.payees.map((p) => ({ recipient: p.address, amount: p.amount, amount_nau: p.nau.toString() })),
          fee: sending.fee,
          accept_lustration: acceptLustration,
          fee_nau: sending.feeNau.toString(),
          ...(sending.coins ? { coins: sending.coins } : {}),
        },
        sending.note,
        { rivals: sending.rivals },
      );
      setLastRecipient(sentTo);
      setLastLabel(sentTo && sending.label ? sending.label : null);
      setRecipient('');
      setAmount('');
      setExtras([]);
      setLinkMeta(null);
      setNote('');
      setNoteOpen(false);
      filledNote.current = null;
      setReviewed(null);
      setStep('form');
    } catch (e) {
      if (e instanceof SendBusyError) return;
      if (e instanceof RequiresLustrationError) {
        dismissSendJob();
        setAskLustration(true);
      } else if (e instanceof SendUnconfirmedError) {
        // It may have gone through: the filled form would make paying twice
        // two taps away. It is in History, and the notice says so.
        setRecipient('');
        setAmount('');
        setExtras([]);
        setLinkMeta(null);
        setNote('');
        setNoteOpen(false);
        filledNote.current = null;
        setReviewed(null);
        setStep('form');
      } else {
        // The failure notice lives on the form.
        setStep('form');
      }
    } finally {
      setStarting(false);
    }
  };

  // The password, checked before anything starts; a wrong one is said at the field.
  const confirmWithPassword = async () => {
    if (!account || feeNotAgreed()) return;
    if (!password) {
      setPasswordError('Enter your password to send');
      passwordField.current?.focus();
      return;
    }
    setChecking(true);
    setPasswordError(null);
    let ok = false;
    try {
      await services.accounts.verifyPassword(account.id, password);
      ok = true;
    } catch (e) {
      setPasswordError(e instanceof WrongPasswordError ? 'Wrong password. Try again.' : errorText(e));
    } finally {
      setChecking(false);
    }
    if (!ok) return;
    setPassword('');
    setApprovedHere(true);
    await send(askLustration);
  };
  // The passkey, likewise. Closing its sheet is a choice, not an error: the password is there instead.
  const confirmWithPasskey = async () => {
    if (!account || feeNotAgreed()) return;
    setPasskeyBusy(true);
    setPasskeyError(null);
    let ok = false;
    try {
      await services.accounts.verifyPasskey(account.id);
      ok = true;
    } catch (e) {
      if (!isCancellation(e)) setPasskeyError(errorText(e));
    } finally {
      setPasskeyBusy(false);
    }
    if (!ok) return;
    setApprovedHere(true);
    await send(askLustration);
  };

  // `typed`: the text came through the field itself. One that does not read
  // stays there, with its message, to be seen and corrected.
  const applyText = useCallback(
    (text: string, typed = false) => {
      const parsed = parsePaymentText(asPaymentText(text));
      if (parsed.error) {
        if (typed) setRecipient(text);
        setRecipientError(parsed.error);
        return;
      }
      setRecipient(parsed.address);
      setRecipientError(null);
      if (parsed.amount) setAmount(parsed.amount);
      setLinkMeta(parsed.label || parsed.message ? { label: parsed.label, message: parsed.message } : null);
      // A request fills the form from itself: its message replaces the note.
      // Without one, a note the person wrote stays; one an earlier request filled in goes.
      // What an earlier request filled in is read now: the update runs later, after the ref has moved on.
      const message = parsed.message ? cleanNote(parsed.message) : '';
      const earlier = filledNote.current;
      setNote((current) => (message ? message : current === earlier ? '' : current));
      filledNote.current = message || null;
    },
    [],
  );
  // A contact chosen for a recipient: in the picker, or saved in Contacts
  // after the picker led there. A link's name and note were for the link's
  // address: they say nothing about this contact.
  const pickContact = (target: number, address: string) => {
    filledField(target);
    if (target !== 0) {
      updateExtra(target, { recipient: address, recipientError: null });
      return;
    }
    setRecipient(address);
    setRecipientError(null);
    dropRequest();
  };
  // The request no longer applies (another recipient): its name goes, and
  // its message too while the note is still the one it filled in.
  const dropRequest = () => {
    setLinkMeta(null);
    const earlier = filledNote.current;
    setNote((current) => (current === earlier ? '' : current));
    filledNote.current = null;
  };

  // A recipient taken out, the first like any other: the next one takes its
  // place, and a request that came with it goes. Its button goes too, so
  // focus goes to the amount before it.
  const removeRecipient = (id: number) => {
    const at = extras.findIndex((x) => x.id === id);
    if (at < 0) {
      const [next, ...rest] = extras;
      setRecipient(next.recipient);
      setRecipientError(next.recipientError);
      setAmount(next.amount);
      setAmountError(next.amountError);
      setExtras(rest);
      dropRequest();
    } else setExtras((all) => all.filter((x) => x.id !== id));
    const before = at > 0 ? extras[at - 1].id : 0;
    setOpenId(before);
    setEditing(null);
    setTimeout(() => amountRefs.current.get(before)?.focus(), 0);
  };
  // A whole recipient settles into its row once the focus has left it, as an
  // address turns into a card. The form moves up as it does, so that waits for
  // any press to land, and it does not happen under a contact or scan sheet.
  const pressing = useRef(false);
  useEffect(() => {
    const down = () => {
      pressing.current = true;
    };
    const up = () => {
      pressing.current = false;
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);
  const canSettle = useRef<(id: number) => boolean>(() => false);
  canSettle.current = (id) => {
    const p = payees.find((x) => x.id === id);
    if (!p || openNow !== id || extras.length === 0 || pickFor !== null || scanFor !== null) return false;
    if (formRef.current?.querySelector('.vault-payee-open')?.contains(document.activeElement)) return false;
    return p.recipientError === null && p.amountError === null && validAddresses.has(p.recipient.trim().toLowerCase()) && (typedTotalNau([p.amount], NAU_PER_COIN) ?? 0n) > 0n;
  };
  const settleOpen = async (id: number) => {
    const { bad } = await checkAmounts(true);
    if (bad.includes(id)) return;
    const settle = () => {
      setTimeout(() => {
        if (canSettle.current(id)) setOpenId(null);
      }, 120);
    };
    if (pressing.current) window.addEventListener('pointerup', settle, { once: true });
    else settle();
  };
  // Opening one folds the other; one with nothing in it yet goes rather than
  // stay as an empty row. Focus goes to what is most likely to change: the
  // amount, or the address while there is none.
  const openRecipient = (id: number) => {
    const open = payees.find((p) => p.id === openNow);
    if (open && open.id !== 0 && open.recipient.trim() === '' && open.amount.trim() === '') setExtras((all) => all.filter((x) => x.id !== open.id));
    setOpenId(id);
    setEditing(null);
    if (payees.find((p) => p.id === id)?.recipient.trim() === '') focusField.current = id;
    else setTimeout(() => amountRefs.current.get(id)?.focus(), 0);
  };

  // A link for an added recipient gives its address and amount. The name
  // and note a link can carry are shown for the first recipient only.
  const applyExtraText = (id: number, text: string, typed = false) => {
    const parsed = parsePaymentText(asPaymentText(text));
    if (parsed.error) {
      updateExtra(id, { recipientError: parsed.error, ...(typed ? { recipient: text } : {}) });
      return;
    }
    updateExtra(id, { recipient: parsed.address, recipientError: null, ...(parsed.amount ? { amount: parsed.amount, amountError: null } : {}) });
  };

  const [formSaid, setFormSaid] = useState('');
  // Why Review waits is said when it starts to: the caution under the form is only seen.
  const waitReason = !online ? 'You are offline. Review works again once you are back online.' : nodeDown ? 'The node is not answering, so sending has to wait.' : '';
  useEffect(() => {
    if (waitReason) setFormSaid(waitReason);
  }, [waitReason]);
  const onScanned = (text: string) => {
    const target = scanFor;
    setScanFor(null);
    filledField(target ?? 0);
    const first = target === null || target === 0;
    if (first) applyText(text);
    else applyExtraText(target, text);
    // Said as it went: a code that is not a request fills nothing.
    const parsed = parsePaymentText(asPaymentText(text));
    const filled = parsed.amount ? 'Address and amount' : 'Address';
    setFormSaid(parsed.error ? `The QR code was not used. ${parsed.error}` : first ? `${filled} filled from the QR code.` : `${filled} of recipient ${extras.findIndex((x) => x.id === target) + 2} filled from the QR code.`);
  };

  // Clear starts the form over: every recipient and amount, the added ones,
  // a request's name, the note, and a custom fee, back to the usual level
  // (Low, Medium and High are a setting, kept between sends). One tap and no
  // dialog: it can be pressed only while the form holds something, away from
  // Review, and touches nothing sent or saved. Focus goes to the recipient,
  // where the form starts again, not to a button that can no longer be pressed.
  const recipientRef = useRef<HTMLInputElement>(null);
  // The fee against the amounts typed, said while its choices are open.
  const typedAmounts = [amount, ...extras.map((x) => x.amount)].map(typedNpt);
  const formFeeNote = typedAmounts.every((n) => n !== null) ? feeShareNote(typedNpt(fee) ?? 0, typedAmounts.reduce<number>((sum, n) => sum + (n ?? 0), 0), extras.length > 0) : null;
  const hasContent = recipient.trim() !== '' || amount.trim() !== '' || extras.length > 0 || note.trim() !== '' || feePreset === 'custom';
  const clearForm = () => {
    setRecipient('');
    setRecipientError(null);
    setAmount('');
    setAmountError(null);
    setExtras([]);
    setLinkMeta(null);
    setNote('');
    setNoteOpen(false);
    filledNote.current = null;
    if (feePreset === 'custom') {
      setFeePreset(rememberedPreset);
      setFee(presetFee(rememberedPreset, undefined));
    }
    setFeeError(null);
    setMaxExact(null);
    setJoining(null);
    setFeeAgreed(false);
    setAskLustration(false);
    setReviewed(null);
    setFormSaid('Form cleared.');
    // A card or a row gives way to the empty field, which takes the focus as it comes.
    focusField.current = 0;
    recipientRef.current?.focus();
  };

  // A payment link opened from elsewhere: the form starts over from it, as
  // from a scanned code, and a review open for an earlier send closes.
  // Nothing goes out without the review. Each link once: read, it is taken
  // off its history entry, so neither Back nor Send coming back after an
  // unlock fills in a request that may already be paid.
  // A finished send's result gives way to it, so the request is not hidden
  // behind a tick for another payment; one that comes while a send runs
  // waits, and opens when that send's result is put away.
  const linkRead = useRef<string | null>(null);
  const [waitingLink, setWaitingLink] = useState<string | null>(null);
  const openLink = (link: string) => {
    setStep('form');
    clearForm();
    applyText(link);
    setFormSaid('Filled in from the payment link.');
  };
  useEffect(() => {
    const link = arrival?.link;
    if (!link || linkRead.current === location.key) return;
    linkRead.current = location.key;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    if (sendJob && !sendJob.done) {
      setWaitingLink(link);
      return;
    }
    if (sendJob?.done) dismissResult();
    openLink(link);
    // The form's own helpers, as they are now; the arrival is what counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // A finished job's notice belongs to this visit; leaving the screen
  // clears it. Locking unmounts the screen too, and there the notice is kept:
  // a send that ended while the app locked must still say how it ended.
  useEffect(() => {
    return () => {
      const job = sendJobRef.current;
      if (!job?.done || services.accounts.currentAccountId === null) return;
      // Seen here, so Home need not say it again. A send the node never
      // answered about keeps its note there until its row settles.
      if (job.ending === 'sent') dismissLastSend();
      dismissSendJob();
    };
  }, [dismissSendJob, dismissLastSend, services]);
  const sendJobRef = useRef(sendJob);
  sendJobRef.current = sendJob;

  // Max follows the fee: chosen, it means everything, whatever the fee.
  const feeSeen = useRef(fee);
  useEffect(() => {
    if (feeSeen.current === fee) return;
    feeSeen.current = fee;
    // A custom fee is being typed: half a number would read as an error.
    // It is followed when the field is left.
    if (feePreset === 'custom') return;
    if (maxExact && extras.length === 0 && amount === maxExact.text) void sendAll();
    // Only a change of fee re-runs it; the rest is read as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fee]);

  // Stopping throws the proof away, so it is asked first.
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!sendJob || sendJob.done) setStopping(false);
  }, [sendJob]);

  // Focus follows the screen: to the proving view's first line when it
  // starts, and to the result when it ends.
  const runningTitle = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const isRunning = Boolean(sendJob && !sendJob.done);
  const isDone = Boolean(sendJob?.done && sendJob.ending);
  useEffect(() => {
    if (isRunning) runningTitle.current?.focus();
  }, [isRunning]);
  useEffect(() => {
    if (!isDone) return;
    // After the review dialog has closed and handed focus back, or it
    // would take the focus straight back from the result.
    const t = setTimeout(() => resultRef.current?.focus(), 300);
    return () => clearTimeout(t);
  }, [isDone]);
  // One dismiss clears the result here and its note on Home.
  const dismissResult = () => {
    if (sendJob?.ending === 'sent' || sendJob?.ending === 'unconfirmed') dismissLastSend();
    if (sendJob?.ending === 'failed') dismissSendFailure();
    dismissSendJob();
    if (waitingLink) {
      setWaitingLink(null);
      openLink(waitingLink);
    }
  };
  // A send that failed sent nothing: its form comes back on request, for
  // another try, through the review and the password again.
  const fillAgain = (again: SendAgain) => {
    const [first, ...rest] = again.payments;
    clearForm();
    setRecipient(first?.recipient ?? '');
    setAmount(first?.amount ?? '');
    setExtras(rest.map((p) => ({ id: nextExtraId.current++, recipient: p.recipient, amount: p.amount, recipientError: null, amountError: null })));
    setOpenId(null);
    setFeePreset(FEE_PRESETS.find((p) => p.fee === again.fee)?.value ?? 'custom');
    setFee(again.fee);
    setNote(again.note ?? '');
    if (again.join) {
      setJoining(again.join);
      setMaxExact({ text: again.payments[0].amount, nau: again.join.sumNau - (typedTotalNau([again.fee], NAU_PER_COIN) ?? 0n) });
    }
  };
  const refill = () => {
    if (sendJob?.ending !== 'failed') return;
    fillAgain({ payments: sendJob.request.payments, fee: sendJob.request.fee, note: sendJob.note });
    dismissResult();
    setFormSaid(REFILLED);
  };
  // A contact saved in Contacts, which the picker led to, comes back into the field that opened the picker; the rest of the form stays.
  useEffect(() => {
    const pick = arrival?.pick;
    if (!pick) return;
    pickContact(extras.some((x) => x.id === pick.slot) ? pick.slot : 0, pick.address);
    setFormSaid('The new contact is filled in.');
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  // Home's "Fill in the form again" lands here: with the form its note kept, or the send still in memory.
  useEffect(() => {
    if (arrival?.again) {
      fillAgain(arrival.again);
      if (!arrival.again.join) setFormSaid(REFILLED);
    } else if (arrival?.refill) refill();
    else return;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const maxFollowsFee = () => Boolean(maxExact && extras.length === 0 && amount === maxExact.text);
  // Whether the form still states the send that failed: then there is
  // nothing to fill in again, and what the node needs is offered in its place.
  const failed = sendJob?.done && sendJob.ending === 'failed' ? sendJob : null;
  const holdsFailed =
    failed !== null &&
    failed.request.payments.length === payees.length &&
    failed.request.payments.every((p, i) => p.recipient.trim().toLowerCase() === payees[i].recipient.trim().toLowerCase() && p.amount.trim() === payees[i].amount.trim()) &&
    failed.request.fee.trim() === fee.trim() &&
    (failed.note ?? '') === cleanNote(note);
  const nodeInFailure = holdsFailed && online && nodeDown;

  const running = Boolean(sendJob && !sendJob.done);
  // Stop is offered from the first moment, as a slow node can keep the coins
  // step going for minutes, and no longer once the proof is being handed
  // over. Its question goes with the offer.
  const stoppable = running && sendJob?.progress.stage !== 'confirming' && sendJob?.progress.stage !== 'submitting';
  useEffect(() => {
    if (!stoppable) setConfirmStop(false);
  }, [stoppable]);
  // A send the node took shows on its own until Done, in place of the form.
  const sentShown = Boolean(sendJob?.done && sendJob.ending === 'sent' && sendJob.outcome);
  // The circle the review showed: the contact a send pays, or a plain one
  // for any other address, yourself, or several recipients.
  const circleOf = (request: { payments: { recipient: string }[] }, badge: ReactNode) => {
    const to = request.payments.length === 1 ? request.payments[0].recipient.trim() : null;
    const name = to ? contactName(to) : null;
    if (to && name) return <Avatar big name={name} address={to} badge={badge} />;
    return (
      <span className="vault-row-icon out big" aria-hidden>
        {to === null ? <IconUsers size={20} /> : isOwn(to) ? <IconArrowsExchange size={20} /> : <IconUser size={20} />}
        {badge && <span className="vault-avatar-badge">{badge}</span>}
      </span>
    );
  };
  const proving = sendJob?.progress.stage === 'proving';
  // The prover reports only between sub-proofs, which take minutes, so the
  // elapsed time shown is the wall clock since proving started (kept on the
  // job, so it survives leaving this screen), ticking.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!proving) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [proving]);
  const provingSeconds = sendJob?.provingSince ? Math.max(0, Math.round((now - sendJob.provingSince) / 1000)) : 0;
  // How long the last proof on this device took, when it went through: a
  // better guide than any figure measured elsewhere.
  const estimate = proofEstimate(services.settings.lastProving, sendJob?.progress.inputs);

  if (running && sendJob) {
    // The review's composition, kept while the send is made: who, ringed by
    // a turning line while it is made, and how much, then one line on what is
    // happening and how long is left, and the steps. Stop is quiet, at the
    // foot. The sent moment takes the same places, so nothing moves when it
    // comes.
    const request = sendJob.request;
    const stage = sendJob.progress.stage;
    const handing = stage === 'confirming' || stage === 'offline' || stage === 'submitting';
    // Time left from this device's last proof, until the proof runs past it.
    const left = estimate !== null && provingSeconds < estimate ? estimate - provingSeconds : null;
    const line = proving ? `Proving on this device · ${left !== null ? `${formatAbout(left)} left` : `${formatDuration(provingSeconds)} so far`}` : stage === 'offline' ? 'Offline: it goes to the node once you are back online' : handing ? 'Handing it to the node' : PREPARING_SEND;
    return (
      <Paper className={phone ? 'vault-send-bare' : undefined} p={phone ? 0 : undefined}>
        <Stack>
          <div className="vault-send-head">
            <Title order={2} className="vault-eyebrow">
              Send
            </Title>
          </div>
          <div className="vault-send-result">
            <div className="vault-sent">
              <div className="vault-receipt vault-sent-what">
                <SendRing whole={handing}>{circleOf(sendJob.request, null)}</SendRing>
                <Text component="h3" fz="md" fw={600} tabIndex={-1} ref={runningTitle}>
                  Sending to <bdi>{whoOf(request)}</bdi>
                </Text>
                <div className="vault-receipt-amount">
                  <Amount nau={paymentsTotalNau(request)} hidden={hidden} />
                </div>
                <Text size="sm" c="dimmed" className="vault-tabular">
                  <Spoken text={line} />
                </Text>
                <SendProgressSteps stage={stage} />
                {/* Why the steps started over, when they did: a block arrived. */}
                {sendJob.progress.note && <WarnLine mt={4}>{sendJob.progress.note}</WarnLine>}
              </div>
              <div className="vault-sent-foot">
                {/* What the wait is for. Once the proof is made it is no longer said, and keeps its room so nothing moves. */}
                <Text size="sm" c="dimmed" aria-hidden={handing || undefined} style={handing ? { visibility: 'hidden' } : undefined}>
                  {PROVING_IS}
                </Text>
                <Text size="sm" c="dimmed">
                  {screenAwake === 'refused'
                    ? DESKTOP
                      ? 'This computer may go to sleep. Keep the app running and the computer awake until this finishes: sleep pauses the send.'
                      : finePointer
                        ? 'This browser may let the computer go to sleep. Keep this tab open and the computer awake until this finishes: sleep pauses the send.'
                        : 'This device would not keep the screen on. Keep the app open and touch the screen now and then until this finishes: a locked phone pauses the send.'
                    : DESKTOP
                      ? 'Keep the app running until this finishes.'
                      : 'Keep the app open and in front until this finishes. You can use its other screens; leaving the app pauses the send.'}
                </Text>
                {waitingLink && <Text size="sm">A payment request is waiting: it opens when this send ends.</Text>}
                {stoppable && (
                  <UnstyledButton type="button" onClick={() => setConfirmStop(true)} disabled={stopping} c="var(--v-danger-text)" fw={600} className="vault-tap-link">
                    {stopping ? 'Stopping…' : 'Stop'}
                  </UnstyledButton>
                )}
              </div>
            </div>
          </div>
          {/* The step under way, and why the steps started over, said as they change. */}
          <div className="sr-only" aria-live="polite">
            {sendStageText(stage, true)}. {sendJob.progress.note}
          </div>
        </Stack>
        <Sheet opened={confirmStop} onClose={() => setConfirmStop(false)} title="Stop this send?">
          <Stack>
            <Text size="sm">
              {provingSeconds > 0 && (
                <>
                  What it has done so far (<Spoken text={formatDuration(provingSeconds)} />) is lost.{' '}
                </>
              )}
              Nothing has been sent.
            </Text>
            <Group grow>
              <Button variant="default" onClick={() => setConfirmStop(false)}>
                Keep going
              </Button>
              <Button
                color="red"
                onClick={() => {
                  setConfirmStop(false);
                  setStopping(true);
                  cancelSend();
                }}
              >
                Stop
              </Button>
            </Group>
          </Stack>
        </Sheet>
      </Paper>
    );
  }

  // One structure at every size: who, how much, the fee, Review. With several
  // recipients the one open keeps that shape, and a Total joins the fee.
  const hero = extras.length === 0;

  // The review is a sheet over the form, so the form stays in view and
  // "Edit" is a step back rather than a screen change. It stays away while
  // the send it started ends: History already holds that send by then, and
  // the review would warn of it as an earlier one.
  let reviewSheet: ReactNode = null;
  if (step === 'review' && reviewed && !starting) {
    const totalNau = reviewed.amountNau + reviewed.feeNau;
    const { payees } = reviewed;
    const reviewFeeNote = feeShareNote(Number(reviewed.feeNau), Number(reviewed.amountNau), payees.length > 1);
    const kind = addressKindNote(payees[0].address);
    const reviewName = payees[0].name;
    // Agreeing to the fee comes before the password, so it takes the focus instead.
    const agreeFirst = reviewed.feeHigh || reviewed.feeLow;
    // Only while a send is under way: pressed with something missing, Send says what.
    const sendDisabled = running || passkeyBusy;
    // The coins the core will pick (largest first, then oldest), so the
    // review can show what stays spendable while the send is pending.
    const nowMs = Date.now();
    const coins = utxos
      .filter((u) => u.spentHeight === null && u.pendingTxid === null && (u.releaseDateMs === null || u.releaseDateMs <= nowMs) && (!reviewed.coins || reviewed.coins.includes(u.hash)))
      .sort((a, b) => {
        const x = BigInt(a.amountNau);
        const y = BigInt(b.amountNau);
        return x === y ? a.confirmedHeight - b.confirmedHeight : y > x ? 1 : -1;
      });
    let heldNau = 0n;
    const picked: typeof coins = [];
    for (const c of coins) {
      if (heldNau >= totalNau) break;
      heldNau += BigInt(c.amountNau);
      picked.push(c);
    }
    const reviewEstimate = proofEstimate(services.settings.lastProving, picked.length);
    // Sends given up on that may still go through: this send also spends one
    // coin of each, as SendService does, alone if it pays for all.
    const { rivals } = reviewed;
    // This device's sends that already paid a recipient the same amount: per
    // recipient, the latest of them and how many there were.
    const sameBefore = sameSentRecently(history, payees);
    const sentAt = (h: HistoryRecord) => h.stampMs ?? h.timestampMs;
    const sameFor = [...new Set(sameBefore.map((m) => m.address))].map((address) => {
      const earlier = sameBefore.filter((m) => m.address === address).map((m) => m.record);
      return { address, latest: earlier.reduce((a, b) => (sentAt(b) > sentAt(a) ? b : a)), count: earlier.length };
    });
    const whoIs = (address: string) => {
      if (isOwn(address)) return YOURSELF;
      const payee = payees.find((p) => p.address === address);
      return payee?.name ?? abbreviateAddress(address);
    };
    const added: typeof coins = [];
    for (const rival of rivals) {
      const theirs = coins.filter((u) => rival.inputHashes.includes(u.hash));
      if (theirs.length > 0 && !theirs.some((u) => picked.includes(u) || added.includes(u))) added.push(theirs[0]);
    }
    if (added.length === 1 && BigInt(added[0].amountNau) >= totalNau) heldNau = BigInt(added[0].amountNau);
    else heldNau += added.reduce((sum, u) => sum + BigInt(u.amountNau), 0n);
    const rivalTo = (rival: HistoryRecord) => {
      const to = rival.payments?.length ? rival.payments.map((x) => x.recipient) : rival.recipient ? [rival.recipient] : [];
      if (to.length === 0) return 'a recipient';
      const first = isOwn(to[0]) ? YOURSELF : (contactName(to[0]) ?? abbreviateAddress(to[0]));
      return to.length > 1 ? `${first} and ${to.length - 1} more` : first;
    };
    // What stays spendable while it is pending, and the change on hold until it confirms: shown only when there is change.
    const spendableWhile = balance.spendableNau - heldNau;
    const spendableAfter = balance.spendableNau - totalNau;
    reviewSheet = (
        <Stack>
          {payees.length === 1 ? (
            // One recipient: a receipt, with who and how much first and large.
            <div className="vault-receipt">
              {reviewName ? (
                <Avatar big name={reviewName} address={payees[0].address} />
              ) : (
                <span className="vault-row-icon out big" aria-hidden>
                  <IconUser size={20} />
                </span>
              )}
              {reviewName && (
                <Text size="md" fw={600}>
                  <bdi>{reviewName}</bdi>
                </Text>
              )}
              <Text ff="monospace" size="sm" c={reviewName ? 'dimmed' : undefined}>
                {abbreviateAddress(payees[0].address)}
              </Text>
              {/* One name per recipient: the saved contact's, or else the request's, said to be unverified. */}
              {!reviewName && reviewed.label && (
                <Text size="sm" c="dimmed">
                  Name, unverified:{' '}
                  <Text span inherit c="var(--v-text)" fw={600} dir="auto" className="vault-bidi">
                    {reviewed.label}
                  </Text>
                </Text>
              )}
              {/* A kind other than Standard, in plain words. */}
              {kind && (
                <Badge size="sm" variant="outline" color="gray" className="vault-kind">
                  {kind}
                </Badge>
              )}
              <div className="vault-receipt-amount">
                <Amount nau={reviewed.amountNau} />
              </div>
              {/* As under the balance: the price's age once it is getting old, its source in Settings, Currency. */}
              {quote && (
                <Text size="sm" c="dimmed" className="vault-tabular">
                  <Estimate {...fiatParts(fiatOf(reviewed.amountNau, NAU_PER_COIN, quote.price), quote.currency)} />
                  {Date.now() - quote.at > QUOTE_OLD_MS && <Spoken text={` · price from ${timeAgo(quote.at)}`} />}
                </Text>
              )}
            </div>
          ) : (
            <div className="vault-review">
              {/* Several recipients: each with what it gets, in the order sent. */}
              <span className="vault-review-label">To {payees.length} recipients</span>
              {payees.map((p, i) => (
                <div className="vault-review-row vault-review-payee" key={i}>
                  {p.name ? (
                    <Avatar name={p.name} address={p.address} />
                  ) : (
                    <span className="vault-row-icon out" aria-hidden>
                      <IconUser size={20} />
                    </span>
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {p.name && (
                      <Text size="md" fw={600}>
                        <bdi>{p.name}</bdi>
                      </Text>
                    )}
                    <Text ff="monospace" size="sm" c={p.name ? 'dimmed' : undefined}>
                      {abbreviateAddress(p.address)}
                    </Text>
                    {addressKindNote(p.address) && (
                      <Badge size="sm" variant="outline" color="gray" mt={6} className="vault-kind">
                        {addressKindNote(p.address)}
                      </Badge>
                    )}
                  </div>
                  <b>
                    <Amount nau={p.nau} figure />
                  </b>
                </div>
              ))}
            </div>
          )}
          <div className="vault-review vault-receipt-sums">
            <div className="vault-review-row">
              <span>Fee</span>
              <b>
                <Amount nau={reviewed.feeNau} figure />
              </b>
            </div>
            <div className="vault-review-row total">
              <span>Total</span>
              <b>
                <Amount nau={totalNau} figure />
              </b>
            </div>
            {payees.length > 1 && quote && (
              <Text size="xs" c="dimmed" ta="right" mt={-6} className="vault-tabular">
                <Estimate {...fiatParts(fiatOf(totalNau, NAU_PER_COIN, quote.price), quote.currency)} />
                {Date.now() - quote.at > QUOTE_OLD_MS && <Spoken text={` · price from ${timeAgo(quote.at)}`} />}
              </Text>
            )}
          </div>
          {/* Only when this send has change, and never while amounts are hidden. */}
          {!hidden && spendableWhile !== spendableAfter && (
            <div className="vault-review vault-receipt-after">
              <div className="vault-review-row">
                <span>Left to spend until it confirms</span>
                <b>
                  <Amount nau={spendableWhile} figure />
                  <Tooltip label="What does this mean?" interactive>
                    <ActionIcon variant="transparent" size="sm" className="vault-tap vault-info-button" aria-label="What does this mean?" aria-expanded={changeWhy} onClick={() => setChangeWhy((v) => !v)}>
                      <IconInfoCircle size={16} />
                    </ActionIcon>
                  </Tooltip>
                </b>
              </div>
              {changeWhy && (
                <Text size="sm" c="dimmed">
                  This send's change, <Amount nau={spendableAfter - spendableWhile} />, is on hold until then: it comes back once a block confirms the send.
                </Text>
              )}
            </div>
          )}
          {reviewFeeNote && (
            <WarnLine>{reviewFeeNote}</WarnLine>
          )}
          {reviewed.note && (
            <Text size="sm">
              <Text span inherit c="dimmed">
                Note to self:{' '}
              </Text>
              <bdi>{reviewed.note}</bdi>
            </Text>
          )}
          {/* What pressing Send starts: what can still be done about it, and how long it takes. */}
          <Text size="sm" c="dimmed">
            Once it starts you can stop it, but not change it. It {reviewEstimate !== null ? `takes ${formatAbout(reviewEstimate)} on this device` : 'can take a few minutes'}.
          </Text>
          {sameFor.length > 0 && (
            <Caution title="You sent this recently">
              {sameFor.map(({ address, latest, count }) => (
                <Text key={address} size="sm">
                  You sent <bdi>{whoIs(address)}</bdi> this same amount {count > 1 ? `${count} times recently, the last ` : ''}
                  <Spoken text={timeAgo(sentAt(latest))} />, and {latest.status === 'pending' ? 'it is still waiting for a block' : 'a block has confirmed it'}.
                </Text>
              ))}
              <Text size="sm">Check that this is a new payment, not the same one again.</Text>
            </Caution>
          )}
          {!reviewed.coins && picked.length > COINS_AT_ONCE && (
            <Caution title="This send is made of many small coins">
              It spends {picked.length} coins. The network often leaves a send of more than {COINS_AT_ONCE} unfinished. Join your small coins first, in Settings, Advanced, or send less at a time.
            </Caution>
          )}
          {rivals.length > 0 && (
            <Caution title="An earlier send may still go through">
              <Spoken
                text={
                  rivals.length === 1
                    ? `Your earlier ${hidden ? '' : `${showNau(BigInt(rivals[0].amountNau))} NPT `}to ${rivalTo(rivals[0])} may still go through: giving up on it did not call it back. This send spends one of its coins, so only one of the two can go through. If the earlier one does, this one is not sent.`
                    : `${rivals.length} earlier sends you gave up on may still go through. This send spends one coin of each, so none of them can go through along with it. If one of them does, this one is not sent.`
                }
              />
            </Caution>
          )}
          {askLustration && (
            <Caution title="Part of this send will be public">
              The network asks this send to publish the coins that pay for it: how much each holds, which of your addresses received it, and where in the chain it came from. Anyone can then link this payment to the ones that funded it. The recipient and the amount you send stay private.
            </Caution>
          )}
          {reviewed.feeHigh && (
            <Checkbox
              ref={feeBox}
              data-autofocus={!phone ? true : undefined}
              checked={feeAgreed}
              onChange={(e) => {
                setFeeAgreed(e.currentTarget.checked);
                setFeeAgreeError(null);
              }}
              error={feeAgreeError && <span role="alert">{feeAgreeError}</span>}
              label={<Spoken text={`The fee is ${showNau(reviewed.feeNau)} NPT, which is unusually high. Pay it anyway.`} />}
            />
          )}
          {reviewed.feeLow && (
            <Checkbox
              ref={feeBox}
              data-autofocus={!phone ? true : undefined}
              checked={feeAgreed}
              onChange={(e) => {
                setFeeAgreed(e.currentTarget.checked);
                setFeeAgreeError(null);
              }}
              error={feeAgreeError && <span role="alert">{feeAgreeError}</span>}
              label={<Spoken text={`The fee is ${showNau(reviewed.feeNau)} NPT. Nodes usually do not finish proving sends that pay less than about ${LOW_FEE} NPT, so this one may never confirm. Send it anyway.`} />}
            />
          )}
          {/* The password or passkey, before the send starts: the proof is made only after it. */}
          {needsApproval && (
            <Stack gap="sm">
              {hasPasskey && (
                <>
                  <Button leftSection={<IconFingerprint size={16} />} loading={passkeyBusy} disabled={running || checking} onClick={() => void confirmWithPasskey()}>
                    Send with {PASSKEY_NAME}
                  </Button>
                  {passkeyError && <ErrorLine>{passkeyError}</ErrorLine>}
                  <Divider label="or use the password" labelPosition="center" />
                </>
              )}
              {/* Where typing is how the send goes on (a wide screen, no passkey), the field has the focus. */}
              <PasswordField
                ref={passwordField}
                label="Password"
                data-autofocus={!phone && !hasPasskey && !agreeFirst ? true : undefined}
                value={password}
                onChange={(e) => {
                  setPassword(e.currentTarget.value);
                  setPasswordError(null);
                }}
                // Enter does what the Send button does, while it can be pressed.
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!sendDisabled) void confirmWithPassword();
                  }
                }}
                error={passwordError}
                errorProps={{ role: 'alert' }}
                autoComplete="current-password"
              />
            </Stack>
          )}
          {/* The button says what it does; Edit, at the sheet's top, goes back to the form. */}
          <Button
            fullWidth
            variant={needsApproval && hasPasskey ? 'light' : 'filled'}
            onClick={() => {
              if (needsApproval) void confirmWithPassword();
              else if (!feeNotAgreed()) void send(askLustration);
            }}
            loading={checking}
            disabled={sendDisabled}
          >
            <Spoken text={`Send ${showNau(totalNau)} NPT${askLustration ? ' anyway' : ''}`} />
          </Button>
        </Stack>
    );
  }

  // Another recipient belongs with the recipients, and the two links share
  // the line under them; the fee and the total belong to the whole send and
  // close the form, so nothing else moves as recipients come and go. The
  // note opens where it is asked for: most sends do without one.
  const addRecipientLink = 1 + extras.length < MAX_PAYMENTS && (
    <UnstyledButton type="button" onClick={() => void addRecipient()} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-link-icon">
      <IconPlus size={16} aria-hidden />
      Add another recipient
    </UnstyledButton>
  );
  const addNoteLink = !showNote && (
    <UnstyledButton
      type="button"
      onClick={() => {
        setNoteOpen(true);
        setTimeout(() => noteRef.current?.focus(), 0);
      }}
      c="var(--v-accent-text)"
      fz="sm"
      className="vault-tap-link vault-tap-link-start vault-link-icon"
    >
      <IconPlus size={16} aria-hidden />
      Add a note
    </UnstyledButton>
  );
  // For the whole send, however many recipients: kept in History on this device, never sent.
  const noteField = showNote && (
    <TextInput ref={noteRef} label="Note to self (optional)" description="Only you see it, in History." placeholder="What it is for" value={note} maxLength={SEND_NOTE_MAX} onChange={(e) => setNote(e.currentTarget.value)} />
  );
  const feeBlock = (
    <>
      {/* Chosen as the address type is on Receive: a field that opens the
          list, each choice with what it costs. */}
      <ChoiceField
        label="Fee"
        value={feePreset}
        face={
          feePreset === 'custom' ? (
            feeLevel
          ) : (
            <>
              {feeLevel} <span className="vault-choice-amount">{fee} NPT</span>
            </>
          )
        }
        choices={FEE_PRESETS.map((p) => ({ value: p.value, name: p.label, note: p.fee ? <Spoken text={[`${p.fee} NPT`, estimateOf(p.fee)].filter(Boolean).join(' · ')} /> : 'Any amount you choose' }))}
        hint="A higher fee usually confirms sooner when the network is busy."
        onChoose={chooseFee}
        row
      />
      {feePreset === 'custom' && (
        <TextInput
          label="Custom fee (NPT)"
          inputMode="decimal"
          value={fee}
          onChange={(e) => {
            setFee(e.currentTarget.value);
            setFeeError(null);
          }}
          onBlur={() => void (maxFollowsFee() ? sendAll() : checkAmounts(true))}
          error={feeError && <Spoken text={feeError} />}
          description={estimateOf(fee) && <Spoken text={estimateOf(fee)} />}
          inputWrapperOrder={UNDER_THE_FIELD}
          ref={customFeeRef}
        />
      )}
      {formFeeNote && <WarnLine>{formFeeNote}</WarnLine>}
    </>
  );
  // What several amounts and the fee come to, and what there is to spend
  // beside it, which a send to one says under its amount.
  const totalNau = typedTotalNau([...payees.map((p) => p.amount), fee], NAU_PER_COIN);
  const totalEstimate = totalNau !== null ? estimatePartsOf(formatNau(totalNau)) : undefined;
  const totalBlock = !hero && (
    <div className="vault-send-total">
      <div>
        <Text fw={600}>Total</Text>
        <Text fw={600} className="vault-tabular">
          {totalNau === null ? 'Check the amounts' : <Amount nau={totalNau} />}
        </Text>
      </div>
      <div>
        <Text size="sm" c="dimmed">
          <Spoken text={spendableText} />
        </Text>
        {totalEstimate && (
          <Text size="sm">
            <Estimate {...totalEstimate} />
          </Text>
        )}
      </div>
    </div>
  );
  // The most the open recipient can get: what is spendable, less the fee and
  // what the others get. No figure while those do not read.
  const feeNau = fee.trim() === '' ? null : typedTotalNau([fee], NAU_PER_COIN);
  const othersNau = typedTotalNau(payees.filter((p) => p.id !== openNow).map((p) => p.amount), NAU_PER_COIN);
  const takenNau = feeNau === null || othersNau === null ? null : feeNau + othersNau;
  const maxText = takenNau === null ? 'Max' : `Max ${hidden ? '••••' : showNau(balance.spendableNau > takenNau ? balance.spendableNau - takenNau : 0n)} NPT`;
  // `who` names the recipient when there are several.
  const addressField = (id: number, value: string, error: string | null, who: string | null) => (
    <TextInput
      ref={(el) => {
        if (id === 0) recipientRef.current = el;
        if (el && focusField.current === id) {
          focusField.current = null;
          el.focus();
          el.select();
        }
      }}
      label="Recipient address"
      labelProps={who ? { className: 'sr-only' } : undefined}
      autoCapitalize="none"
      autoCorrect="off"
      autoComplete="off"
      spellCheck={false}
      placeholder="Address or request"
      classNames={{ input: 'vault-address-input' }}
      value={value}
      onFocus={() => enterField(id)}
      onChange={(e) => {
        const text = e.currentTarget.value;
        setEditing(id);
        // A payment link arriving by any route (keyboard paste, share)
        // is split into its fields, the same as Paste and Scan do.
        if (/^\s*[a-z]+:/i.test(text) && text.includes('1')) {
          if (id === 0) applyText(text, true);
          else applyExtraText(id, text, true);
        } else if (id === 0) {
          setRecipient(text);
          setRecipientError(null);
          dropRequest();
        } else updateExtra(id, { recipient: text, recipientError: null });
      }}
      onBlur={() => void (id === 0 ? checkRecipient(true) : checkExtraRecipient(id, true))}
      wrapperProps={{ onBlur: (e: FocusEvent<HTMLDivElement>) => !e.currentTarget.contains(e.relatedTarget) && leaveField(id) }}
      error={error}
      inputWrapperOrder={['label', 'input', 'description', 'error']}
      rightSectionWidth={iconSection(contacts.length > 0 ? 2 : 1)}
      rightSection={<FieldActions contacts={contacts.length > 0} onPick={() => setPickFor(id)} onScan={() => setScanFor(id)} who={who} />}
    />
  );
  // A recipient being filled in, the same whether there is one or several.
  const AmountInput = phone ? AmountHero : AmountField;
  const recipientFields = (p: (typeof payees)[number], who: string | null) => (
    <>
      {asCard(p.id, p.recipient, p.recipientError) ? (
        <RecipientCard address={p.recipient.trim()} name={contactName(p.recipient)} requestName={p.id === 0 ? (linkMeta?.label ?? null) : null} who={who} onChange={() => changeRecipient(p.id)} changeRef={cardChangeRef(p.id)} />
      ) : (
        addressField(p.id, p.recipient, p.recipientError, who)
      )}
      <AmountInput
        inputRef={(el) => {
          if (el) amountRefs.current.set(p.id, el);
          else amountRefs.current.delete(p.id);
        }}
        who={who}
        value={p.amount}
        onChange={(value) => changeAmount(p.id, value)}
        onBlur={() => void checkAmounts(true)}
        error={p.amountError}
        estimate={estimatePartsOf(p.amount)}
        max={maxText}
        onMax={() => void sendAll()}
        maxDisabled={balance.spendableNau <= 0n}
      />
    </>
  );
  // The one open among several, under a heading with the way to take it out.
  const openRow = (p: (typeof payees)[number], i: number) => (
    <div
      key={p.id}
      className="vault-payee-open"
      role="group"
      aria-labelledby={`payee-${p.id}`}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) void settleOpen(p.id);
      }}
    >
      <div className="vault-payee-head">
        <span className="vault-group-label" id={`payee-${p.id}`}>
          Recipient {i + 1}
        </span>
        <Tooltip label="Remove" interactive>
          <ActionIcon type="button" variant="subtle" color="gray" size="lg" className="vault-tap" onClick={() => removeRecipient(p.id)} aria-label={`Remove recipient ${i + 1}`}>
            <IconX size={16} />
          </ActionIcon>
        </Tooltip>
      </div>
      {recipientFields(p, contactName(p.recipient) ?? `recipient ${i + 1}`)}
    </div>
  );
  // The others, folded: who and how much, and a press opens them. What one
  // still lacks is said here, and at the field once Review has opened it.
  const foldedRow = (p: (typeof payees)[number]) => {
    const address = p.recipient.trim();
    const name = contactName(p.recipient);
    const requestName = p.id === 0 ? (linkMeta?.label ?? null) : null;
    const nau = p.amount.trim() === '' ? null : typedTotalNau([p.amount], NAU_PER_COIN);
    return (
      <UnstyledButton key={p.id} type="button" className="vault-payee" onClick={() => openRecipient(p.id)}>
        {name ? (
          <Avatar name={name} address={address} />
        ) : (
          <span className="vault-row-icon out" aria-hidden>
            <IconUser size={20} />
          </span>
        )}
        <span className="vault-payee-who">
          {name || requestName ? (
            <>
              <span className="vault-payee-name">
                <bdi>{name ?? requestName}</bdi>
              </span>
              {!name && <span className="vault-payee-quiet">(unverified)</span>}
            </>
          ) : address ? (
            <span className="vault-payee-address">{abbreviateAddress(address)}</span>
          ) : (
            <span className="vault-payee-quiet">No address yet</span>
          )}
        </span>
        <span className="vault-payee-figure">
          {nau !== null ? <Amount nau={nau} /> : <span className="vault-payee-quiet">{p.amount.trim() === '' ? 'No amount yet' : 'Check the amount'}</span>}
        </span>
        <span className="sr-only">Change</span>
      </UnstyledButton>
    );
  };

  return (
    <Paper ref={cardRef} className={phone ? 'vault-send-bare' : undefined} p={phone ? 0 : undefined}>
      <Stack>
        <Sheet opened={reviewSheet !== null} onClose={() => setStep('form')} title="Review" back="Edit" size={560} centered>
          {reviewSheet}
        </Sheet>
        {/* The card's label, as Home's cards have theirs, and the screen's
            heading. Clear at the other end, away from Review, always in its
            place so that nothing moves as the form fills, and pressable only
            while it holds something to clear. */}
        <div className="vault-send-head">
          <Title order={2} className="vault-eyebrow">
            Send
          </Title>
          {!sentShown && (
            <UnstyledButton type="button" onClick={clearForm} disabled={!hasContent} aria-label="Clear the form" c={hasContent ? 'var(--v-accent-text)' : 'var(--v-faint)'} fz="sm" className="vault-tap-link">
              Clear
            </UnstyledButton>
          )}
        </div>
        {/* How the last send ended, where the person is: focused, so it is
            read out, and dismissed here and on Home at once. */}
        {sendJob?.done && sendJob.ending && (
          // Focused when it appears, so it is read out once, as focus
          // arrives; its notice is not a live region as well.
          <div ref={resultRef} tabIndex={-1} className="vault-send-result" data-focus-managed>
            {/* What went where, in the words History uses for the send. The proof's time is in Diagnostics. */}
            {sentShown && (
              <div className="vault-sent">
                {/* Who and how much where the send showed them while it was
                    made, its ring closing into a tick at the circle's corner,
                    and its steps, the last one now under way. */}
                <div className="vault-receipt vault-sent-what">
                  <SendRing done>{circleOf(sendJob.request, <IconCheck size={16} />)}</SendRing>
                  <Text component="h3" fz="md" fw={600}>
                    Sent to <bdi>{whoOf(sendJob.request)}</bdi>
                  </Text>
                  <div className="vault-receipt-amount">
                    <Amount nau={paymentsTotalNau(sendJob.request)} hidden={hidden} />
                  </div>
                  <Text size="sm" c="dimmed">
                    Fee <Spoken text={hidden ? '••••' : showNau(BigInt(sendJob.request.fee_nau ?? '0'))} /> NPT
                  </Text>
                  <SendProgressSteps stage="done" inBlock={sentRow?.status === 'confirmed' ? sentRow.height : null} />
                </div>
                <div className="vault-sent-foot">
                  {lastRecipient && !savedName && (
                    <UnstyledButton onClick={() => setSaving(true)} c="var(--v-accent-text)" fz="sm" className="vault-tap-link">
                      Save recipient as a contact
                    </UnstyledButton>
                  )}
                <Group grow className="vault-sent-actions">
                  <Button variant="light" onClick={() => navigate('/')}>
                    See in History
                  </Button>
                  {/* The form comes back; focus goes to the screen's heading, as when a notice is closed. */}
                  <Button
                    onClick={(e) => {
                      const heading = headingNear(e.currentTarget);
                      dismissResult();
                      heading?.focus({ preventScroll: true });
                    }}
                  >
                    Done
                  </Button>
                </Group>
                </div>
              </div>
            )}
            {/* A send with no answer follows its row, as Home's notice does: taken by the node, then in a block. */}
            {sendJob.ending === 'unconfirmed' && jobRow?.status === 'confirmed' && (
              <Done title="Confirmed" onClose={dismissResult} closeLabel="Dismiss" role={undefined}>
                <span>
                  <Spoken text={hidden ? '••••' : showNau(paymentsTotalNau(sendJob.request))} /> NPT to <bdi>{whoOf(sendJob.request)}</bdi> is in {jobRow.height !== null ? <>block <Spoken text={showBlock(jobRow.height)} /></> : 'a block'}.
                </span>
              </Done>
            )}
            {sendJob.ending === 'unconfirmed' && jobRow?.status === 'pending' && jobRow.mempoolSeenAt && (
              <Info title={SENT_WAITING} onClose={dismissResult} closeLabel="Dismiss">
                <span>
                  <Spoken text={hidden ? '••••' : showNau(paymentsTotalNau(sendJob.request))} /> NPT to <bdi>{whoOf(sendJob.request)}</bdi>, plus a <Spoken text={hidden ? '••••' : showNau(BigInt(sendJob.request.fee_nau ?? '0'))} /> NPT fee. {SENDING_UNTIL_CONFIRMED}
                </span>
              </Info>
            )}
            {sendJob.ending === 'unconfirmed' && !(jobRow?.status === 'confirmed' || (jobRow?.status === 'pending' && jobRow.mempoolSeenAt)) && (
              <UnansweredSend
                what={
                  <>
                    <Spoken text={hidden ? '••••' : showNau(paymentsTotalNau(sendJob.request))} /> NPT to <bdi>{whoOf(sendJob.request)}</bdi>
                  </>
                }
                checkedAt={unansweredCheckedAt}
                onClose={dismissResult}
                onGiveUp={jobRow ? () => navigate('/', { state: { giveUp: jobRow.txid } }) : undefined}
              >
                <span>
                  <UnstyledButton onClick={() => navigate('/')} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
                    See in History
                  </UnstyledButton>
                </span>
              </UnansweredSend>
            )}
            {sendJob.ending === 'stopped' && (
              <Info onClose={dismissResult} closeLabel="Dismiss">
                {sendJob.error}
              </Info>
            )}
            {/* Under the title "Not sent", the reason without saying so again; then
                what gets it sent, or a report. The form as it failed needs only
                the node back; an empty or changed one can be filled in again. */}
            {sendJob.ending === 'failed' && (
              <ErrorLine title="Not sent" onClose={dismissResult} role={undefined}>
                {notSentReason(sendJob.error ?? '')}
                <Group gap="sm" mt={4}>
                  {nodeInFailure && (
                    <>
                      <UnstyledButton onClick={() => void syncNow()} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
                        Try again
                      </UnstyledButton>
                      <UnstyledButton onClick={() => navigate('/settings/advanced', { state: { from: 'send' } })} c="var(--v-accent-text)" fz="sm" className="vault-tap-link">
                        Node settings
                      </UnstyledButton>
                    </>
                  )}
                  {!holdsFailed && (
                    <UnstyledButton onClick={refill} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
                      Fill in the form again
                    </UnstyledButton>
                  )}
                  <UnstyledButton onClick={() => navigate('/settings/report', { state: { from: 'send' } })} c="var(--v-accent-text)" fz="sm" className={`vault-tap-link${holdsFailed && !nodeInFailure ? ' vault-tap-link-start' : ''}`}>
                    Report a problem
                  </UnstyledButton>
                </Group>
              </ErrorLine>
            )}
            {waitingLink && <Text size="sm">A payment request is waiting: it opens when you close this.</Text>}
          </div>
        )}
        <div className="sr-only" role="status">
          {formSaid}
        </div>
        <form
          ref={formRef}
          className="vault-send-form"
          hidden={sentShown}
          onSubmit={(e) => {
            e.preventDefault();
            void review();
          }}
        >
          <Stack>
            {hero ? (
              <Stack className="vault-send-first">{recipientFields(payees[0], null)}</Stack>
            ) : (
              <div className="vault-payees" role="group" aria-labelledby="payees">
                <span className="vault-group-label" id="payees">
                  Recipients
                </span>
                {payees.map((p, i) => (p.id === openNow ? openRow(p, i) : foldedRow(p)))}
              </div>
            )}
            {(addRecipientLink || addNoteLink) && (
              <div className="vault-send-extras">
                {addRecipientLink}
                {addNoteLink}
              </div>
            )}
            {noteField}
            {feeBlock}
            {totalBlock}
            {/* Why Review waits, one look for both reasons: a sentence, no
                title. The node's own words are on Settings, Advanced. */}
            {!online && <Caution>You are offline. Review works again once you are back online.</Caution>}
            {online && nodeDown && !nodeInFailure && (
              <Caution>
                <span>The node is not answering, so sending has to wait.</span>
                {/* The same two actions as Home's status line, in the same form. */}
                <Group gap="sm" mt={4}>
                  <UnstyledButton onClick={() => void syncNow()} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start">
                    Try again
                  </UnstyledButton>
                  <UnstyledButton onClick={() => navigate('/settings/advanced', { state: { from: 'send' } })} c="var(--v-accent-text)" fz="sm" className="vault-tap-link">
                    Node settings
                  </UnstyledButton>
                </Group>
              </Caution>
            )}
            <Button type="submit" disabled={!online || nodeDown} loading={reviewing}>
              Review
            </Button>
          </Stack>
        </form>
      </Stack>
      {/* Closed without a choice, a field the sheet left as a card gets the focus back on its Change. */}
      <QrScanner
        opened={scanFor !== null}
        onClose={() => {
          focusCard.current = scanFor;
          setScanFor(null);
        }}
        onResult={onScanned}
      />
      <ContactPicker
        opened={pickFor !== null}
        onClose={() => {
          focusCard.current = pickFor;
          setPickFor(null);
        }}
        slot={pickFor ?? 0}
        onPick={(c) => {
          const target = pickFor;
          setPickFor(null);
          pickContact(target ?? 0, c.address);
        }}
      />
      {lastRecipient && (
        <ContactForm
          opened={saving}
          onClose={() => setSaving(false)}
          fixedAddress={lastRecipient}
          initialName={lastLabel ?? undefined}
          onSave={async (name, address) => {
            if (!account) return;
            const c = await services.contacts.add(account.id, name, address);
            setSavedName(c.name);
            loadContacts();
            setSaving(false);
            // The link that was pressed is now a sentence: the result it is in takes the focus.
            setTimeout(() => resultRef.current?.focus(), 300);
          }}
        />
      )}
    </Paper>
  );
}

/**
 * A ring round the recipient's circle while a send is made: a part of it
 * turns while the send is prepared and proved (how far a proof has got is
 * not known), it stands whole while the node is handed the send (`whole`),
 * and once the node has it closes, green, into the tick (`done`).
 */
function SendRing({ whole = false, done = false, children }: { whole?: boolean; done?: boolean; children: ReactNode }) {
  const r = 43;
  const length = 2 * Math.PI * r;
  const shown = done || whole ? 1 : 0.2;
  return (
    <span className={`vault-send-ring${done ? ' done' : whole ? '' : ' turning'}`}>
      <svg viewBox="0 0 92 92" aria-hidden>
        <circle className="vault-send-ring-track" cx="46" cy="46" r={r} />
        <circle className="vault-send-ring-arc" cx="46" cy="46" r={r} strokeDasharray={length} strokeDashoffset={length * (1 - shown)} />
      </svg>
      {children}
    </span>
  );
}

/**
 * Where a send is, as four steps: its coins, its proof, the node, a block.
 * Done steps say what was done, as the details sheet on Home does once the
 * node has the send; the one under way says what is happening.
 */
function SendProgressSteps({ stage, inBlock = null }: { stage: SendStage; inBlock?: number | null }) {
  const at = inBlock !== null ? 4 : stage === 'planning' || stage === 'membership-proofs' || stage === 'building' ? 0 : stage === 'proving' ? 1 : stage === 'confirming' || stage === 'offline' || stage === 'submitting' ? 2 : 3;
  const steps: { done: string; now: string; when?: string; doneWhen?: string }[] = [
    { done: 'Coins chosen and checked', now: sendStageText(stage, true) },
    { done: 'Signed and proved', now: 'Proving' },
    { done: 'Taken by the node', now: stage === 'offline' ? sendStageText(stage) : 'Handing it to the node' },
    { done: 'In a block', now: 'In a block', when: at === 3 ? 'usually within an hour' : 'within an hour', doneWhen: inBlock !== null ? `block ${showBlock(inBlock)}` : undefined },
  ];
  return (
    <ol className="vault-steps vault-send-steps">
      {steps.map((s, i) =>
        i < at ? (
          <li key={i} className="done">
            <IconCircleCheck size={20} aria-hidden />
            <span>
              {s.done}
              <span className="sr-only">, done</span>
            </span>
            {s.doneWhen && <span className="vault-step-when">{s.doneWhen}</span>}
          </li>
        ) : (
          <li key={i} className={i === at ? 'now' : 'todo'} aria-current={i === at ? 'step' : undefined}>
            {i === at ? <IconCircleDot size={20} aria-hidden /> : <IconCircle size={20} aria-hidden />}
            <span>{s.now}</span>
            {s.when && <span className="vault-step-when">{s.when}</span>}
          </li>
        ),
      )}
    </ol>
  );
}

