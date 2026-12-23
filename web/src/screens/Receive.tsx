// Receiving: the address of each kind as text and QR code, and a
// payment request (NIP-002 link with amount, name and note) with its own
// code. Two tabs, because the address code and the request code must never
// be mistaken for one another. Key 0 of a kind is its main address; "next
// unused" derives the next key of that kind.

import { Button, Group, Input, Loader, Menu, Paper, Radio, Stack, Tabs, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconArrowsMaximize, IconCheck, IconCopy, IconPencil, IconPlus, IconShare, IconTrash } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import QRCode from 'qrcode';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';

import { Sheet } from '../components/Sheet';
import { PHONE, useLayout, WIDE } from '../app/layout';
import { QrFullScreen } from '../components/QrFullScreen';
import { MoreButton } from '../components/MoreButton';
import { Caution, Done, ErrorLine, Info } from '../components/Notice';
import { Spoken } from '../components/Spoken';
import { ChoiceField } from '../components/ChoiceField';
import { ViewingKeySheet } from '../components/ViewingKey';

import { formatNau, showNau, useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import { ADDRESS_LABEL_MAX, addressKey, cleanLabel, coinAddressKey, markGiven, readGiven, readLabels, writeLabel, type AddressLabels } from '../app/addressLabels';
import { coinsByKey, KIND_LABELS, paymentCounts } from '../app/addressPayments';
import { keepReceiveVisit, receiveStretch, receiveVisit, type ReceiveVisit } from '../app/receiveVisit';
import { useHistoryEntries } from '../app/historyEntries';
import { coinKeyOfReceipt } from '../util/history';
import { useQuote } from '../app/price';
import { decimalsProblem } from '../util/amount';
import { fiatOfTyped, formatFiat } from '../util/fiat';
import { nextKeyIndicesOf } from '../storage/db';
import { abbreviateAddress, metaProblem, paymentQrPayload, paymentUri } from '../util/address';
import { useCopied } from '../util/clipboard';
import { showInt } from '../util/format';
import { KEY_LOOKAHEAD, type KeyKind } from '../backend/types';

// A kind is labelled by what the address is for (KIND_LABELS); the
// protocol's name for it is said at the end of its note and on the
// full-screen code, not in its label.
const KIND_PROTOCOL: Record<KeyKind, string> = {
  generation: 'Generation',
  ec_hybrid: 'EC hybrid',
  viewing: 'Viewing',
};

// What each kind is for. In the list where the kind is chosen, one line
// each, saying only what sets it apart; "Compare address types" at the
// list's foot opens each in full, with the protocol's name for it. What
// every kind shares (payments to one address can be grouped) is said where
// it is acted on, under New address. View-only's risk shows again as a
// caution whenever that kind is chosen, right before Copy and Share, so it
// is read before sharing: a payer needs the address to pay it, so every
// payer can watch too.
const KIND_LINES: Record<KeyKind, string> = {
  generation: `Recommended. About ${showInt(3500)} characters long.`,
  ec_hybrid: 'Less private against future quantum computers.',
  viewing: 'Lets anyone who has it see the payments made to it.',
};
// Short's caveat is neptune-wallet's own, on KeyType::EcHybrid: an attacker
// with a quantum computer who knows the address sees its whole history.
// Standard's encryption is lattice-based, made to resist that.
const KIND_NOTES: Record<KeyKind, string> = {
  generation: `Recommended for most payments, but long: about ${showInt(3500)} characters. Its encryption is designed to resist future quantum computers.`,
  ec_hybrid: 'Short enough to paste into a message. A future quantum computer that knows a Short address could see every payment made to it, though never spend them, so give each one to a single payer and never publish it.',
  viewing: 'Anyone who has it, payers included, can see every payment made to it (only to it), but never spend them. Suits a fundraiser that shows its donations.',
};
/** Right before sharing a View-only address: its one risk, in a line. */
const VIEWING_CAUTION = 'Anyone who has this address, payers included, can see every payment made to it.';

/** "Standard main address", "Short address 3". */
function addressTitle(kind: KeyKind, index: number): string {
  return `${KIND_LABELS[kind]} ${index === 0 ? 'main address' : `address ${index}`}`;
}

// A code on the card, like a printed one: the white runs on below it into a
// slim footer that says it opens full screen. The hint sits under the code,
// never on it: a Standard address makes a code so dense that covering any
// of it can stop a camera reading it.
function QrCode({ src, alt, onOpen }: { src: string; alt: string; onOpen: () => void }) {
  // Named by the words it shows first, for voice control: the same media query as the CSS that picks them.
  const mouse = useMediaQuery('(hover: hover) and (pointer: fine)');
  return (
    <UnstyledButton onClick={onOpen} aria-label={`${mouse ? 'Click' : 'Tap'} to enlarge, ${alt}`} className="vault-qr-code">
      <img src={src} alt={alt} />
      <span className="vault-qr-foot" aria-hidden>
        <IconArrowsMaximize size={16} />
        {/* The word for how this device is used: a tap on a phone, a click with a mouse. */}
        <span className="vault-qr-foot-touch">Tap to enlarge</span>
        <span className="vault-qr-foot-mouse">Click to enlarge</span>
      </span>
    </UnstyledButton>
  );
}

/**
 * The code's place while it is being drawn, or while a request's amount is
 * still being typed: the same white square and footer, so the buttons
 * beneath stay where they are instead of jumping up and back under the
 * finger. It turns only while something is being drawn.
 */
function QrPending({ waiting = true }: { waiting?: boolean }) {
  return (
    <div className="vault-qr-code" style={{ cursor: 'default' }} aria-hidden>
      <div style={{ aspectRatio: '1', display: 'grid', placeItems: 'center' }}>
        {waiting && <Loader />}
      </div>
      <span className="vault-qr-foot">&nbsp;</span>
    </div>
  );
}

type Tab = 'address' | 'request';

const QR_OPTIONS = { type: 'image/png' as const, width: 1200, margin: 2, errorCorrectionLevel: 'L' as const };

export function Receive() {
  const { services, account, history, utxos, checkIncoming, loaded, sendJob } = useApp();
  const navigate = useNavigate();
  const entries = useHistoryEntries();
  const coins = useMemo(() => coinsByKey(utxos), [utxos]);
  const hidden = services.settings.hideBalance ?? false;
  // What this wallet's visit held when the screen last closed, a lock included (app/receiveVisit.ts).
  const kept = useRef(account ? receiveVisit(account.id) : undefined).current;
  const [tab, setTab] = useState<Tab>(kept?.tab ?? 'address');
  const wide = useLayout(WIDE);
  const phone = useLayout(PHONE);
  // A phone on its side: the code takes the screen's height, so on the
  // Address tab the address and Copy and Share stay at the left's top, on
  // the first screen.
  const short = useLayout('(max-height: 500px)');
  const [kind, setKind] = useState<KeyKind>(kept?.kind ?? 'generation');
  const [indices, setIndices] = useState<Record<KeyKind, number>>(kept?.indices ?? { generation: 0, ec_hybrid: 0, viewing: 0 });
  const [address, setAddress] = useState('');
  const [qr, setQr] = useState<string>('');
  const [addressError, setAddressError] = useState<string | null>(null);
  // Which code, if any, is shown as large as the screen allows.
  const [enlarged, setEnlarged] = useState<'address' | 'request' | null>(null);
  const index = indices[kind];

  // Who each address was given to: a name kept on this device, which History
  // then shows for what arrives through it. The one way to know who paid.
  const [labels, setLabels] = useState<AddressLabels>({});
  useEffect(() => {
    if (!account) return;
    void readLabels(services.core, services.accounts.engine, account.id).then(setLabels, () => setLabels({}));
  }, [services, account]);
  // Which addresses were given out (shown by New address, copied, shared,
  // shown full screen, as an address or in a request), kept with the names:
  // each stays in the list, and New address never offers one of them again.
  const [given, setGiven] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!account) return;
    void readGiven(services.core, services.accounts.engine, account.id).then(setGiven, () => setGiven(new Set()));
  }, [services, account]);
  const giveOut = (k: KeyKind, i: number) => {
    if (!account || given.has(addressKey(k, i))) return;
    setGiven((all) => new Set([...all, addressKey(k, i)]));
    void markGiven(services.core, services.accounts.engine, account.id, k, i).then(setGiven, () => undefined);
  };
  const key = addressKey(kind, index);
  // Names are given, changed and removed in the address list: "Name it" on a
  // row without one, its menu on a row with one, both opening one dialog.
  // After it closes, focus goes back to that row's menu or "Name it", or to
  // New address when the row has gone, and what happened is said.
  const [naming, setNaming] = useState<{ kind: KeyKind; index: number } | null>(null);
  // Removing a name is asked first: History says who paid by it, and a slip
  // in the menu would take it with nothing to bring it back.
  const [unnaming, setUnnaming] = useState<{ kind: KeyKind; index: number } | null>(null);
  const [unnameError, setUnnameError] = useState<string | null>(null);
  // The three kinds side by side, opened from the foot of the type list.
  const [comparing, setComparing] = useState(false);
  // The address whose viewing key is asked for.
  const [watching, setWatching] = useState<{ kind: KeyKind; index: number } | null>(null);
  const moreButtons = useRef(new Map<string, HTMLButtonElement>());
  const nameButtons = useRef(new Map<string, HTMLButtonElement>());
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const newRef = useRef<HTMLButtonElement>(null);
  const refocus = (k: string) => {
    setTimeout(() => (moreButtons.current.get(k) ?? nameButtons.current.get(k) ?? newRef.current)?.focus(), 0);
  };
  const nameAddress = async (k: KeyKind, i: number, text: string) => {
    if (!account) return;
    setLabels(await writeLabel(services.core, services.accounts.engine, account.id, k, i, text));
  };
  const removeName = async (k: KeyKind, i: number) => {
    try {
      await nameAddress(k, i, '');
      setSaid(`Name removed from ${addressTitle(k, i)}. Payments to it still arrive.`);
      setUnnaming(null);
      refocus(addressKey(k, i));
    } catch (e) {
      setUnnameError(errorText(e));
    }
  };

  // Payments on their way in are looked for every 10 s while this screen is
  // open, so both sides of a payment made in person see it arrive.
  useEffect(() => {
    void checkIncoming();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void checkIncoming();
    }, 10_000);
    return () => clearInterval(t);
  }, [checkIncoming]);
  const toThis = (h: (typeof history)[number]) =>
    h.keyKind !== undefined && h.keyIndex !== undefined ? h.keyKind === kind && h.keyIndex === index : coinAddressKey(utxos.find((u) => u.hash === coinKeyOfReceipt(h))?.stored) === key;
  const arrivingNau = history.filter((h) => h.kind === 'received' && h.status === 'pending' && toThis(h)).reduce((sum, h) => sum + BigInt(h.amountNau), 0n);
  // What came to this address during this visit, on its way or confirmed:
  // rows that were not there when the visit began. A payment already on
  // its way then is known by its commitment when its block comes. What was
  // there is taken once the history has been read with the wallet unlocked
  // (loaded): taken earlier, after a reload on this screen, the history is
  // still empty and every earlier payment would read as new. Until then,
  // nothing counts as new.
  const atOpen = useRef<ReceiveVisit['atOpen']>(kept?.atOpen ?? null);
  const historyNow = (): NonNullable<ReceiveVisit['atOpen']> => ({
    keys: new Set(history.map((h) => h.key)),
    pending: new Set(history.filter((h) => h.status === 'pending').flatMap((h) => (h.outputs ?? []).map((o) => o.commitment))),
  });
  if (atOpen.current === null && account && loaded) atOpen.current = historyNow();
  // The count starts over from History as it is now: its answer was put
  // away, or the request it was for was cleared.
  const [, recount] = useReducer((n: number) => n + 1, 0);
  const restartCount = () => {
    if (!loaded) return;
    atOpen.current = historyNow();
    recount();
  };
  const commitmentOf = (h: (typeof history)[number]) => (utxos.find((u) => u.hash === coinKeyOfReceipt(h))?.stored as { commitment?: string } | undefined)?.commitment;
  const seen = atOpen.current;
  const visit = seen ? history.filter((h) => h.kind === 'received' && h.status !== 'failed' && toThis(h) && !seen.keys.has(h.key) && !seen.pending.has(commitmentOf(h) ?? '')) : [];
  const sumOf = (rows: typeof history) => rows.reduce((sum, h) => sum + BigInt(h.amountNau), 0n);
  // Of what came during this visit: still on its way, and confirmed.
  const visitPendingNau = sumOf(visit.filter((h) => h.status === 'pending'));
  const visitConfirmedNau = sumOf(visit.filter((h) => h.status === 'confirmed'));

  // What changed on this screen without a click on it, said once.
  const [said, setSaid] = useState('');
  // What was already on its way, likewise counted only from the first read
  // made unlocked: not announced as if it had just come.
  const arrivedBefore = useRef<bigint | null>(null);
  useEffect(() => {
    if (!loaded) return;
    if (arrivedBefore.current !== null && arrivingNau > arrivedBefore.current) setSaid(hidden ? 'A payment to this address is pending.' : `${formatNau(arrivingNau - arrivedBefore.current)} NPT to this address is pending.`);
    arrivedBefore.current = arrivingNau;
  }, [arrivingNau, hidden, loaded]);
  // And what a block confirms of it, the moment someone taking a payment waits for.
  const confirmedBefore = useRef<bigint | null>(null);
  useEffect(() => {
    if (!loaded) return;
    if (confirmedBefore.current !== null && visitConfirmedNau > confirmedBefore.current) setSaid(hidden ? 'A payment to this address is confirmed.' : `${formatNau(visitConfirmedNau - confirmedBefore.current)} NPT received.`);
    confirmedBefore.current = visitConfirmedNau;
  }, [visitConfirmedNau, hidden, loaded]);

  // The request: amount, name and note. They belong to this wallet's visit:
  // kept while switching tabs, through a lock and on coming back to the
  // screen, until Clear.
  const [requestAmount, setRequestAmount] = useState(kept?.amount ?? '');
  // Why the amount typed cannot be asked for, worked out as it is typed; said
  // only once the field is left, as on Send, so "0" on the way to "0.5"
  // is never red. Meanwhile Copy and Share wait, and the code keeps its place.
  const [amountError, setAmountError] = useState<string | null>(null);
  const [amountLeft, setAmountLeft] = useState(Boolean(kept?.amount));
  const amountId = useId();
  const amountField = useRef<HTMLInputElement>(null);
  const labelField = useRef<HTMLInputElement>(null);
  const noteField = useRef<HTMLInputElement>(null);
  // With the balance shown in another currency, the amount asked for is
  // too, as on Send: an estimate on this screen only. The link and the code
  // carry NPT alone.
  const quote = useQuote(services.settings.fiatCurrency);
  const requestEstimate = (() => {
    const value = quote ? fiatOfTyped(requestAmount, quote.price) : null;
    return quote && value !== null && !amountError ? `≈ ${formatFiat(value, quote.currency)}` : undefined;
  })();
  // The requested amount as a conforming NIP-002 decimal (from nau, so
  // "1,5" or ".5" never reach the link), or undefined when none is asked.
  const [linkAmount, setLinkAmount] = useState<string | undefined>(undefined);
  // The same in nau, for saying how much of it has arrived.
  const [requestNau, setRequestNau] = useState<bigint | null>(null);
  // The name the sender sees as the link's label, and a note for the sender
  // (the link's message): shown on their review and kept with their send,
  // never reaching this wallet.
  const [requestLabel, setRequestLabel] = useState(kept?.label ?? '');
  const labelError = requestLabel.trim() ? metaProblem(requestLabel.trim()) : null;
  const [requestNote, setRequestNote] = useState(kept?.note ?? '');
  const noteError = requestNote.trim() ? metaProblem(requestNote.trim()) : null;
  const linkLabel = labelError ? undefined : requestLabel.trim() || undefined;
  const linkNote = noteError ? undefined : requestNote.trim() || undefined;
  const paymentLink = paymentUri(address, linkAmount, linkNote, linkLabel);
  const [requestQr, setRequestQr] = useState('');
  const [requestQrNote, setRequestQrNote] = useState<string | null>(null);
  // The visit as it stands, kept for the wallet it began in when the screen goes.
  const visitNow = useRef<ReceiveVisit | null>(null);
  visitNow.current = { tab, kind, indices, amount: requestAmount, label: requestLabel, note: requestNote, atOpen: atOpen.current };
  const visitFor = useRef({ id: account?.id ?? null, since: receiveStretch() });
  useEffect(
    () => () => {
      const { id, since } = visitFor.current;
      if (id && visitNow.current) keepReceiveVisit(id, visitNow.current, since);
    },
    [],
  );
  // Clear starts the request over, as on Send: its three fields, and what
  // was counted towards it. The address and the tab stay.
  const hasRequest = requestAmount !== '' || requestLabel !== '' || requestNote !== '';
  const clearRequest = () => {
    setRequestAmount('');
    setAmountLeft(false);
    setRequestLabel('');
    setRequestNote('');
    restartCount();
    setSaid('Request cleared.');
    amountField.current?.focus();
  };

  // Validate the request amount through the wallet core and normalise it.
  useEffect(() => {
    let cancelled = false;
    // A pasted grouped value is fine; spaces are grouping.
    const text = requestAmount.replace(/[\s  ]/g, '');
    if (text === '') {
      setLinkAmount(undefined);
      setRequestNau(null);
      setAmountError(null);
      return;
    }
    // The link carries the amount as the app shows it, eight decimals at
    // most; more would be asked for in one figure and paid in another.
    const tooPrecise = decimalsProblem(text);
    if (tooPrecise) {
      setAmountError(tooPrecise);
      setLinkAmount(undefined);
      setRequestNau(null);
      return;
    }
    void (async () => {
      try {
        const nau = BigInt(await services.core.parseAmount(text));
        if (cancelled) return;
        if (nau <= 0n) {
          setAmountError('The amount must be greater than zero');
          setLinkAmount(undefined);
          setRequestNau(null);
        } else {
          setAmountError(null);
          setLinkAmount(formatNau(nau));
          setRequestNau(nau);
        }
      } catch {
        if (!cancelled) {
          setAmountError('Enter a number, such as 1.5');
          setLinkAmount(undefined);
          setRequestNau(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [requestAmount, services]);

  // The address of the chosen kind and index, and its code: the address
  // alone. Scheme and address are upper-cased for the alphanumeric mode a
  // generation address needs. A PNG, not an SVG: a long press on a phone
  // saves the image, and galleries and downloaders handle PNG everywhere
  // while an SVG data URL often arrives as a broken file. 1200 px keeps a
  // version-40 code (177 modules) at about 7 px per module.
  useEffect(() => {
    let cancelled = false;
    // The old address and code go at once: nobody must copy or scan the
    // previous kind believing it is the one just chosen.
    setAddress('');
    setQr('');
    setAddressError(null);
    void (async () => {
      try {
        // Always from the keys, the main address included: an address shown
        // here is one people pay to, and nothing unprotected stands in for it.
        const a = await services.core.address(kind, index);
        if (cancelled) return;
        setAddress(a);
        try {
          setQr(await QRCode.toDataURL(paymentQrPayload(a), QR_OPTIONS));
        } catch {
          setQr('');
        }
      } catch (e) {
        if (!cancelled) setAddressError(errorText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, index, account, services]);

  // The request's code carries the whole link when it fits; otherwise as
  // much as fits, with a line saying what the link still carries.
  useEffect(() => {
    if (tab !== 'request' || !address) return;
    let cancelled = false;
    void (async () => {
      const render = async (payload: string) => {
        const url = await QRCode.toDataURL(payload, QR_OPTIONS);
        if (!cancelled) setRequestQr(url);
      };
      const withText = Boolean(linkNote || linkLabel);
      try {
        await render(paymentQrPayload(address, linkAmount, linkNote, linkLabel));
        setRequestQrNote(null);
      } catch {
        try {
          await render(paymentQrPayload(address, linkAmount));
          setRequestQrNote(withText ? 'This code cannot hold the name and note, so a sender scanning it will not see them. Share the request instead.' : null);
        } catch {
          try {
            await render(paymentQrPayload(address));
            setRequestQrNote(linkAmount || withText ? 'This code cannot hold the amount, name and note, so a sender scanning it will not see them. Share the request instead.' : null);
          } catch {
            setRequestQr('');
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, address, linkAmount, linkNote, linkLabel]);

  // Where the system share sheet exists, the address can go straight into a
  // message; where it does not, Share would only copy, which Copy already does.
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  // The text on this screen is the shortened address, so a failed copy points
  // to what carries it in full, never to long-pressing the text.
  const copyFailed = canShare ? 'Could not copy. Use Share instead, or let the sender scan the code.' : 'Could not copy. Try again, or let the sender scan the code.';
  // Whatever hands the address on gives it out, on either tab. Copy says it copied on itself.
  const [addressCopied, copyAddress] = useCopied();
  const [requestCopied, copyLink] = useCopied();
  const copy = () => {
    giveOut(kind, index);
    void copyAddress(address, 'Address copied', copyFailed);
  };
  const shareAddress = async () => {
    giveOut(kind, index);
    try {
      await navigator.share({ text: address });
    } catch {
      // Cancelled by the user; nothing to report.
    }
  };
  // Pressed with a field in error, Copy and Share go to that field and its
  // message rather than stay disabled without a reason.
  const requestStops = () => {
    if (!requestInvalid) return false;
    setAmountLeft(true);
    (amountError ? amountField : labelError ? labelField : noteField).current?.focus();
    return true;
  };
  const copyRequest = () => {
    if (requestStops()) return;
    giveOut(kind, index);
    void copyLink(paymentLink, 'Payment request copied', copyFailed);
  };
  // Shown only where the system share sheet exists, as on the Address tab:
  // elsewhere it would only copy, which Copy already does.
  const shareRequest = async () => {
    if (requestStops()) return;
    giveOut(kind, index);
    try {
      await navigator.share({ text: paymentLink });
    } catch {
      // Cancelled by the user; nothing to report.
    }
  };
  // The box shows the address shortened, which is no address at all: text
  // copied from it (a long press, a triple click) is the whole address.
  const copyWhole = (e: ClipboardEvent<HTMLDivElement>) => {
    if (!address) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', address);
    giveOut(kind, index);
    notifications.show({ message: 'Address copied', color: 'green', autoClose: 4000 });
  };

  // Addresses are offered only a few past the newest one that has received
  // something. The sync looks further than that, and what lies between is
  // left for keys another wallet on this seed phrase may have used up.
  const used = account ? nextKeyIndicesOf(account)[kind] : 0;
  const furthest = used + KEY_LOOKAHEAD;
  // How many payments came through each address, for its row in the list:
  // a count of History's own entries, which the row's link then shows.
  const payments = paymentCounts(entries, coins);
  // The list, for the type showing: its main address first, then each with
  // a name, a payment or given out, and the one showing.
  const listed = [
    ...new Set([
      0,
      index,
      ...[...Object.keys(labels), ...given, ...payments.keys()].filter((k) => k.startsWith(`${kind}:`)).map((k) => Number(k.slice(kind.length + 1))),
    ]),
  ]
    .filter((i) => Number.isSafeInteger(i) && i >= 0)
    .sort((a, b) => a - b);
  // Each new address is the first past every one in the list (named, paid
  // or given out) and past the one showing: never one someone may already
  // have. It is added to the list where it is asked for, so nothing above
  // it moves, and is given out at once: its code can be scanned from the
  // screen. Once the next one would be past the last offered, New address
  // rests with its line, and focus goes to the row just added.
  const ofKind = (k: string) => (k.startsWith(`${kind}:`) ? Number(k.slice(kind.length + 1)) : -1);
  // Nor one a send's change is going to, while that send is being made or
  // is not settled: whoever held the address would read the change.
  const changeKeys = [sendJob && !sendJob.done ? sendJob.changeKey : undefined, ...history.filter((h) => h.kind === 'sent' && h.status !== 'confirmed').map((h) => h.changeKey)].filter((k): k is string => typeof k === 'string');
  const takenUpTo = Math.max(0, index, ...[...Object.keys(labels), ...given, ...payments.keys(), ...changeKeys].map(ofKind).filter(Number.isSafeInteger));
  const nextNew = Math.max(used, takenUpTo + 1);
  const canNew = nextNew <= furthest;
  const nextUnused = () => {
    if (!canNew) return;
    setIndices({ ...indices, [kind]: nextNew });
    giveOut(kind, nextNew);
    setSaid(`${KIND_LABELS[kind]} address ${nextNew} is showing. Payments to it arrive in this wallet like any other.`);
    if (nextNew + 1 > furthest) setTimeout(() => rowButtons.current.get(addressKey(kind, nextNew))?.focus(), 0);
  };
  // Choosing a row shows that address on the tab in use: on a request, the
  // request moves to it. The row stays under the finger; the code above changes.
  const showIndex = (i: number) => {
    setIndices((all) => ({ ...all, [kind]: i }));
    const which = `${KIND_LABELS[kind]} ${i === 0 ? 'main address' : `address ${i}`}`;
    setSaid(tab === 'request' ? `The request is now to ${which}.` : `${which} is showing.`);
  };
  // Another type shows its own addresses, from the one of it shown last.
  const chooseKind = (k: KeyKind) => {
    setKind(k);
    setSaid(`${KIND_LABELS[k]} ${indices[k] === 0 ? 'main address' : `address ${indices[k]}`} is showing.`);
  };
  useEffect(() => {
    if (index > furthest) setIndices((all) => ({ ...all, [kind]: furthest }));
  }, [index, furthest, kind]);

  const requestInvalid = Boolean(amountError || noteError || labelError);
  // Copy and Share point to View-only's caution while it shows.
  const cautionId = kind === 'viewing' ? 'kind-note' : undefined;
  // The note above the code: what came to the address showing. A payment on
  // its way reads as information, never as done: it is final only once a
  // block confirms it. Only a confirmed payment, or a request confirmed in
  // full, takes the check.
  const show = (nau: bigint) => (hidden ? '••••' : showNau(nau));
  const addressArrival: { done: boolean; text: string } | null =
    arrivingNau > 0n
      ? { done: false, text: hidden ? 'A payment to this address is pending until a block confirms it.' : `${showNau(arrivingNau)} NPT to this address is pending until a block confirms it.` }
      : visitConfirmedNau > 0n
        ? { done: true, text: hidden ? 'A payment to this address arrived.' : `${showNau(visitConfirmedNau)} NPT received.` }
        : null;
  // For a request, how much of it came during this visit, against the amount asked.
  const visitNau = visitPendingNau + visitConfirmedNau;
  const requestArrival: { done: boolean; text: string } | null =
    requestNau === null
      ? addressArrival
      : visitNau === 0n
        ? null
        : visitPendingNau > 0n
          ? {
              done: false,
              text:
                visitConfirmedNau > 0n
                  ? `${show(visitNau)}${visitNau < requestNau ? ` of ${showNau(requestNau)}` : ''} NPT arrived; ${show(visitPendingNau)} NPT of it is pending until a block confirms it.`
                  : `${show(visitNau)}${visitNau < requestNau ? ` of ${showNau(requestNau)}` : ''} NPT is pending until a block confirms it.`,
            }
          : visitNau >= requestNau
            ? { done: true, text: `Paid in full: ${show(visitNau)} NPT.` }
            : { done: false, text: `${show(visitNau)} of ${showNau(requestNau)} NPT received.` };
  const noteOf = (note: { done: boolean; text: string } | null) =>
    note === null ? null : note.done ? <Done role={undefined} onClose={restartCount} closeLabel="Dismiss"><Spoken text={note.text} /></Done> : <Info><Spoken text={note.text} /></Info>;

  // The parts of each tab, for the two arrangements below. Which address it
  // is, shared by both tabs and most often Standard's main one: its type, a
  // labelled field as every select is, then the addresses of that type (the
  // main one first, then each with a name or a payment), then a new one.
  const whichAddress = (
    <Stack gap={6}>
      <ChoiceField
        label="Address type"
        value={kind}
        choices={(Object.keys(KIND_LABELS) as KeyKind[]).map((k) => ({ value: k, name: KIND_LABELS[k], note: <Spoken text={KIND_LINES[k]} /> }))}
        onChoose={(k) => chooseKind(k as KeyKind)}
        more={{ label: 'Compare address types', onSelect: () => setComparing(true) }}
      />
      <div role="group" aria-label={`${KIND_LABELS[kind]} addresses`}>
        {listed.map((i) => {
          const k = addressKey(kind, i);
          const current = i === index;
          const count = payments.get(k) ?? 0;
          const name = labels[k];
          const title = addressTitle(kind, i);
          // Only a new address is named; a main address named before can still lose its name.
          const nameable = i > 0;
          // Who it is for leads when it has a name, with its number beneath; one
          // without a name has the way to name it there. The count of its payments
          // ends the row, and leads to them: History, narrowed to this address.
          const number = i === 0 ? 'Main address' : `Address ${i}`;
          const countText = count === 1 ? '1 payment' : `${count} payments`;
          const countLink =
            count > 0 ? (
              <UnstyledButton onClick={() => navigate('/', { state: { paidTo: k } })} aria-label={`${countText} to ${name ? `your address for ${name}` : title}, show in History`} className="vault-address-link">
                {countText}
              </UnstyledButton>
            ) : null;
          const nameIt =
            nameable && !name ? (
              <UnstyledButton
                onClick={() => setNaming({ kind, index: i })}
                aria-label={`Name it, ${title}`}
                className="vault-address-link"
                ref={(el: HTMLButtonElement | null) => {
                  if (el) nameButtons.current.set(k, el);
                  else nameButtons.current.delete(k);
                }}
              >
                Name it
              </UnstyledButton>
            ) : null;
          const under = name ? number : nameIt;
          return (
            <div key={k} className="vault-row vault-address-row vault-address-linked">
              {/* The look of a radio, not one: the row is the button. */}
              <Radio.Indicator checked={current} className="vault-address-radio" aria-hidden />
              <span className="vault-address-title">
                {/* The button is the name; it reaches over the whole row, under the links and the row's end (global.css). */}
                <UnstyledButton
                  className="vault-address-show"
                  onClick={() => showIndex(i)}
                  aria-current={current || undefined}
                  ref={(el: HTMLButtonElement | null) => {
                    if (el) rowButtons.current.set(k, el);
                    else rowButtons.current.delete(k);
                  }}
                >
                  <Text span size="md" fw={600} className="vault-row-title">
                    {name ? <bdi>{name}</bdi> : number}
                  </Text>
                </UnstyledButton>
                {under && (
                  <Text span display="block" size="sm" c="dimmed">
                    {under}
                  </Text>
                )}
              </span>
              <div className="vault-address-action vault-address-ends">
                {countLink}
                {name && (
                  <Menu position="bottom-end">
                    <MoreButton
                      label={`More for ${title}`}
                      buttonRef={(el: HTMLButtonElement | null) => {
                        if (el) moreButtons.current.set(k, el);
                        else moreButtons.current.delete(k);
                      }}
                    />
                    <Menu.Dropdown>
                      {nameable && (
                        <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => setNaming({ kind, index: i })}>
                          Rename
                        </Menu.Item>
                      )}
                      {/* Red, as Remove is in every other menu. */}
                      <Menu.Item
                        leftSection={<IconTrash size={16} />}
                        c="var(--v-danger-text)"
                        className="danger"
                        onClick={() => {
                          setUnnameError(null);
                          setUnnaming({ kind, index: i });
                        }}
                      >
                        Remove name
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                )}
              </div>
            </div>
          );
        })}
        <div className="vault-row vault-address-row">
          <UnstyledButton ref={newRef} className="vault-address-show vault-address-new" onClick={nextUnused} disabled={!canNew}>
            <span className="vault-address-mark" aria-hidden>
              <IconPlus size={16} />
            </span>
            <span className="vault-address-title">
              <Text span display="block" size="sm" fw={600}>
                New address
              </Text>
              {/* Why a new one, on the row that makes it; at the limit, why
                  there is none. View-only is for watching, not for payers.
                  A payment announced on the chain carries its address's
                  receiver identifier in the clear (message[1]; neptune-wallet
                  calls it "a public fingerprint"), the same for every payment
                  to that address, so anyone reading the chain can group them,
                  never seeing the amounts. */}
              {!canNew ? (
                <Text span display="block" size="sm" c="dimmed">
                  More addresses open up once one of these has received a payment.
                </Text>
              ) : (
                kind !== 'viewing' && (
                  <Text span display="block" size="sm" c="dimmed">
                    Give each payer their own; anyone reading the blockchain can see which payments went to one address.
                  </Text>
                )
              )}
            </span>
          </UnstyledButton>
        </div>
      </div>
      {/* For the address showing. Seldom wanted, so a quiet line at the list's foot. */}
      {services.core.watchAccess && (
        <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start" onClick={() => setWatching({ kind, index })} aria-label={`Viewing key of ${addressTitle(kind, index)}`}>
          Viewing key of this address
        </UnstyledButton>
      )}
    </Stack>
  );
  // Copy, Share and the code always carry the address in full, and so does
  // text copied from the box; a Standard address runs to some 3,500
  // characters, which nobody reads, so the box shows it shortened, for
  // recognising it by its start and end.
  const addressCode = qr ? <QrCode src={qr} alt={`${KIND_LABELS[kind]} address QR code`} onOpen={() => { giveOut(kind, index); setEnlarged('address'); }} /> : !addressError && <QrPending />;
  const boxWith = (asks: ReactNode, note?: string) => (
    <>
      <div className="vault-address-box" onCopy={copyWhole}>
        {asks && <span className="vault-address-asks">{asks}</span>}
        {note && <bdi className="vault-address-note">{note}</bdi>}
        <span className="vault-address-text">{address ? abbreviateAddress(address) : addressError ? 'No address' : 'Making the address…'}</span>
      </div>
      {addressError && <ErrorLine>Could not make this address: {addressError}</ErrorLine>}
    </>
  );
  const addressBox = boxWith(null);
  // Under a request's code, what it carries over the address, so that the
  // two tabs' boxes tell their codes apart: the amount and the name, then
  // the note, cut to one line. The full-screen code says the same.
  const requestAsks =
    !requestInvalid && (requestNau || linkLabel) ? (
      <>
        {requestNau ? `${showNau(requestNau)} NPT` : null}
        {requestNau && linkLabel ? ' · ' : null}
        {linkLabel && <bdi>{linkLabel}</bdi>}
      </>
    ) : null;
  const shownNote = requestInvalid ? undefined : linkNote;
  const requestBox = boxWith(requestAsks, shownNote);
  // Its exposure cannot be taken back: read right before sharing.
  const viewingCaution = kind === 'viewing' && <Caution id="kind-note">{VIEWING_CAUTION}</Caution>;
  const addressActions = (
    <Group className="vault-receive-actions">
      {/* One word, as Share is: the code says what it copies, and
          so does the note it leaves. A screen reader hears it whole. */}
      <Button className={addressCopied ? 'vault-copied' : undefined} leftSection={addressCopied ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={copy} disabled={!address} aria-label={addressCopied ? 'Address copied' : 'Copy address'} aria-describedby={cautionId}>
        {addressCopied ? 'Copied' : 'Copy'}
      </Button>
      {canShare && (
        <Button variant="light" leftSection={<IconShare size={16} />} onClick={() => void shareAddress()} disabled={!address} aria-describedby={cautionId}>
          Share
        </Button>
      )}
    </Group>
  );
  const requestFields = (
    <>
      {/* Clear at the label's end, where the form starts, always in its place
          and pressable only while there is something to clear. */}
      <div>
        <div className="vault-amount-head">
          <Input.Label htmlFor={amountId}>
            Amount<span className="sr-only"> in NPT</span> (optional)
          </Input.Label>
          <UnstyledButton type="button" onClick={clearRequest} disabled={!hasRequest} aria-label="Clear the request" c={hasRequest ? 'var(--v-accent-text)' : 'var(--v-faint)'} fz="sm" className="vault-tap-link">
            Clear
          </UnstyledButton>
        </div>
        <TextInput
          id={amountId}
          ref={amountField}
          mt="calc(var(--mantine-spacing-xs) / 2)"
          // The unit in the field, as on Send.
          rightSection={
            <span className="vault-amount-unit" aria-hidden>
              NPT
            </span>
          }
          rightSectionWidth={56}
          rightSectionPointerEvents="none"
          inputMode="decimal"
          value={requestAmount}
          onChange={(e) => {
            setRequestAmount(e.currentTarget.value);
            setAmountLeft(false);
          }}
          onBlur={() => setAmountLeft(true)}
          error={amountLeft ? amountError : null}
          description={requestEstimate && <Spoken text={requestEstimate} />}
          inputWrapperOrder={['label', 'input', 'description', 'error']}
        />
      </div>
      {/* All three shown from the start: a request is written before it is
          shared, so they read as what a request can hold, not a hidden extra. */}
      <div className="vault-request-pair">
        <TextInput
          ref={labelField}
          label="Your name (optional)"
          description="Shown to the sender as an unverified name."
          autoComplete="name"
          value={requestLabel}
          onChange={(e) => setRequestLabel(e.currentTarget.value)}
          error={labelError}
          maxLength={255}
        />
        <TextInput
          ref={noteField}
          label="Note for the sender (optional)"
          description="Shown to the sender only; it does not reach you."
          value={requestNote}
          onChange={(e) => setRequestNote(e.currentTarget.value)}
          error={noteError}
          maxLength={255}
        />
      </div>
    </>
  );
  // While the amount is unfinished the code keeps its place.
  const requestCode = requestInvalid ? <QrPending waiting={false} /> : requestQr ? <QrCode src={requestQr} alt="Payment request QR code" onOpen={() => { giveOut(kind, index); setEnlarged('request'); }} /> : <QrPending />;
  const requestCodeNote = requestQrNote && !requestInvalid && (
    <Text size="sm" c="dimmed">
      {requestQrNote}
    </Text>
  );
  const requestActions = (
    <Group className="vault-receive-actions">
      <Button className={requestCopied ? 'vault-copied' : undefined} leftSection={requestCopied ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={copyRequest} aria-label={requestCopied ? 'Request copied' : 'Copy request'} aria-describedby={cautionId}>
        {requestCopied ? 'Copied' : 'Copy'}
      </Button>
      {canShare && (
        <Button variant="light" leftSection={<IconShare size={16} />} onClick={() => void shareRequest()} aria-describedby={cautionId}>
          Share
        </Button>
      )}
    </Group>
  );
  const tabList = (
    <Tabs.List grow>
      <Tabs.Tab value="address">Address</Tabs.Tab>
      {/* What is shared, as the Address tab says it: the app's one word for it. */}
      <Tabs.Tab value="request">Payment request</Tabs.Tab>
    </Tabs.List>
  );

  return (
    <Paper className={phone ? 'vault-bare' : undefined} p={phone ? 0 : undefined}>
      <Stack>
        <Title order={2} className="sr-only">
          Receive
        </Title>
        <div className="sr-only" role="status">
          {said}
        </div>
        {/* What the card is for comes first, then the code and what to do
            with it, and which address it is for. */}
        <Tabs value={tab} onChange={(v) => setTab((v as Tab) ?? 'address')} className="vault-tabs" keepMounted={false}>
          {wide ? (
            // Two columns on either tab: on the left the switch, then what
            // sets the code (the request's fields, and which address it is);
            // on the right, level with the switch, the code, the address it
            // carries, shortened, and Copy and Share, the same on both tabs.
            <div className="vault-receive-wide">
              <Stack className="vault-receive-main">
                {tabList}
                <Tabs.Panel value="address">
                  <Stack>
                    {noteOf(addressArrival)}
                    {short && addressBox}
                    {short && viewingCaution}
                    {short && addressActions}
                    {whichAddress}
                  </Stack>
                </Tabs.Panel>
                <Tabs.Panel value="request">
                  <Stack>
                    {requestFields}
                    {noteOf(requestArrival)}
                    {whichAddress}
                  </Stack>
                </Tabs.Panel>
              </Stack>
              {/* Outside the panels, so that it can stand beside the switch.
                  Keyed by the tab, it comes in as a panel does. */}
              <Stack key={tab} className="vault-receive-share">
                {tab === 'address' ? (
                  <>
                    {addressCode}
                    {!short && addressBox}
                    {!short && viewingCaution}
                    {!short && addressActions}
                  </>
                ) : (
                  <>
                    {requestCode}
                    {requestCodeNote}
                    {requestBox}
                    {viewingCaution}
                    {requestActions}
                  </>
                )}
              </Stack>
            </div>
          ) : (
            // One column: the code first and then what to do with it on the
            // Address tab. On a request, its fields, then Copy and Share,
            // within reach of whoever just filled them in, then the code
            // they act on. Which address it is goes under either.
            <Stack>
              {tabList}
              <Tabs.Panel value="address">
                <Stack>
                  {noteOf(addressArrival)}
                  {addressCode}
                  <Stack>
                    {addressBox}
                    {viewingCaution}
                    {addressActions}
                  </Stack>
                </Stack>
              </Tabs.Panel>
              <Tabs.Panel value="request">
                <Stack>
                  {requestFields}
                  {noteOf(requestArrival)}
                  {viewingCaution}
                  {requestActions}
                  {requestCode}
                  {requestCodeNote}
                </Stack>
              </Tabs.Panel>
              {whichAddress}
            </Stack>
          )}
        </Tabs>

        <Sheet
          opened={naming !== null}
          onClose={() => {
            if (naming) refocus(addressKey(naming.kind, naming.index));
            setNaming(null);
          }}
          title={naming && labels[addressKey(naming.kind, naming.index)] ? 'Rename address' : 'Name address'}
          returnFocus={false}
        >
          {naming && (
            <AddressNameForm
              title={addressTitle(naming.kind, naming.index)}
              initial={labels[addressKey(naming.kind, naming.index)] ?? ''}
              onCancel={() => {
                refocus(addressKey(naming.kind, naming.index));
                setNaming(null);
              }}
              onSave={async (text) => {
                await nameAddress(naming.kind, naming.index, text);
                setSaid(`${addressTitle(naming.kind, naming.index)} is now named ${cleanLabel(text)}.`);
                refocus(addressKey(naming.kind, naming.index));
                setNaming(null);
              }}
            />
          )}
        </Sheet>
        <Sheet
          opened={unnaming !== null}
          onClose={() => {
            if (unnaming) refocus(addressKey(unnaming.kind, unnaming.index));
            setUnnaming(null);
          }}
          title="Remove name"
          returnFocus={false}
        >
          {unnaming && (
            <Stack>
              <Text size="sm">
                Remove the name <bdi>{labels[addressKey(unnaming.kind, unnaming.index)]}</bdi> from {addressTitle(unnaming.kind, unnaming.index)}? Payments to it still arrive, and History no longer names it.
              </Text>
              <Group grow>
                <Button
                  variant="default"
                  onClick={() => {
                    refocus(addressKey(unnaming.kind, unnaming.index));
                    setUnnaming(null);
                  }}
                >
                  Cancel
                </Button>
                <Button color="red" onClick={() => void removeName(unnaming.kind, unnaming.index)}>
                  Remove
                </Button>
              </Group>
              {unnameError && <ErrorLine>{unnameError}</ErrorLine>}
            </Stack>
          )}
        </Sheet>
        <ViewingKeySheet
          of={watching}
          title={watching ? addressTitle(watching.kind, watching.index) : ''}
          onShown={() => {
            if (watching) giveOut(watching.kind, watching.index);
          }}
          onClose={() => setWatching(null)}
        />
        <Sheet opened={comparing} onClose={() => setComparing(false)} title="Address types">
          <Stack gap="md">
            {(Object.keys(KIND_LABELS) as KeyKind[]).map((k) => (
              <Stack key={k} gap={4}>
                <Text size="sm" fw={600}>
                  {KIND_LABELS[k]}{' '}
                  <Text span size="sm" fw={400} c="dimmed">
                    · {KIND_PROTOCOL[k]} address
                  </Text>
                </Text>
                <Text size="sm" c="dimmed">
                  <Spoken text={KIND_NOTES[k]} />
                </Text>
              </Stack>
            ))}
          </Stack>
        </Sheet>
        <QrFullScreen
          opened={enlarged !== null && Boolean(enlarged === 'request' ? requestQr : qr)}
          onClose={() => setEnlarged(null)}
          src={enlarged === 'request' ? requestQr : qr}
          // The name people choose by as the title, and the protocol's own on a
          // quieter line beneath, for checking against another wallet or the node.
          title={enlarged === 'request' ? 'Payment request' : `${KIND_LABELS[kind]} address`}
          subtitle={enlarged === 'request' ? `${KIND_LABELS[kind]} address · ${KIND_PROTOCOL[kind]}` : KIND_PROTOCOL[kind]}
          // The title says what kind of address it is; under the code goes the
          // address itself, and for a request what it asks for above it.
          asks={enlarged === 'request' ? requestAsks : null}
          note={enlarged === 'request' ? shownNote : undefined}
          caption={address ? abbreviateAddress(address) : ''}
        />
      </Stack>
    </Paper>
  );
}

/** Who one address was given to, from the address list. Removing a name is the row menu's other item. */
function AddressNameForm({ title, initial, onSave, onCancel }: { title: string; initial: string; onSave: (text: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text).catch((err: Error) => setError(errorText(err)));
      }}
    >
      <Stack>
        <TextInput
          label={`Who is ${title} for?`}
          description="Payments to this address show this name in History. Kept on this device and in its backup files, never sent anywhere."
          value={text}
          maxLength={ADDRESS_LABEL_MAX}
          onChange={(e) => {
            setText(e.currentTarget.value);
            setError(null);
          }}
          error={error}
          errorProps={{ role: 'alert' }}
          data-autofocus
        />
        <Group grow>
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!cleanLabel(text)}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
