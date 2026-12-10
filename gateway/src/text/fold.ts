const GREEK_LETTER = /\p{Script=Greek}/u;
const GREEK_WORD = /^\p{Script=Greek}+$/u;

/** NFC, lowercase, strip tonos/dialytika (and other marks), ς -> σ. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').normalize('NFC');
}

export const hasGreek = (s: string): boolean => GREEK_LETTER.test(s);
export const isGreekWord = (s: string): boolean => GREEK_WORD.test(s);

/**
 * Split text into words. Keeps - / + . inside words (compound splitter and
 * Typesense token_separators handle them), trims them at the edges.
 * Input is folded first.
 */
export function words(text: string): string[] {
  return fold(text)
    .split(/[^\p{L}\p{N}\-/+.]+/u)
    .map((w) => w.replace(/^[-/+.]+|[-/+.]+$/g, ''))
    .filter(Boolean);
}

/** Split a word on - / + . separators. */
export const parts = (word: string): string[] => word.split(/[-/+.]+/).filter(Boolean);

/** Low-signal Greek connectors (already folded). NEVER add χωρις, units, sizes or numbers. */
export const STOPWORDS = new Set(
  ['για', 'με', 'σε', 'απο', 'του', 'της', 'των', 'και', 'το', 'τα', 'ο', 'η', 'οι', 'ειναι', 'στο', 'στη', 'στην'].map(fold),
);
