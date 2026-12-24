// React's own, with the texts of an element put in the language showing
// (translate.ts). vite.config.ts names this as the source of JSX.

import * as react from 'react/jsx-runtime';

import { children, LANG, t } from './translate';

/** Attributes that hold words, of elements and of the components of the kit. */
const WORDS = ['label', 'title', 'description', 'placeholder', 'aria-label', 'alt', 'error', 'text', 'header'] as const;

type Props = Record<string, unknown>;

export function inLanguage(type: unknown, props: Props): Props {
  // A name a person gave: people's own words are set apart as <bdi> all over the app.
  if (type === 'bdi' || type === 'style' || type === 'script' || props.translate === 'no') return props;
  const out: Props = { ...props };
  for (const key of WORDS) if (typeof out[key] === 'string') out[key] = t(out[key]);
  if (Array.isArray(out.data)) out.data = out.data.map((d: unknown) => (d && typeof d === 'object' && typeof (d as { label?: unknown }).label === 'string' ? { ...d, label: t((d as { label: string }).label) } : d));
  if ('children' in out) out.children = children(out.children);
  return out;
}

type Make = (type: never, props: never, key?: never) => unknown;
const speaking =
  (make: Make): Make =>
  (type, props, key) =>
    make(type, inLanguage(type, props) as never, key);

export const Fragment = react.Fragment;
export const jsx = LANG === 'en' ? react.jsx : speaking(react.jsx as Make);
export const jsxs = LANG === 'en' ? react.jsxs : speaking(react.jsxs as Make);
