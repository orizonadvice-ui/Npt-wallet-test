// The same as jsx-runtime.ts, for the development server.

import * as react from 'react/jsx-dev-runtime';

import { inLanguage } from './jsx-runtime';
import { LANG } from './translate';

export const Fragment = react.Fragment;
export const jsxDEV: typeof react.jsxDEV = LANG === 'en' ? react.jsxDEV : (type, props, ...rest) => react.jsxDEV(type, inLanguage(type, props as Record<string, unknown>), ...rest);
