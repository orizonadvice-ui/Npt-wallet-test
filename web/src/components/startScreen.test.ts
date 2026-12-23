// The start screen is drawn in three places that nothing compiles together:
// by the app (Starting.tsx), by index.html until the app's code runs, and by
// Android as the launch screen of the Android app
// (shells/tauri/android-res). This holds them to one mark, one size and one
// pair of colours for each theme, and the start screen to what a launch
// screen can show: one plain colour, in the device's theme.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const res = '../../../shells/tauri/android-res/';
const logo = read('./Logo.tsx');
const starting = read('./Starting.tsx');
const page = read('../../index.html');
const css = read('../global.css');
const drawing = read(`${res}drawable/launch_mark.xml`);
const behind = read(`${res}drawable/launch_window.xml`);

function first(text: string, re: RegExp): string {
  const m = re.exec(text);
  if (!m) throw new Error(`not found: ${re}`);
  return m[1];
}

/** The declarations of the first rule with this selector that sets the page colour. */
function palette(selector: string): string {
  for (const m of css.matchAll(/^([^\n{}]+) \{\n([\s\S]*?)\n\}/gm)) {
    if (m[1] === selector && m[2].includes('--v-page:')) return m[2];
  }
  throw new Error(`no palette under ${selector}`);
}

const BOX = 100;
const SIZE = 64;
const CANVAS = 288;

describe('the start screen and the Android launch screen', () => {
  const mark = first(logo, /mark: \{\s*box: '0 0 100 100',\s*ratio: 1,\s*d: '([^']+)'/);

  it('draw the same mark', () => {
    expect(first(page, /<svg class="vault-logo"[^>]*viewBox="0 0 100 100"[^>]*><path fill="currentColor" d="([^"]+)"/)).toBe(mark);
    expect(first(drawing, /android:pathData="([^"]+)"/)).toBe(mark);
  });

  it('draw it at the same size, in the middle', () => {
    expect(starting).toContain(`<Logo kind="mark" size={${SIZE}} />`);
    expect(page).toContain(`<svg class="vault-logo" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${BOX} ${BOX}"`);
    // Android draws the drawing 288 dp across, one unit to the dp.
    for (const side of ['width', 'height']) {
      expect(first(drawing, new RegExp(`<vector[^>]*android:${side}="(\\d+)dp"`))).toBe(String(CANVAS));
      expect(first(drawing, new RegExp(`<vector[^>]*android:viewport${side[0].toUpperCase()}${side.slice(1)}="(\\d+)"`))).toBe(String(CANVAS));
      expect(first(behind, new RegExp(`android:${side}="(\\d+)dp"`))).toBe(String(CANVAS));
    }
    for (const axis of ['X', 'Y']) {
      expect(Number(first(drawing, new RegExp(`android:scale${axis}="([\\d.]+)"`)))).toBe(SIZE / BOX);
      expect(Number(first(drawing, new RegExp(`android:translate${axis}="([\\d.]+)"`)))).toBe((CANVAS - SIZE) / 2);
    }
    expect(behind).toContain('android:gravity="center"');
  });

  it('stands on the page colour alone', () => {
    expect(first(css, /^\.vault-starting \{\n([\s\S]*?)\n\}/m)).toContain('background: var(--v-page);');
  });

  it('is light on a light device before the app’s code has set the theme', () => {
    const early = first(css, /@media \(prefers-color-scheme: light\) \{\n  :root:not\(\[data-mantine-color-scheme\]\) \{\n([\s\S]*?)\n  \}/);
    const light = palette(":root[data-mantine-color-scheme='light']");
    const names = [...early.matchAll(/(--v-[a-z-]+): /g)].map((m) => m[1]);
    expect(names).toEqual(['--v-page', '--v-page-end', '--v-text', '--v-accent']);
    for (const name of names) {
      expect(first(early, new RegExp(`${name}: (#[0-9a-f]{6});`))).toBe(first(light, new RegExp(`${name}: (#[0-9a-f]{6});`)));
    }
  });

  it.each([
    ['dark', 'values-night', ':root'],
    ['light', 'values', ":root[data-mantine-color-scheme='light']"],
  ])('use the %s theme’s page and text colours', (_theme, folder, selector) => {
    const colours = read(`${res}${folder}/launch.xml`);
    const theme = palette(selector);
    const android = (name: string) => first(colours, new RegExp(`<color name="${name}">(#[0-9A-Fa-f]{6})</color>`)).toLowerCase();
    expect(android('launch_ground')).toBe(first(theme, /--v-page: (#[0-9a-f]{6});/));
    expect(android('launch_ink')).toBe(first(theme, /--v-text: (#[0-9a-f]{6});/));
  });

  // Nothing here builds the Android project, and its build stops at a comment
  // that holds two hyphens in a row, which XML does not allow.
  it('keep two hyphens in a row out of the comments of the Android resources', () => {
    const files = (readdirSync(new URL(res, import.meta.url), { recursive: true }) as string[]).filter((f) => f.endsWith('.xml'));
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      for (const comment of read(res + file.replace(/\\/g, '/')).matchAll(/<!--([\s\S]*?)-->/g)) {
        expect(comment[1].includes('--') || comment[1].endsWith('-'), file).toBe(false);
      }
    }
  });
});
