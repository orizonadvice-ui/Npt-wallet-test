import { describe, expect, it } from 'vitest';

import { SEED_WORDS } from '../util/seedWords';
import fr from './fr.json';
import { children, translator } from './translate';

const say = translator({
  Send: 'Envoyer',
  'Sent to {0}': 'Envoyé à {0}',
  '{0} NPT to {1}, plus a {2} NPT fee. {3}': '{0} NPT à {1}, plus {2} NPT de frais. {3}',
  'Nothing was sent.': 'Rien n’a été envoyé.',
  'Word {0}: {1}. Remove': 'Mot {0} : {1}. Retirer',
  'You receive: {0}': 'Vous recevez : {0}',
});
const real = translator(fr);

describe('French', () => {
  it('translates whole texts and leaves the rest as it is', () => {
    expect(say(' Send ')).toBe(' Envoyer ');
    expect(say('Send it')).toBe('Send it');
    expect(say('0.5')).toBe('0.5');
  });
  it('puts back what filled a sentence, itself translated where it can be', () => {
    expect(say('1.5 NPT to Bob, plus a 0.3 NPT fee. Nothing was sent.')).toBe('1.5 NPT à Bob, plus 0.3 NPT de frais. Rien n’a été envoyé.');
    expect(say('Sent to $& \\ {0}')).toBe('Envoyé à $& \\ {0}');
  });
  it('keeps the elements inside a sentence', () => {
    const element = { type: 'b' };
    expect(children(['You receive: ', element, ' NPT'], say)).toEqual(['Vous recevez : ', element, ' NPT']);
    const trick = ['You receive: ', element, ' \ue000'];
    expect(children(trick, say)).toBe(trick);
    const kids = [element, false, 'Later'];
    expect(children(kids, say)).toBe(kids);
  });
  it('never touches a seed phrase', () => {
    for (const word of SEED_WORDS) expect(real(word)).toBe(word);
    const phrase = SEED_WORDS.slice(0, 18).join(' ');
    expect(real(phrase)).toBe(phrase);
    expect(real('Word 3: abandon. Remove')).toContain('abandon');
  });
  it('has the same gaps in both languages', () => {
    const gaps = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join();
    for (const [from, to] of Object.entries(fr)) expect(gaps(to), from).toBe(gaps(from));
  });
});
