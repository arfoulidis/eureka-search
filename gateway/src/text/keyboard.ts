import { hasGreek } from './fold.js';

// US QWERTY key -> Greek layout character. ';' on US keys is the tonos dead key.
const US_TO_GR: Record<string, string> = {
  w: 'ς', e: 'ε', r: 'ρ', t: 'τ', y: 'υ', u: 'θ', i: 'ι', o: 'ο', p: 'π',
  a: 'α', s: 'σ', d: 'δ', f: 'φ', g: 'γ', h: 'η', j: 'ξ', k: 'κ', l: 'λ',
  z: 'ζ', x: 'χ', c: 'ψ', v: 'ω', b: 'β', n: 'ν', m: 'μ',
};
const GR_TO_US: Record<string, string> = Object.fromEntries(Object.entries(US_TO_GR).map(([k, v]) => [v, k]));
GR_TO_US['σ'] = 's'; // fold() turns ς into σ; w is only recovered from a raw ς
GR_TO_US['ς'] = 'w';
GR_TO_US[';'] = 'q';
GR_TO_US['·'] = 'q';

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Latin-typed text -> what the same keys give on a Greek layout. `;` is the tonos dead key (dropped). */
export function toGreekLayout(s: string): string {
  let out = '';
  for (const ch of s.toLowerCase()) out += ch === ';' ? '' : (US_TO_GR[ch] ?? ch);
  return out;
}

/** Greek-typed text -> what the same keys give on a US layout. */
export function toUsLayout(s: string): string {
  let out = '';
  for (const ch of strip(s)) out += GR_TO_US[ch] ?? ch;
  return out;
}

/**
 * Wrong-layout recovery candidate, or null when input is mixed / has no letters
 * or conversion changes nothing.
 */
export function layoutCandidate(q: string): string | null {
  const greek = hasGreek(q);
  const latin = /[a-z]/i.test(q);
  if (greek === latin) return null;
  const c = greek ? toUsLayout(q) : toGreekLayout(q);
  return c === q.toLowerCase() ? null : c;
}
