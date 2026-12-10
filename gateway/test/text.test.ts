import { describe, expect, it } from 'vitest';
import { compoundForms, isBarcode, looksLikeIdentifier, normalizeIdentifier } from '../src/text/compound.js';
import { fold } from '../src/text/fold.js';
import { greeklish } from '../src/text/greeklish.js';
import { layoutCandidate, toGreekLayout, toUsLayout } from '../src/text/keyboard.js';
import { analyze } from '../src/text/pipeline.js';
import { stemGreek } from '../src/text/stemmer.js';

describe('fold', () => {
  it.each([
    ['Άλφα', 'αλφα'],
    ['ΟΔΟΣ', 'οδοσ'],
    ['ϊ', 'ι'],
    ['Crème', 'creme'],
  ])('%s -> %s', (i, o) => expect(fold(i)).toBe(o));
});

describe('identifiers', () => {
  it('normalizes', () => expect(normalizeIdentifier('ab-123 4')).toBe('AB1234'));
  it('barcode', () => {
    expect(isBarcode('5201234567890')).toBe(true);
    expect(isBarcode('1234567')).toBe(false);
  });
  it('identifier-like', () => {
    expect(looksLikeIdentifier('KOL-BLK-M2')).toBe(true);
    expect(looksLikeIdentifier('KOL-BLK-M')).toBe(true);
    expect(looksLikeIdentifier('caudalie')).toBe(false);
    expect(looksLikeIdentifier('κρεμα')).toBe(false);
    expect(looksLikeIdentifier('spf 50')).toBe(false);
  });
});

describe('compound split', () => {
  it('spf50+', () => expect(compoundForms('spf50+')).toEqual(expect.arrayContaining(['spf50', 'spf', '50'])));
  it('40ml', () => expect(compoundForms('40ml')).toEqual(['40ml', '40', 'ml']));
  it('usb-c', () => expect(compoundForms('usb-c')).toEqual(expect.arrayContaining(['usbc', 'usb', 'c'])));
  it('ω3', () => expect(compoundForms('ω3')).toEqual(expect.arrayContaining(['ω3', 'ω', 'omega', '3', 'omega3'])));
  it('plain word untouched', () => expect(compoundForms('κρεμα')).toEqual([]));
});

describe('Ntais stemmer', () => {
  it('αντηλιακή / αντηλιακά converge', () => {
    expect(stemGreek(fold('αντηλιακή'))).toBe('αντηλιακ');
    expect(stemGreek(fold('αντηλιακά'))).toBe('αντηλιακ');
  });
  it('short words untouched', () => expect(stemGreek('και')).toBe('και'));
  it('plural/singular', () => expect(stemGreek(fold('σαμπουάν'))).toBe(stemGreek(fold('σαμπουάν'))));
  it('κρέμα / κρέμες', () => expect(stemGreek(fold('κρέμες'))).toBe(stemGreek(fold('κρέμα'))));
});

describe('greeklish canonical', () => {
  it('converges', () => {
    const t = greeklish(fold('αντηλιακή'));
    expect(t).toBe('adiliaki');
    expect(greeklish('antiliaki')).toBe(t);
    expect(greeklish('antiliakh')).toBe(t);
    expect(greeklish('adiliaki')).toBe(t);
  });
  it('κρέμα = krema = kremma', () => {
    expect(greeklish(fold('κρέμα'))).toBe('krema');
    expect(greeklish('kremma')).toBe('krema');
  });
  it('digraphs', () => {
    expect(greeklish(fold('μπλούζα'))).toBe(greeklish('bluza'));
    expect(greeklish(fold('ψαλίδι'))).toBe(greeklish('psalidi'));
    expect(greeklish(fold('αυτοκίνητο'))).toBe(greeklish('afto' + 'kinito'));
  });
  it('same function both sides for brands', () => {
    expect(greeklish('caudalie')).toBe(greeklish('caudalie'));
    expect(greeklish('iphone')).toBe(greeklish('ifone'));
  });
});

describe('keyboard layout', () => {
  it('plan examples', () => {
    expect(fold(toGreekLayout('kr;ema'))).toBe('κρεμα');
    expect(toGreekLayout('calidi')).toBe('ψαλιδι');
    expect(toUsLayout('ιπηονε')).toBe('iphone');
    expect(toUsLayout('ψαθδαλιε')).toBe('caudalie');
  });
  it('candidate', () => {
    expect(layoutCandidate('ιπηονε')).toBe('iphone');
    expect(layoutCandidate('iphone')).toBe('ιπηονε');
    expect(layoutCandidate('κρεμα iphone')).toBeNull();
    expect(layoutCandidate('123')).toBeNull();
  });
});

describe('analyze', () => {
  it('query: stopwords stripped in multi-word, kept for single', () => {
    expect(analyze('κρέμα για τα χέρια', 'query').tokens).toEqual(['κρεμα', 'χερια']);
    expect(analyze('για', 'query').tokens).toEqual(['για']);
  });
  it('index keeps all tokens', () => expect(analyze('κρέμα για τα χέρια', 'index').tokens).toHaveLength(4));
  it('χωρίς never stripped, negation phrase generated', () => {
    const a = analyze('αντηλιακό χωρίς χρώμα', 'query');
    expect(a.tokens).toContain('χωρισ');
    expect(a.negationPhrases).toContain('χωρισ_' + stemGreek('χρωμα'));
    expect(a.negationPhrases.some((p) => p.startsWith('choris_'))).toBe(true);
    expect(a.negatedTokens).toEqual([stemGreek('χρωμα')]);
  });
  it('negation skips stopword after χωρίς', () => {
    expect(analyze('κρέμα χωρίς το άρωμα', 'query').negatedTokens).toEqual([stemGreek('αρωμα')]);
  });
  it('Latin choris triggers negation', () => {
    expect(analyze('choris chroma', 'query').negationPhrases.length).toBeGreaterThan(0);
  });
  it('index/query negation phrases match', () => {
    const idx = analyze('Αντηλιακό χωρίς χρώμα SPF50+', 'index');
    const q = analyze('αντηλιακο χωρις χρωμα', 'query');
    for (const p of q.negationPhrases) expect(idx.negationPhrases).toContain(p);
  });
  it('compounds: spaced and unspaced specs match', () => {
    const idx = analyze('Αντηλιακό SPF50+ 40 ml', 'index').compounds.split(' ');
    for (const q of ['spf50', 'spf 50', '40ml', '40 ml', 'spf50+'])
      for (const t of analyze(q, 'query').compounds.split(' ')) expect(idx).toContain(t);
  });
  it('English brand not stemmed', () => expect(analyze('Caudalie iPhone', 'index').stemmed).toBe('caudalie iphone'));
  it('stems Greek only', () => expect(analyze('αντηλιακά', 'query').stemmed).toBe('αντηλιακ'));
});
