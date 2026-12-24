import { t } from '../i18n/translate';
// Abbreviated address display, the same rule as neptune-wallet's
// to_bech32m_abbreviated: the human-readable prefix plus eight characters,
// three dots, and the last eight characters.

/**
 * What a send pays that is not an address but one of this app's own codes
 * (app/vaults.ts, app/names.ts), in words; null for an address.
 */
function ownCode(text: string): string | null {
  if (/^\s*abyss-vault:/i.test(text)) return t('Vault with an heir');
  if (/^\s*abyss-shared:/i.test(text)) return t('Shared vault');
  const name = /^\s*abyss-name:1:([a-z0-9-]+):/i.exec(text);
  // Which address gets the name is said too: only the core can tell whether it is one's own, and it refuses one that is not.
  return name ? t(`Taking the name ${name[1].toLowerCase()}.npt for ${abbreviateAddress(text.trim().split(':')[3] ?? '')}`) : null;
}

/**
 * The one shortened form of an address, wherever the app shows one: a list
 * row, a card, a sentence. Its sixteen characters (80 bits) are more than an
 * address made to look like another can match.
 */
export function abbreviateAddress(address: string): string {
  const own = ownCode(address);
  if (own) return own;
  const hrpLen = address.indexOf('1');
  if (hrpLen < 0) return address;
  const firstLen = hrpLen + 8;
  const lastLen = 8;
  if (address.length <= firstLen + lastLen) return address;
  return `${address.slice(0, firstLen)}…${address.slice(-lastLen)}`;
}

/**
 * The kind an address string belongs to, from its prefix: the label people
 * choose by (intent) and the protocol's own name (mechanism).
 */
export function addressKind(address: string): { intent: string; protocol: string } {
  const hrp = address.toLowerCase().slice(0, Math.max(address.indexOf('1'), 0));
  if (hrp.startsWith('nolga')) return { intent: 'Standard', protocol: 'Generation' };
  if (hrp.startsWith('nechvk')) return { intent: 'Viewing key', protocol: 'EC hybrid viewing key' };
  if (hrp.startsWith('nech')) return { intent: 'Short', protocol: 'EC hybrid' };
  if (hrp.startsWith('nview')) return { intent: 'View-only', protocol: 'Viewing' };
  if (hrp.startsWith('nolsym')) return { intent: 'Symmetric key', protocol: 'Symmetric' };
  return { intent: 'Unknown', protocol: 'unknown kind' };
}

/**
 * The kind of an address in plain words, for lists and the review, or null
 * for a Standard one: nearly every address is Standard, and a tag nobody can
 * act on is noise. The protocol's name stays on Receive and the full-screen code.
 */
export function addressKindNote(address: string): string | null {
  if (ownCode(address)) return null;
  const { intent } = addressKind(address);
  if (intent === 'Standard') return null;
  if (intent === 'Short' || intent === 'View-only') return `${intent} address`;
  return intent === 'Unknown' ? 'Unknown kind' : intent;
}

/** "Standard (Generation)": intent first, mechanism in brackets. */
export function addressKindLabel(address: string): string {
  const k = addressKind(address);
  return k.protocol === 'unknown kind' ? 'Unknown kind' : `${k.intent} (${k.protocol})`;
}

export interface PaymentText {
  /** Lower-case address, or '' when the text is not usable. */
  address: string;
  /** Requested amount in NPT as written, when present and well-formed. */
  amount?: string;
  /** Payee name and payment description from the link, for the payer's eyes only. */
  label?: string;
  message?: string;
  /** Why the text was rejected, when it was. */
  error?: string;
}

