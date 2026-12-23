// Contacts as a spreadsheet (CSV): a name and an address in each row, to
// carry a wallet's contacts to another device or to keep them in a
// spreadsheet. Written as History's file is (historyCsv.ts). Read more
// freely, since a spreadsheet app may have saved the file in between:
// commas, semicolons or tabs between the cells, with or without the heading
// row, in UTF-8, UTF-16 or the Western European encoding older apps write.

import { csvCell } from './historyCsv';

export const CONTACTS_HEADER = ['Name', 'Address'];

/** A contacts file larger than this is not one: five thousand Standard addresses come to some 18 MB. */
export const MAX_CONTACTS_BYTES = 32 * 1024 * 1024;

export function contactsCsv(contacts: { name: string; address: string }[]): string {
  const lines = [CONTACTS_HEADER.map((h) => csvCell(h)).join(',')];
  for (const c of contacts) lines.push(`${csvCell(c.name)},${csvCell(c.address)}`);
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** A row of a contacts file as read, nothing about it checked. */
export interface FileContact {
  /** The row as a spreadsheet numbers it, the heading row counted. */
  row: number;
  name: string;
  address: string;
}

/** The file's bytes as text: by its byte order mark, else UTF-8, else Windows-1252. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const SEPARATORS = [',', ';', '\t'];

/** The separator the first line uses most, outside quotes; a comma when it uses none. */
function separatorOf(text: string): string {
  const counts = new Map(SEPARATORS.map((s) => [s, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '\r' || ch === '\n') break;
    else if (counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  return SEPARATORS.reduce((best, s) => (counts.get(s)! > counts.get(best)! ? s : best));
}

/** RFC 4180 records: a cell in quotes may hold the separator, line ends, and a quote written twice. */
function records(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let at = 0;
  while (at < text.length) {
    const ch = text[at];
    if (ch === '"' && cell === '') {
      at++;
      for (;;) {
        const close = text.indexOf('"', at);
        if (close < 0) {
          cell += text.slice(at);
          at = text.length;
          break;
        }
        cell += text.slice(at, close);
        at = close + 1;
        if (text[at] !== '"') break;
        cell += '"';
        at++;
      }
      // What follows the closing quote, up to the separator, belongs to the cell.
      let stop = at;
      while (stop < text.length && text[stop] !== sep && text[stop] !== '\r' && text[stop] !== '\n') stop++;
      cell += text.slice(at, stop);
      at = stop;
      if (at >= text.length) break;
    }
    const next = text[at];
    if (next === sep) {
      row.push(cell);
      cell = '';
      at++;
    } else if (next === '\r' || next === '\n') {
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
      at += next === '\r' && text[at + 1] === '\n' ? 2 : 1;
    } else {
      let stop = at + 1;
      while (stop < text.length && text[stop] !== sep && text[stop] !== '\r' && text[stop] !== '\n') stop++;
      cell += text.slice(at, stop);
      at = stop;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * The contacts in a file's text. With a heading row that has an "Address"
 * cell, the columns are found by their headings; without one, the name is
 * the first cell and the address the second. Empty rows are left out.
 */
export function parseContactsCsv(text: string): FileContact[] {
  let body = text.replace(/^﻿/, '');
  // A first line "sep=;" is how a spreadsheet app is told the separator; it is not a row.
  const told = /^sep=([^\r\n])\r?\n?/i.exec(body);
  if (told) body = body.slice(told[0].length);
  const rows = records(body, told ? told[1] : separatorOf(body));
  const first = rows.findIndex((cells) => cells.some((c) => c.trim() !== ''));
  if (first < 0) return [];
  const headings = rows[first].map((c) => c.trim().toLowerCase());
  const headed = headings.includes('address');
  const addressAt = headed ? headings.indexOf('address') : 1;
  const nameAt = headed ? (headings.includes('name') ? headings.indexOf('name') : addressAt === 0 ? 1 : 0) : 0;
  const out: FileContact[] = [];
  rows.forEach((cells, i) => {
    if ((headed && i === first) || cells.every((c) => c.trim() === '')) return;
    // The apostrophe the export puts before a name that starts like a formula.
    const name = (cells[nameAt] ?? '').trim().replace(/^'(?=[=+\-@])/, '');
    out.push({ row: i + 1, name, address: (cells[addressAt] ?? '').trim() });
  });
  return out;
}
