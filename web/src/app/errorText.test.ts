import { describe, expect, it } from 'vitest';

import { lastUnexpected, errorText, UNEXPECTED } from './errorText';

describe('errorText', () => {
  it('shows a sentence written for a person as it is', () => {
    expect(errorText(new Error('Wrong password. Try again.'))).toBe('Wrong password. Try again.');
    expect(errorText(new Error('Word 7, "abandom", is not in the word list.'))).toBe('Word 7, "abandom", is not in the word list.');
  });

  it("starts the core's small-letter sentences with a capital", () => {
    expect(errorText(new Error('the same address is paid twice in this send; pay it once, with the two amounts together'))).toBe(
      'The same address is paid twice in this send; pay it once, with the two amounts together',
    );
  });

  it('gives an internal text a person can act on its own sentence', () => {
    expect(errorText(new Error('wallet is locked'))).toBe('This wallet is locked. Unlock it and try again.');
    expect(errorText(new Error("This wallet's utxos cannot be read right now: wallet is locked"))).toBe('This wallet is locked. Unlock it and try again.');
    expect(errorText(new Error('account not found'))).toBe('This wallet is no longer on this device.');
    expect(errorText(new Error('a proof is already running'))).toMatch(/^Another send is still being prepared\./);
    expect(errorText(new Error('not a Neptune Onyx backup file'))).toBe('This is not a Neptune Onyx backup file.');
    expect(errorText(new Error('insufficient funds: 3 available, 5 needed'))).toMatch(/^There is not enough in this wallet/);
  });

  it('gives any other internal text the general line, and keeps the original for a report', () => {
    for (const text of ['store: entry 4 of a sealed log is not sealed', 'the app does not move blocks yet', 'unknown wallet operation frobnicate', 'transaction is not transferable: no proof', '']) {
      expect(errorText(new Error(text))).toBe(UNEXPECTED);
    }
    expect(errorText(new Error('ledger: cannot write the flags'))).toBe(UNEXPECTED);
    expect(lastUnexpected()?.text).toBe('ledger: cannot write the flags');
  });

  it('takes what is thrown when it is not an Error', () => {
    expect(errorText('The node is not answering.')).toBe('The node is not answering.');
    expect(errorText(undefined)).toBe(UNEXPECTED);
  });
});
