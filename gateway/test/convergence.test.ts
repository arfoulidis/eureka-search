import { describe, expect, it } from 'vitest';
import { fold } from '../src/text/fold.js';
import { greeklish } from '../src/text/greeklish.js';
import { stemGreek } from '../src/text/stemmer.js';

const stem = (w: string) => stemGreek(fold(w));
const gl = (w: string) => greeklish(fold(w));

// Greek inflection groups: every member must stem to the same value.
const INFLECTIONS: string[][] = [
  ['αντηλιακή', 'αντηλιακά', 'αντηλιακό', 'αντηλιακού'],
  ['κρέμα', 'κρέμες', 'κρέμας'],
  ['σαμπουάν', 'σαμπουάν'],
  ['παιδικό', 'παιδικά', 'παιδικού', 'παιδικών'],
  ['βιταμίνη', 'βιταμίνες', 'βιταμίνης'],
  ['οδοντόκρεμα', 'οδοντόκρεμες', 'οδοντόκρεμας'],
  ['μαύρο', 'μαύρα', 'μαύρου'],
  ['παπούτσι', 'παπούτσια', 'παπουτσιών'],
  ['κολάν', 'κολάν'],
  ['πρόσωπο', 'προσώπου'],
  ['μαλλιά', 'μαλλιών'],
  ['σκουφάκι', 'σκουφάκια'],
  ['ψαλίδι', 'ψαλίδια'],
];
describe('Greek inflection convergence', () => {
  for (const g of INFLECTIONS)
    it(g.join(' = '), () => {
      const s = new Set(g.map(stem));
      expect([...s]).toHaveLength(1);
    });
});

// Known Ntais/Lucene gaps (faithful port): -μα vs -ματα nouns and -ικη vs -ικα adjectives stem differently.
// Prefix + folded channel soften this at query time. `it.fails` flips red if the gap is ever fixed.
const KNOWN_GAPS: string[][] = [
  ['φόρεμα', 'φορέματα'],
  ['συμπλήρωμα', 'συμπληρώματα'],
  ['ενυδατική', 'ενυδατικά'],
];
describe('Known stemmer gaps', () => {
  for (const g of KNOWN_GAPS) it.fails(g.join(' = '), () => expect(new Set(g.map(stem)).size).toBe(1));
});

// Greeklish spellings per Greek word: all must canonicalize identically.
const GREEKLISH: Array<[string, string[]]> = [
  ['αντηλιακή', ['antiliaki', 'antiliakh', 'adiliaki']],
  ['κρέμα', ['krema', 'kremma', 'kr;ema']],
  ['μπλούζα', ['bluza', 'mpluza', 'blouza']],
  ['ψαλίδι', ['psalidi', 'psalidh']],
  ['γάλα', ['gala']],
  ['ουρανός', ['ouranos', 'uranos']],
  ['παιδικό', ['paidiko', 'pediko']],
  ['αυτοκίνητο', ['afto' + 'kinito', 'autokinito']],
  ['σαμπουάν', ['sampuan', 'sambuan']],
  ['φάρμακο', ['farmako', 'pharmako']],
  ['ξυλο', ['xilo', 'ksilo']],
  ['κολάν', ['kolan']],
  ['βιταμίνη', ['vitamini']],
];
describe('Greeklish convergence', () => {
  for (const [greek, variants] of GREEKLISH)
    for (const v of variants)
      it(`${greek} ~ ${v}`, () => {
        const clean = v.replace(';', '');
        expect(greeklish(clean)).toBe(gl(greek));
      });
});

import { greeklishKey } from '../src/text/greeklish.js';
describe('greeklishKey (recall channel)', () => {
  it('gender/case forms and Latin spellings share a key', () => {
    const k = greeklishKey(fold('αντηλιακή'));
    expect(k).toBe('adiliak');
    for (const v of ['antiliaki', 'antiliako', 'antiliaka', 'adiliaki']) expect(greeklishKey(v)).toBe(k);
    expect(greeklishKey(fold('αντηλιακό'))).toBe(k);
  });
  it('short tokens untouched', () => expect(greeklishKey('spf')).toBe('spf'));
});
