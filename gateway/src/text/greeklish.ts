import { isGreekWord } from './fold.js';
import { stemGreek } from './stemmer.js';

/**
 * Greeklish canonical form. Input: a folded token. Output: ASCII phonetic key.
 * Same function runs on Greek-script and Latin tokens, at index time and query
 * time, so both sides converge. Never used for identifiers.
 */

const DIGRAPHS: Array<[string, string]> = [
  ['ου', 'u'], ['αι', 'e'], ['ει', 'i'], ['οι', 'i'], ['υι', 'i'],
  ['μπ', 'b'], ['ντ', 'd'], ['γκ', 'g'], ['γγ', 'g'],
];
const LETTERS: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm',
  ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', τ: 't', υ: 'i', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};
const VOICELESS = 'κξπστφχψ';

function transliterate(w: string): string {
  let out = '';
  for (let i = 0; i < w.length; ) {
    const two = w.slice(i, i + 2);
    // αυ / ευ: f before voiceless consonant, v otherwise
    if (two === 'αυ' || two === 'ευ') {
      const v = VOICELESS.includes(w[i + 2] ?? '') ? 'f' : 'v';
      out += (two === 'αυ' ? 'a' : 'e') + v;
      i += 2;
      continue;
    }
    const dg = DIGRAPHS.find(([g]) => g === two);
    if (dg) {
      out += dg[1];
      i += 2;
      continue;
    }
    const ch = w[i]!;
    out += LETTERS[ch] ?? ch;
    i++;
  }
  return out;
}

const VL = '(?=[ptkxsfc]|ch|ps)'; // voiceless lookahead (Latin side)
const VD = '(?=[bdgzlmnrvaeiouyh])'; // voiced / vowel lookahead

function latinCanon(w: string): string {
  return w
    .replace(/([^aeiouytcps\d])h$/, '$1i') // antiliakh -> antiliaki (η), not th/ch/ph/sh
    .replace(new RegExp(`([ae])[uv]${VL}`, 'g'), '$1f') // auto, avto -> afto
    .replace(new RegExp(`([ae])u${VD}`, 'g'), '$1v') // avgo, augo -> avgo
    .replace(/ou/g, 'u')
    .replace(/ai/g, 'e')
    .replace(/[eou]i/g, 'i')
    .replace(/y/g, 'i')
    .replace(/ph/g, 'f')
    .replace(/ks/g, 'x')
    .replace(/m[pb]/g, 'b')
    .replace(/n[td]/g, 'd')
    .replace(/g[kg]/g, 'g')
    .replace(/([bcdfghjklmnpqrstvwxz])\1/g, '$1');
}

export function greeklish(token: string): string {
  const latin = isGreekWord(token) ? transliterate(token) : token;
  return latinCanon(latin);
}

/**
 * Greeklish key for the recall channel: phonetic canon of the Greek stem, one trailing vowel
 * dropped (length >= 5), so `αντηλιακή`, `antiliaki` and `antiliako` all land on `adiliak`.
 * Same function at index and query time. Queries run it with prefix search.
 */
export function greeklishKey(token: string): string {
  const g = greeklish(isGreekWord(token) ? stemGreek(token) : token);
  return g.length >= 5 ? g.replace(/[aeiou]$/, '') : g;
}
