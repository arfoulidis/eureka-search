import { fold } from './text/fold.js';

export type SynonymRule =
  | { type: 'one_way'; from: string; to: string[] }
  | { type: 'two_way'; terms: string[] };

export interface RedirectRule {
  match: string[];
  url: string;
  label?: string;
}

export interface PinRule {
  query: string;
  productIds: string[];
}

export interface TenantRules {
  synonyms?: SynonymRule[];
  redirects?: RedirectRule[];
  pins?: PinRule[];
}

const norm = (s: string) => fold(s).trim().replace(/\s+/g, ' ');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace phrase on space-delimited token boundaries inside a folded query. */
function replacePhrase(haystack: string, needle: string, replacement: string): string | null {
  if (!needle || !replacement || needle === replacement) return null;
  const re = new RegExp(`(^|\\s)${esc(needle)}(?=\\s|$)`, 'g');
  if (!re.test(haystack)) return null;
  re.lastIndex = 0;
  return haystack.replace(re, `$1${replacement}`);
}

export function matchRedirect(q: string, rules?: RedirectRule[]): { url: string; label?: string } | undefined {
  if (!rules?.length) return undefined;
  const target = norm(q);
  if (!target) return undefined;
  for (const r of rules) {
    if (r.match.some((m) => norm(m) === target)) {
      return r.label ? { url: r.url, label: r.label } : { url: r.url };
    }
  }
  return undefined;
}

export function matchPin(q: string, rules?: PinRule[]): string[] {
  if (!rules?.length) return [];
  const target = norm(q);
  if (!target) return [];
  const out = new Set<string>();
  for (const r of rules) {
    if (norm(r.query) === target) {
      for (const id of r.productIds) {
        const s = String(id).trim();
        if (s) out.add(s);
      }
    }
  }
  return [...out];
}

export function mergeRules(base?: TenantRules, extra?: TenantRules): TenantRules {
  return {
    synonyms: [...(extra?.synonyms ?? []), ...(base?.synonyms ?? [])],
    redirects: [...(extra?.redirects ?? []), ...(base?.redirects ?? [])],
    pins: [...(extra?.pins ?? []), ...(base?.pins ?? [])],
  };
}

export function expandSynonyms(
  foldedQuery: string,
  rules?: SynonymRule[],
  maxExpansions = 3,
): { expansions: string[]; matched: string[] } {
  const q = norm(foldedQuery);
  if (!q || !rules?.length) return { expansions: [], matched: [] };

  const expansions = new Set<string>();
  const matched: string[] = [];

  const add = (src: string, dst: string) => {
    if (expansions.size >= maxExpansions) return;
    const expanded = replacePhrase(q, src, dst);
    if (!expanded || expanded === q || expansions.has(expanded)) return;
    expansions.add(expanded);
    matched.push(`${src} -> ${dst}`);
  };

  for (const r of rules) {
    if (expansions.size >= maxExpansions) break;
    if (r.type === 'one_way') {
      const from = norm(r.from);
      for (const t of r.to) add(from, norm(t));
    } else {
      const terms = r.terms.map(norm).filter(Boolean);
      for (const src of terms) {
        if (!replacePhrase(q, src, '_')) continue;
        for (const dst of terms) {
          if (dst !== src) add(src, dst);
        }
      }
    }
  }

  return { expansions: [...expansions], matched };
}
