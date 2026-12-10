import { parts } from './fold.js';

/** Identifier channel: uppercase, strip whitespace - / _ . (`AB-123 4` -> `AB1234`). */
export const normalizeIdentifier = (s: string): string => s.trim().toUpperCase().replace(/[\s\-/_.]+/g, '');

export const isBarcode = (q: string): boolean => /^\d{8,14}$/.test(q.replace(/[\s-]/g, ''));

/**
 * Compact single code worth an exact identifier lookup: no whitespace, Latin letters/digits,
 * and a digit or separator (`AB1234`, `KOL-BLK-M`). A miss falls through to normal search.
 */
export function looksLikeIdentifier(q: string): boolean {
  const t = q.trim();
  return normalizeIdentifier(t).length >= 3 && /^[A-Za-z0-9\-/_.]+$/.test(t) && /[\d\-/_.]/.test(t) && /[A-Za-z0-9]/.test(t);
}

const SPLIT = /\p{L}+|\p{N}+/gu;

/**
 * Compound forms of one folded word: joined form plus letter/digit pieces.
 * `spf50+` -> spf50, spf, 50 ; `usb-c` -> usbc, usb, c ; `ω3` -> ω3, ω, omega, omega3, 3.
 * Returns [] when the word has nothing to split.
 */
export function compoundForms(word: string): string[] {
  const ps = parts(word);
  const pieces = ps.flatMap((p) => p.match(SPLIT) ?? []);
  if (pieces.length < 2) return [];
  const forms = new Set<string>([ps.join(''), ...pieces]);
  if (pieces.includes('ω')) {
    forms.add('omega');
    forms.add(pieces.map((p) => (p === 'ω' ? 'omega' : p)).join(''));
  }
  return [...forms];
}

/** Adjacent number + unit words joined: `40 ml` -> `40ml`, `spf 50` -> `spf50`. */
export function adjacentJoins(wordList: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < wordList.length; i++) {
    const a = wordList[i]!;
    const b = wordList[i + 1]!;
    const num = (x: string) => /^\p{N}+$/u.test(x);
    const alpha = (x: string) => /^\p{L}+$/u.test(x);
    if ((num(a) && alpha(b)) || (alpha(a) && num(b))) out.push(a + b);
  }
  return out;
}