/**
 * What a name or a note may not contain, in a link being read and in one
 * being made alike: C0 and C1 control characters, the line and paragraph
 * separators, and the bidirectional embeddings, overrides and isolates,
 * which can make text read as something other than what it says.
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_IN_META = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** Percent-decoded once, `+` literal, at most 255 bytes; undefined when absent or unusable. */
function decodeMeta(value: string): string | undefined | null {
  if (value === '') return undefined;
  let text: string;
  try {
    text = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (new TextEncoder().encode(text).length > 255) return null;
  // Control characters, line separators and bidirectional overrides have no
  // place in a name or a note: the same characters the link maker refuses
  // (metaProblem below), so a link cannot carry in what the app would not
  // let its own user type. Written as escapes: raw control bytes in this
  // line once made git treat the whole file as binary, and its diffs unreadable.
  if (FORBIDDEN_IN_META.test(text)) return null;
  return text === '' ? undefined : text;
}

const AMOUNT_RE = /^(0|[1-9][0-9]*)(\.[0-9]{1,32})?$/;
const RESERVED = new Set(['address', 'reference', 'memo']);

// Messages in everyday words that say what to do, which is mostly to ask
// for the request again, not in the standard's (payload, parameter).
const DAMAGED = 'This payment request is damaged. Ask for a new one.';
const NOT_YET = 'This payment request uses something this wallet cannot do yet. Ask for one with a single address.';

/**
 * Text scanned from a QR code or pasted, per NIP-002: a `neptunecash:`
 * payment URI (scheme case-insensitive, address literal and single-case,
 * optional `amount`, `label` and `message` ignored here, reserved names
 * rejected), the legacy address-only `npt:` payload, or a bare address.
 */
export function parsePaymentText(text: string): PaymentText {
  const t = text.trim();
  if (t === '') return { address: '', error: 'There is nothing to read.' };
  const colon = t.indexOf(':');
  const scheme = colon >= 0 ? t.slice(0, colon).toLowerCase() : null;
  if (/\s/.test(t)) {
    const what = scheme === 'neptunecash' || scheme === 'npt' ? 'This payment request' : 'This address';
    return { address: '', error: `${what} has spaces or line breaks in it. Copy it again in one piece.` };
  }
  let rest = colon >= 0 ? t.slice(colon + 1) : t;

  if (scheme === 'npt') {
    // Legacy wallet payload: address only, never a query.
    if (rest.includes('?')) return { address: '', error: DAMAGED };
    return checkAddress(rest);
  }
  if (scheme !== null && scheme !== 'neptunecash') return { address: '', error: `This is a "${scheme}" link, not a Neptune Cash payment request.` };
  if (rest.includes('#')) return { address: '', error: DAMAGED };

  let amount: string | undefined;
  let label: string | undefined;
  let message: string | undefined;
  const q = rest.indexOf('?');
  if (q >= 0) {
    const query = rest.slice(q + 1);
    rest = rest.slice(0, q);
    const seen = new Set<string>();
    for (const part of query === '' ? [] : query.split('&')) {
      const eq = part.indexOf('=');
      const name = eq >= 0 ? part.slice(0, eq) : part;
      const value = eq >= 0 ? part.slice(eq + 1) : '';
      if (!/^[a-z0-9._~-]+$/.test(name) || seen.has(name)) return { address: '', error: DAMAGED };
      seen.add(name);
      if (RESERVED.has(name) || /^(address|amount)\.[0-9]+$/.test(name) || name.startsWith('req-')) return { address: '', error: NOT_YET };
      if (name === 'amount') {
        if (!AMOUNT_RE.test(value)) return { address: '', error: 'The amount in this payment request is not a valid amount. Ask for a new one.' };
        amount = value;
      }
      if (name === 'label' || name === 'message') {
        const decoded = decodeMeta(value);
        if (decoded === null) return { address: '', error: `The ${name === 'label' ? 'name' : 'note'} in this payment request is damaged. Ask for a new one.` };
        // A value of only whitespace shows nothing; treat it as absent.
        const trimmed = (decoded ?? '').trim();
        if (trimmed !== '') {
          if (name === 'label') label = trimmed;
          else message = trimmed;
        }
      }
      // Unknown names are ignored.
    }
  }
  const checked = checkAddress(rest);
  return checked.error ? checked : { ...checked, amount, label, message };
}

function checkAddress(raw: string): PaymentText {
  if (raw === '') return { address: '', error: 'This payment request has no address in it. Ask for a new one.' };
  if (!/^[A-Za-z0-9]+$/.test(raw)) return { address: '', error: 'This address has characters that no address has. Copy it again.' };
  if (/[a-z]/.test(raw) && /[A-Z]/.test(raw)) return { address: '', error: 'This address mixes capital and small letters, which no address does. Copy it again as it was given.' };
  return { address: raw.toLowerCase() };
}

/** A NIP-002 payment URI. `amount` must already be a conforming decimal. */
export function paymentUri(address: string, amount?: string, message?: string, label?: string): string {
  const params: string[] = [];
  if (amount) params.push(`amount=${amount}`);
  if (label) params.push(`label=${encodeURIComponent(label)}`);
  if (message) params.push(`message=${encodeURIComponent(message)}`);
  return `neptunecash:${address.toLowerCase()}${params.length ? `?${params.join('&')}` : ''}`;
}

/**
 * Why a label or message cannot go into a link, or null when it can: at most
 * 255 bytes of UTF-8, and none of the control and directional-formatting
 * characters NIP-002 forbids. Percent-encoding is the generator's job.
 */
export function metaProblem(text: string): string | null {
  if (new TextEncoder().encode(text).length > 255) return 'Too long: keep it under about 250 letters.';
  if (FORBIDDEN_IN_META.test(text)) return 'Line breaks and control characters are not allowed';
  return null;
}

/**
 * The QR payload for a URI: scheme and address upper-cased so they take the
 * alphanumeric mode a generation address needs; the query, if any, stays as
 * written (it needs byte mode and only fits when the encoder segments).
 */
export function paymentQrPayload(address: string, amount?: string, message?: string, label?: string): string {
  const uri = paymentUri(address, amount, message, label);
  const query = uri.slice('neptunecash:'.length + address.length);
  return `NEPTUNECASH:${address.toUpperCase()}${query}`;
}
