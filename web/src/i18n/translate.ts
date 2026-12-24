// The app in French. Every text is written once, in English, where it is
// used; fr.json gives the French for it, and jsx-runtime.ts asks for it as
// an element is made. So no screen has to know about languages, errors keep
// the English text the code tells them apart by, and a text without a
// translation yet shows in English rather than not at all.
//
// A key may hold numbered gaps: "{0} NPT to {1}" stands for that sentence
// around any amount and any name, and what filled a gap is put back where
// the French has it.

import fr from './fr.json';

export type Lang = 'en' | 'fr';
const CHOICE = 'abyss-lang';

function kept(): Lang | null {
  try {
    const value = localStorage.getItem(CHOICE);
    return value === 'fr' || value === 'en' ? value : null;
  } catch {
    return null;
  }
}

/** The language now showing: the one chosen in Settings, else the device's when it is French. Changed by a reload. */
export const LANG: Lang = kept() ?? (typeof navigator !== 'undefined' && /^fr\b/i.test(navigator.language ?? '') && !import.meta.env?.VITEST ? 'fr' : 'en');

export function chooseLang(lang: Lang): void {
  localStorage.setItem(CHOICE, lang);
}

const GAP = /\{(\d+)\}/g;
interface Pattern {
  /** The key's longest piece of fixed text: a quick no for most. */
  piece: string;
  match: RegExp;
  /** Which gap each group of `match` is. */
  gaps: number[];
  to: string;
}

export function translator(entries: Record<string, string>) {
  const patterns: Pattern[] = Object.entries(entries)
    .filter(([from]) => /\{\d+\}/.test(from))
    .map(([from, to]) => ({ from, to, fixed: from.replace(GAP, '') }))
    // The more a pattern fixes, the surer it is: those are tried first.
    .sort((a, b) => b.fixed.length - a.fixed.length)
    .map(({ from, to }) => ({
      piece: from.split(/\{\d+\}/).reduce((a, b) => (b.length > a.length ? b : a), ''),
      match: new RegExp(`^${from.split(/\{\d+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*?)')}$`, 's'),
      gaps: [...from.matchAll(GAP)].map((m) => Number(m[1])),
      to,
    }));
  const known = new Map<string, string>();

  const look = (text: string, deep: number): string => {
    // A single word in small letters, or a row of them, may be a seed phrase: never touched.
    if (!/\p{L}{2}/u.test(text) || /^[a-z]+(?: [a-z]+){11,}$/.test(text) || /^[a-z]+$/.test(text)) return text;
    const exact = Object.hasOwn(entries, text) ? entries[text] : undefined;
    if (exact !== undefined) return exact;
    for (const p of patterns) {
      if (!text.includes(p.piece)) continue;
      const m = p.match.exec(text);
      if (!m) continue;
      const filled = new Map(p.gaps.map((gap, i) => [gap, deep > 0 ? around(m[i + 1], deep - 1) : m[i + 1]]));
      return p.to.replace(GAP, (_, gap: string) => filled.get(Number(gap)) ?? '');
    }
    return text;
  };
  /** The space around a text is the layout's, not the sentence's. */
  const around = (text: string, deep: number): string => {
    const core = text.trim();
    if (core === '') return text;
    const start = text.indexOf(core);
    return text.slice(0, start) + look(core, deep) + text.slice(start + core.length);
  };
  return (text: string): string => {
    const before = known.get(text);
    if (before !== undefined) return before;
    const after = around(text, 2);
    if (known.size > 4000) known.clear();
    known.set(text, after);
    return after;
  };
}

const french = translator(fr);

/** A text in the language showing. JSX does this by itself; for the few texts that reach the screen another way. */
export const t = (text: string): string => (LANG === 'fr' ? french(text) : text);

/** How the person is named among recipients: one word, which `t` leaves alone. */
export const YOURSELF = LANG === 'fr' ? 'vous-même' : 'yourself';

/** A notice for the kit's own stack, which does not go through our JSX. */
export function said<N extends { title?: unknown; message?: unknown }>(notice: N): N {
  const word = (value: unknown) => (typeof value === 'string' ? t(value) : value);
  return { ...notice, ...('title' in notice ? { title: word(notice.title) } : {}), message: word(notice.message) };
}

// An element among an element's children stands in the sentence as one of
// these private characters, which no text holds, until the sentence is translated.
const FIRST = 0xe000;
const MARKS = /[\ue000-\uf8ff]/;

/** The children of an element, in the language showing. */
export function children(kids: unknown, say: (text: string) => string = t): unknown {
  if (typeof kids === 'string') return say(kids);
  // A text with one of those characters in it is somebody's trick: left as it is.
  if (!Array.isArray(kids) || kids.some((k) => typeof k === 'string' && MARKS.test(k)) || kids.length > 200 || !kids.some((k) => typeof k === 'string')) return kids;
  const text = kids.map((k, i) => (typeof k === 'string' ? k : typeof k === 'number' ? String(k) : String.fromCharCode(FIRST + i))).join('');
  const said = say(text);
  if (said === text) {
    // Not one sentence: each text on its own.
    const each = kids.map((k) => (typeof k === 'string' ? say(k) : k));
    return each.some((k, i) => k !== kids[i]) ? each : kids;
  }
  const out: unknown[] = [];
  let plain = '';
  for (const c of said) {
    if (!MARKS.test(c)) {
      plain += c;
      continue;
    }
    if (plain) out.push(plain);
    plain = '';
    out.push(kids[c.charCodeAt(0) - FIRST]);
  }
  if (plain) out.push(plain);
  return out;
}
