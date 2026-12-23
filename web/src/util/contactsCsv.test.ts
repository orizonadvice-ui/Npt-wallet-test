import { describe, expect, it } from 'vitest';

import { contactsCsv, decodeCsv, parseContactsCsv } from './contactsCsv';

const BOM = '﻿';
const bytes = (...b: number[]) => new Uint8Array(b);
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('contacts as a spreadsheet', () => {
  it('has a heading row, one row per contact and CRLF line ends, after a byte order mark', () => {
    const csv = contactsCsv([
      { name: 'Alice', address: 'nolgar1alice' },
      { name: 'Bob', address: 'nolgar1bob' },
    ]);
    expect(csv).toBe(`${BOM}Name,Address\r\nAlice,nolgar1alice\r\nBob,nolgar1bob\r\n`);
  });

  it('comes back as it went out, whatever the names hold', () => {
    const contacts = [
      { name: 'Farid, hardware shop', address: 'nolgar1farid' },
      { name: 'Dana "the landlord"', address: 'nolgar1dana' },
      { name: '=SUM(A1)', address: 'nolgar1formula' },
      { name: '+358 40 123', address: 'nolgar1phone' },
      { name: '-dash', address: 'nolgar1dash' },
      { name: '@home', address: 'nolgar1home' },
      { name: 'Zoë Müller', address: 'nolgar1zoe' },
      { name: '山田', address: 'nolgar1yamada' },
    ];
    const csv = contactsCsv(contacts);
    // A name that starts like a formula is text to a spreadsheet, not something to run.
    expect(csv).toContain("\r\n'=SUM(A1),nolgar1formula\r\n");
    expect(parseContactsCsv(decodeCsv(utf8(csv))).map(({ name, address }) => ({ name, address }))).toEqual(contacts);
  });
});

describe('reading a contacts file', () => {
  it('numbers the rows as a spreadsheet does, the heading row counted', () => {
    expect(parseContactsCsv('Name,Address\r\nAlice,nolgar1alice\r\n\r\nBob,nolgar1bob\r\n')).toEqual([
      { row: 2, name: 'Alice', address: 'nolgar1alice' },
      { row: 4, name: 'Bob', address: 'nolgar1bob' },
    ]);
  });

  it('takes the name first and the address second where there is no heading row', () => {
    expect(parseContactsCsv('Alice,nolgar1alice\nBob,nolgar1bob')).toEqual([
      { row: 1, name: 'Alice', address: 'nolgar1alice' },
      { row: 2, name: 'Bob', address: 'nolgar1bob' },
    ]);
  });

  it('finds the columns by their headings, in any order and beside others', () => {
    expect(parseContactsCsv('Note,ADDRESS, name \nrent,nolgar1dana,Dana\n')).toEqual([{ row: 2, name: 'Dana', address: 'nolgar1dana' }]);
    // Only an address heading: the name is the other column.
    expect(parseContactsCsv('Address,Who\nnolgar1dana,Dana\n')).toEqual([{ row: 2, name: 'Dana', address: 'nolgar1dana' }]);
  });

  it('reads semicolons and tabs as a spreadsheet app saves them, and the line that names the separator', () => {
    const want = [{ row: 2, name: 'Farid, hardware shop', address: 'nolgar1farid' }];
    expect(parseContactsCsv('Name;Address\r\nFarid, hardware shop;nolgar1farid\r\n')).toEqual(want);
    expect(parseContactsCsv('Name\tAddress\nFarid, hardware shop\tnolgar1farid\n')).toEqual(want);
    expect(parseContactsCsv('sep=;\r\nName;Address\r\nFarid, hardware shop;nolgar1farid\r\n')).toEqual(want);
  });

  it('reads quoted cells: the separator, a line end and a doubled quote inside them', () => {
    expect(parseContactsCsv('Name,Address\n"Dana ""the landlord"", rent\nflat 2",nolgar1dana\n"",nolgar1noname\n')).toEqual([
      { row: 2, name: 'Dana "the landlord", rent\nflat 2', address: 'nolgar1dana' },
      { row: 3, name: '', address: 'nolgar1noname' },
    ]);
  });

  it('keeps a row that lacks a cell, for the import to refuse with its reason', () => {
    expect(parseContactsCsv('Name,Address\nAlice\n,nolgar1x\n')).toEqual([
      { row: 2, name: 'Alice', address: '' },
      { row: 3, name: '', address: 'nolgar1x' },
    ]);
  });

  it('finds nothing in an empty file', () => {
    expect(parseContactsCsv('')).toEqual([]);
    expect(parseContactsCsv(`${BOM}\r\n\r\n`)).toEqual([]);
    expect(parseContactsCsv('Name,Address\r\n')).toEqual([]);
  });

  it('trims the cells, and leaves an apostrophe that is part of a name', () => {
    expect(parseContactsCsv(" Alice , nolgar1alice \n'Tis Bob,nolgar1bob\n")).toEqual([
      { row: 1, name: 'Alice', address: 'nolgar1alice' },
      { row: 2, name: "'Tis Bob", address: 'nolgar1bob' },
    ]);
  });
});

describe('the text of a file', () => {
  it('is UTF-8, with or without a byte order mark', () => {
    expect(decodeCsv(utf8('Zoë,x'))).toBe('Zoë,x');
    expect(decodeCsv(bytes(0xef, 0xbb, 0xbf, ...utf8('Zoë,x')))).toBe('Zoë,x');
  });

  it('is Windows-1252 where it is not valid UTF-8, as older spreadsheet apps save', () => {
    // "Zoë" with ë as the single byte 0xEB.
    expect(decodeCsv(bytes(0x5a, 0x6f, 0xeb, 0x2c, 0x78))).toBe('Zoë,x');
  });

  it('is UTF-16 where it starts with that byte order mark', () => {
    expect(decodeCsv(bytes(0xff, 0xfe, 0x5a, 0x00, 0x6f, 0x00, 0xeb, 0x00))).toBe('Zoë');
    expect(decodeCsv(bytes(0xfe, 0xff, 0x00, 0x5a, 0x00, 0x6f, 0x00, 0xeb))).toBe('Zoë');
  });
});
