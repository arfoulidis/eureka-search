import { adjacentJoins, compoundForms, normalizeIdentifier } from './compound.js';
import { STOPWORDS, fold, isGreekWord, parts, words } from './fold.js';
import { greeklish } from './greeklish.js';
import { stemGreek } from './stemmer.js';

export type Mode = 'index' | 'query';

export interface Analysis {
  original: string;
  /** folded tokens (separators split), stopwords removed for multi-word queries */
  tokens: string[];
  folded: string;
  stemmed: string;
  greeklish: string;
  compounds: string;
  /** `χωρισ_<token>` (folded + stemmed) and `choris_<canon>` forms, deduped */
  negationPhrases: string[];
  /** the negated tokens (stemmed) driving the negation boost */
  negatedTokens: string[];
  /** tokens left after removing `χωρίς <token>` pairs; equals `tokens` when no negation */
  coreTokens: string[];
}

const partsJoin = (w: string) => parts(w).join('');

const NEG_TRIGGER = new Set(['χωρισ', 'choris', 'xoris', 'horis']);

export const stemToken = (t: string): string => (isGreekWord(t) ? stemGreek(t) : t);

const GREEKLISH_SUFFIX = /(?:i[ao]n|i[aeo]s|[aeio]s|[ao]n|us)$/;

/**
 * Greeklish key for the recall channel: phonetic canon of the Greek stem, inflectional endings
 * and trailing vowel runs dropped (length >= 5, stem >= 3), so `πλάτης`/`platis`, `κρέμες`/`kremes`,
 * `εργαλεία`/`ergaleia`, and `αντηλιακή`/`antiliaki` all converge.
 */
export function greeklishKey(token: string): string {
  const g = greeklish(stemToken(token));
  if (g.length < 5) return g;
  if (!isGreekWord(token)) {
    const s = g.replace(GREEKLISH_SUFFIX, '').replace(/[aeiou]+$/, '');
    if (s.length >= 3) return s;
  }
  const stripped = g.replace(/[aeiou]+$/, '');
  return stripped.length >= 3 ? stripped : g;
}

function negations(tokens: string[]): { phrases: string[]; negated: string[]; consumed: Set<number> } {
  const phrases = new Set<string>();
  const negated: string[] = [];
  const consumed = new Set<number>(); // indices of trigger + negated token
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!;
    if (!NEG_TRIGGER.has(isGreekWord(t) ? t : greeklish(t)) && !NEG_TRIGGER.has(t)) continue;
    // next non-stopword token (`χωρίς το άρωμα` -> άρωμα)
    let j = i + 1;
    while (j < tokens.length && STOPWORDS.has(tokens[j]!)) j++;
    const n = tokens[j];
    if (!n) continue;
    const stem = stemToken(n);
    phrases.add(`χωρισ_${stem}`);
    phrases.add(`choris_${greeklish(stem)}`);
    negated.push(stem);
    consumed.add(i).add(j);
  }
  return { phrases: [...phrases], negated, consumed };
}

export function analyze(text: string, mode: Mode): Analysis {
  const ws = words(text);
  const all = ws.flatMap(parts);
  // multi-word queries only: drop stopwords. Never at index time, never χωρις.
  const tokens = mode === 'query' && all.length > 1 ? all.filter((t) => !STOPWORDS.has(t)) : all;
  const kept = tokens.length ? tokens : all;

  // Index: tokens + joined forms + letter/digit pieces (`spf50+` -> spf50 spf 50; `40 ml` -> 40ml).
  // Query: pieces only. Index always holds the pieces, so `spf50`, `spf 50` and `SPF50+` all match
  // each other without the query demanding a joined form the document may lack (`omega3` vs `Ω 3`).
  const compounds = new Set<string>(kept);
  for (const w of ws) for (const f of compoundForms(w)) if (mode === 'index' || f !== partsJoin(w)) compounds.add(f);
  if (mode === 'index') adjacentJoins(ws).forEach((f) => compounds.add(f));
  const pieces = kept.flatMap((t) => t.match(/\p{L}+|\p{N}+/gu) ?? [t]);

  const { phrases, negated, consumed } = negations(all);
  const core = all.filter((_, i) => !consumed.has(i)).filter((t) => all.length === 1 || !STOPWORDS.has(t));
  return {
    original: text,
    tokens: kept,
    folded: kept.join(' '),
    stemmed: kept.map(stemToken).join(' '),
    greeklish: pieces.map(greeklishKey).join(' '),
    compounds: [...compounds].join(' '),
    negationPhrases: phrases,
    negatedTokens: negated,
    coreTokens: consumed.size ? core : kept,
  };
}

/** Index-time identifier values: normalized SKU / EAN / GTIN / variation codes. */
export const identifiers = (...raw: Array<string | undefined | null>): string[] => [
  ...new Set(raw.filter((r): r is string => !!r && r.trim() !== '').map(normalizeIdentifier)),
];

export { fold };
