// What a screen shows for an error it catches. Most of the app's errors are
// sentences written for a person, and they are shown as written. Some are
// an internal's own words ("wallet is locked", "store: entry 4 is not
// sealed"). The ones a person can act on get a sentence of their own here,
// and the rest get one calm line, with the original kept for Report a problem.

/** In place of an internal's words that give a person nothing to go on. */
export const UNEXPECTED = 'Something went wrong on this device. Try again; if it happens again, see Report a problem.';

const LOCKED = 'This wallet is locked. Unlock it and try again.';

/** Internal texts a person can act on, and what is said in their place. */
const KNOWN: [RegExp, string][] = [
  [/^(store: )?wallet( \S+)? is locked$/, LOCKED],
  [/^This wallet's \w+ cannot be read right now: wallet is locked$/, LOCKED],
  [/^account not found$/, 'This wallet is no longer on this device.'],
  [/^contact not found$/, 'This contact is no longer saved.'],
  [/^a proof is already running$/, 'Another send is still being prepared. Wait for it to finish, then try again.'],
  [/^not a Neptune Onyx backup file$/, 'This is not a Neptune Onyx backup file.'],
  [/^unsupported envelope version /, 'This wallet data is in a format this version of the app does not read. Update the app, then try again.'],
  [/^insufficient funds\b/, 'There is not enough in this wallet to spend for that amount and its fee.'],
  [/^node returned /, "The node's answer about your coins could not be used. Try again, or choose another node in Settings, Advanced."],
];

/** Texts that are plainly an internal's: a part's name and a colon first, or one of the few written without. */
const INTERNAL: RegExp[] = [
  /^[a-z][A-Za-z_]*: /,
  /^(strategy failed|transaction is not transferable|no FRI parameters|its height cannot be read|cannot decode blocks|triton-vm proving failed|open_ensure_parent_dir_exists)\b/,
  /^(the app does not move \w+ yet|no account|wallet worker failed)$/,
  /^(no 2d context|unknown wallet operation|unknown key kind)\b/,
];

let last: { at: number; text: string } | null = null;

/** The last internal text shown as the general line, and when: Report a problem lists it. */
export function lastUnexpected(): { at: number; text: string } | null {
  return last;
}

/** An error's text as a screen shows it. */
export function errorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error ?? '')).trim();
  for (const [pattern, sentence] of KNOWN) if (pattern.test(text)) return sentence;
  if (text === '' || INTERNAL.some((pattern) => pattern.test(text))) {
    last = { at: Date.now(), text: text || 'An error with no text' };
    console.warn('Shown in general words:', error);
    return UNEXPECTED;
  }
  // The core writes some of its sentences to follow "Nothing was sent:", so they start small.
  return text.charAt(0).toUpperCase() + text.slice(1);
}
