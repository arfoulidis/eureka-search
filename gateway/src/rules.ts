import { fold } from './text/fold.js';

export type MatchMode = 'exact' | 'contains';

export interface ScheduledRule {
  startsAt?: string | number;
  endsAt?: string | number;
}

export type SynonymRule =
  | ({ type: 'one_way'; from: string; to: string[] } & ScheduledRule)
  | ({ type: 'two_way'; terms: string[] } & ScheduledRule);

export interface RedirectRule extends ScheduledRule {
  match: string[];
  matchMode?: MatchMode;
  url: string;
  label?: string;
}

export interface PinRule extends ScheduledRule {
  query: string;
  matchMode?: MatchMode;
  productIds: string[];
}

export interface HideRule extends ScheduledRule {
  query?: string; // omitted or '*' = global hide across all queries
  matchMode?: MatchMode;
  productIds: string[];
}

export interface BoostRule extends ScheduledRule {
  query?: string; // omitted or '*' = global boost
  matchMode?: MatchMode;
  field: 'brand' | 'category';
  value: string;
  weight?: number; // default 1.5
}

export interface TenantRules {
  synonyms?: SynonymRule[];
  redirects?: RedirectRule[];
  pins?: PinRule[];
  hides?: HideRule[];
  boosts?: BoostRule[];
}

const norm = (s: string) => fold(s).trim().replace(/\s+/g, ' ');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseEpochMs(v: string | number | undefined): number | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v) : null;
  const parsed = Date.parse(v);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isRuleActive(rule: ScheduledRule, nowMs = Date.now()): boolean {
  const start = parseEpochMs(rule.startsAt);
  if (start !== null && nowMs < start) return false;
  const end = parseEpochMs(rule.endsAt);
  if (end !== null && nowMs > end) return false;
  return true;
}

function queryMatches(target: string, pattern: string, mode: MatchMode = 'exact'): boolean {
  const p = norm(pattern);
  if (!p) return false;
  if (mode === 'contains') {
    const re = new RegExp(`(^|\\s)${esc(p)}(?=\\s|$)`);
    return re.test(target);
  }
  return p === target;
}

/** Replace phrase on space-delimited token boundaries inside a folded query. */
function replacePhrase(haystack: string, needle: string, replacement: string): string | null {
  if (!needle || !replacement || needle === replacement) return null;
  const re = new RegExp(`(^|\\s)${esc(needle)}(?=\\s|$)`, 'g');
  if (!re.test(haystack)) return null;
  re.lastIndex = 0;
  return haystack.replace(re, `$1${replacement}`);
}

export function matchRedirect(q: string, rules?: RedirectRule[], nowMs = Date.now()): { url: string; label?: string } | undefined {
  if (!rules?.length) return undefined;
  const target = norm(q);
  if (!target) return undefined;
  for (const r of rules) {
    if (!isRuleActive(r, nowMs)) continue;
    if (r.match.some((m) => queryMatches(target, m, r.matchMode))) {
      return r.label ? { url: r.url, label: r.label } : { url: r.url };
    }
  }
  return undefined;
}

export function matchPin(q: string, rules?: PinRule[], nowMs = Date.now()): string[] {
  if (!rules?.length) return [];
  const target = norm(q);
  if (!target) return [];
  const out = new Set<string>();
  for (const r of rules) {
    if (!isRuleActive(r, nowMs)) continue;
    if (queryMatches(target, r.query, r.matchMode)) {
      for (const id of r.productIds) {
        const s = String(id).trim();
        if (s) out.add(s);
      }
    }
  }
  return [...out];
}

export function matchHide(q: string, rules?: HideRule[], nowMs = Date.now()): string[] {
  if (!rules?.length) return [];
  const target = norm(q);
  const out = new Set<string>();
  for (const r of rules) {
    if (!isRuleActive(r, nowMs)) continue;
    const isGlobal = !r.query || r.query.trim() === '' || r.query.trim() === '*';
    if (isGlobal || (target && queryMatches(target, r.query!, r.matchMode))) {
      for (const id of r.productIds) {
        const s = String(id).trim();
        if (s) out.add(s);
      }
    }
  }
  return [...out];
}

export function matchBoost(q: string, rules?: BoostRule[], nowMs = Date.now()): BoostRule[] {
  if (!rules?.length) return [];
  const target = norm(q);
  const out: BoostRule[] = [];
  for (const r of rules) {
    if (!isRuleActive(r, nowMs)) continue;
    const isGlobal = !r.query || r.query.trim() === '' || r.query.trim() === '*';
    if (isGlobal || (target && queryMatches(target, r.query!, r.matchMode))) {
      out.push(r);
    }
  }
  return out;
}

export function mergeRules(base?: TenantRules, extra?: TenantRules): TenantRules {
  return {
    synonyms: [...(extra?.synonyms ?? []), ...(base?.synonyms ?? [])],
    redirects: [...(extra?.redirects ?? []), ...(base?.redirects ?? [])],
    pins: [...(extra?.pins ?? []), ...(base?.pins ?? [])],
    hides: [...(extra?.hides ?? []), ...(base?.hides ?? [])],
    boosts: [...(extra?.boosts ?? []), ...(base?.boosts ?? [])],
  };
}

export function expandSynonyms(
  foldedQuery: string,
  rules?: SynonymRule[],
  maxExpansions = 3,
  nowMs = Date.now(),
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
    if (!isRuleActive(r, nowMs)) continue;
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
