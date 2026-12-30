import { type BoostRule, type TenantRules, expandSynonyms, matchBoost, matchHide, matchPin, matchRedirect } from './rules.js';
import type { SearchHit, SearchResult, Typesense } from './typesense/client.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';
import { isBarcode, looksLikeIdentifier, normalizeIdentifier } from './text/compound.js';
import { fold } from './text/fold.js';
import { layoutCandidate } from './text/keyboard.js';
import { type Analysis, analyze } from './text/pipeline.js';

export const MAX_QUERY_CHARS = 120;
export const MAX_QUERY_TOKENS = 12;
const CHANNEL_DEPTH = 60; // hits fetched per channel before merge
const RRF_K = 10;
const MIN_HITS = 3;
const LANG_RE = /^[a-zA-Z0-9_-]{2,16}$/;

const SORTS: Record<string, string> = {
  relevance: '',
  price_asc: 'price:asc',
  price_desc: 'price:desc',
  newest: 'created_at:desc',
  rating_desc: 'rating:desc,review_count:desc',
  popular: 'popularity_score:desc',
};
export type SortKey = keyof typeof SORTS;

export interface SearchParams {
  q: string;
  page?: number;
  perPage?: number;
  filterBy?: string;
  sort?: SortKey;
  lang?: string;
  /** also return top categories + brands (instant overlay) */
  taxonomies?: boolean;
  /** also return facet counts + stats (faceted results view) */
  facets?: boolean;
  /** on zero results, return top in-stock popular products in `fallback_hits` */
  fallback?: boolean;
  popularQueries?: string[];
  rules?: TenantRules;
}

export interface FacetGroup {
  field: string;
  counts: Array<{ value: string; count: number }>;
  stats?: { min?: number; max?: number; total_values?: number };
}

export interface ChannelDef {
  name: string;
  weight: number; // RRF weight
  boostOnly?: boolean; // when positive channels have hits, only boost existing candidates
  search: Record<string, unknown>;
}

export interface SearchResponse {
  q: string;
  found: number;
  page: number;
  hits: Array<Record<string, unknown>>;
  categories?: Array<Record<string, unknown>>;
  brands?: Array<Record<string, unknown>>;
  facets?: FacetGroup[];
  popular_queries?: string[];
  suggestions?: string[];
  fallback_hits?: Array<Record<string, unknown>>;
  relaxed?: boolean;
  corrected_from?: string;
  redirect?: { url: string; label?: string };
  took_ms: number;
}

export interface Explain {
  analysis: Analysis;
  layout_candidate: string | null;
  matched_synonyms?: string[];
  matched_redirect?: { url: string; label?: string };
  matched_pins?: string[];
  matched_hides?: string[];
  matched_boosts?: BoostRule[];
  stages: Array<{ stage: string; ms: number; detail?: unknown }>;
  channels: Array<{ name: string; weight: number; request: unknown; found: number; hits: unknown[]; search_time_ms?: number }>;
}

const DISPLAY_FIELDS =
  'id,product_id,lang,display_title,display_brand,product_type,url,image_url,created_at,price,regular_price,on_sale,discount_percent,in_stock,stock_status,sku,rating,review_count,popularity_score';

export class SearchError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

// ---------- guardrails ----------

export function guardQuery(q: string): string {
  const t = q.trim();
  if (!t) return '';
  const cut = t.slice(0, MAX_QUERY_CHARS);
  return cut.split(/\s+/).slice(0, MAX_QUERY_TOKENS).join(' ');
}

export function validateLang(lang?: string): string | undefined {
  if (!lang) return undefined;
  const trimmed = lang.trim();
  if (!trimmed) return undefined;
  if (!LANG_RE.test(trimmed)) throw new SearchError(400, `invalid lang: ${trimmed}`);
  return trimmed;
}

/** Join adjacent pure-digit tokens (e.g. `katsavidi 884 11` -> `katsavidi 88411`) when combined length is 4..14. */
export function joinAdjacentDigits(tokens: string[]): string | null {
  const out: string[] = [];
  let changed = false;
  for (let i = 0; i < tokens.length; ) {
    if (/^\d+$/.test(tokens[i]!)) {
      let j = i + 1;
      while (j < tokens.length && /^\d+$/.test(tokens[j]!)) j++;
      const joined = tokens.slice(i, j).join('');
      if (j - i >= 2 && joined.length >= 4 && joined.length <= 14) {
        out.push(joined);
        changed = true;
        i = j;
        continue;
      }
    }
    out.push(tokens[i]!);
    i++;
  }
  return changed ? out.join(' ') : null;
}

/** Candidate queries joining one adjacent pair of same-script alpha tokens (e.g. `katsav idi` -> `katsavidi`). */
export function joinAdjacentWords(tokens: string[]): string[] {
  if (tokens.length < 2 || tokens.length > 5) return [];
  const script = (t: string): 'gr' | 'lat' | null =>
    /^\p{Script=Greek}+$/u.test(t) ? 'gr' : /^[a-z]+$/.test(t) ? 'lat' : null;
  const out: string[] = [];
  for (let i = 0; i < tokens.length - 1 && out.length < 2; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1]!;
    const sa = script(a);
    if (!sa || sa !== script(b) || a.length + b.length > 24) continue;
    const merged = [...tokens.slice(0, i), a + b, ...tokens.slice(i + 2)].join(' ');
    if (!out.includes(merged)) out.push(merged);
  }
  return out;
}

const FILTER_FIELDS = new Set([
  'facet_categories', 'facet_brand', 'brand_folded', 'categories_folded', 'price', 'on_sale', 'in_stock',
  'stock_status', 'regular_price', 'variants', 'facet_attributes', 'lang', 'rating',
]);

/** Allow only whitelisted fields in client-supplied filter_by. Throws SearchError(400). */
export function validateFilter(f: string): string {
  if (f.length > 500) throw new SearchError(400, 'filter_by too long');
  if ((f.match(/`/g)?.length ?? 0) % 2 !== 0) {
    throw new SearchError(400, 'unclosed backtick in filter_by');
  }
  const noQuotes = f.replace(/`[^`]*`/g, '``');
  // nested groups: variants.{color:=X && size:=M} / facet_attributes.{...} - inner names are free-form identifiers
  const outer = noQuotes.replace(/(variants|facet_attributes)\.\{[^{}]*\}/g, '$1');
  let depth = 0;
  for (const ch of outer) {
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) throw new SearchError(400, 'unbalanced parentheses in filter_by');
    }
  }
  if (depth !== 0) throw new SearchError(400, 'unbalanced parentheses in filter_by');
  for (const m of outer.matchAll(/([\p{L}_][\p{L}\p{N}_.-]*)\s*:/gu)) {
    const field = m[1]!;
    if (!FILTER_FIELDS.has(field) && !/^facet_attributes\.[\p{L}\p{N}_-]+$/u.test(field)) {
      throw new SearchError(400, `filter_by field not allowed: ${field}`);
    }
  }
  return f;
}

const quoteTs = (v: string) => '`' + v.replace(/`/g, '') + '`';

function combineFilters(...parts: Array<string | undefined>): string | undefined {
  const clean = parts.map((p) => p?.trim()).filter((p): p is string => Boolean(p));
  if (!clean.length) return undefined;
  return clean.length === 1 ? clean[0] : clean.map((p) => `(${p})`).join(' && ');
}

function querySuggestions(q: string, popularQueries?: string[], limit = 4): string[] | undefined {
  if (!q || !popularQueries?.length) return undefined;
  const qf = fold(q).trim();
  if (qf.length < 2) return undefined;
  const out: string[] = [];
  for (const pq of popularQueries) {
    const pf = fold(pq).trim();
    if (!pf || pf === qf) continue;
    if (pf.startsWith(qf) || pf.includes(` ${qf}`)) {
      out.push(pq);
      if (out.length >= limit) break;
    }
  }
  return out.length ? out : undefined;
}

// ---------- request building ----------

function product(tenant: string, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    collection: productsAlias(tenant),
    per_page: CHANNEL_DEPTH,
    include_fields: DISPLAY_FIELDS,
    highlight_fields: 'none',
    min_len_1typo: 4,
    min_len_2typo: 8,
    drop_tokens_threshold: 0,
    sort_by: '_text_match(buckets: 30):desc,in_stock:desc,popularity_score:desc',
    ...extra,
  };
}

const FACET_BY = 'facet_categories,facet_brand,in_stock,on_sale,price,facet_attributes.*';
const FACET_BY_BASE = 'facet_categories,facet_brand,in_stock,on_sale,price';
const EXACT_QUERY_BY = 'title_folded,brand_folded,attributes_folded,categories_folded,tags_folded,short_description_folded';
const EXACT_WEIGHTS = '100,70,40,15,15,6';
const EXACT_TYPOS = '2,2,1,1,1,0';
const GREEKLISH_QUERY_BY = 'title_greeklish,brand_greeklish,attributes_greeklish,categories_greeklish,tags_greeklish';
const GREEKLISH_WEIGHTS = '65,35,20,10,10';

/** True when a token looks like a >= 4-char numeric/alphanumeric code fragment (e.g. `430862`, `9h5200`). */
function isCodeFragment(token: string): boolean {
  return /\d/.test(token) && normalizeIdentifier(token).length >= 4;
}

/** True when a token is a >= 4-char alphabetic word eligible for compound-word infix matching (e.g. `μαστος` -> `σωληνομαστος`). */
function isCompoundWordToken(token: string): boolean {
  return /^\p{L}{4,}$/u.test(token);
}

function formatFacets(raw: SearchResult['facet_counts']): FacetGroup[] {
  if (!raw?.length) return [];
  const out: FacetGroup[] = [];
  for (const f of raw) {
    const counts = (f.counts ?? []).map((c) => ({ value: String(c.value), count: c.count }));
    const st = f.stats && (f.stats.min !== undefined || f.stats.max !== undefined)
      ? { min: f.stats.min, max: f.stats.max, total_values: f.stats.total_values }
      : undefined;
    if (counts.length > 0 || (f.field_name === 'price' && st)) {
      out.push({ field: f.field_name, counts, ...(st && { stats: st }) });
    }
  }
  return out;
}

/** Product channels for an analyzed query. Each channel has its own `q` (Typesense: one q per search). */
export function buildChannels(
  tenant: string,
  a: Analysis,
  opts: { filterBy?: string; relaxed?: boolean; expansions?: string[]; boosts?: BoostRule[]; facets?: boolean; depth?: number } = {},
): ChannelDef[] {
  const filter = opts.filterBy ? { filter_by: opts.filterBy } : {};
  const relaxed = opts.relaxed ? { drop_tokens_threshold: 1 } : {};
  const facet = opts.facets ? { facet_by: FACET_BY, max_facet_values: 50 } : {};
  const perPage = opts.depth ? { per_page: opts.depth } : {};
  const negating = a.negatedTokens.length > 0;
  // `χωρίς X`: do not search X positively; boost docs holding the negation phrase instead
  const core = negating ? analyze(a.coreTokens.join(' '), 'query') : a;
  const hasCore = core.tokens.length > 0;
  const src = core;
  const isCode = !negating && looksLikeIdentifier(src.original);
  const ch: ChannelDef[] = [];

  if (src.folded && hasCore) {
    if (isCode) {
      ch.push({
        name: 'identifier',
        weight: 2.5,
        search: {
          ...buildIdentifierSearch(tenant, src.original, { filterBy: opts.filterBy, facets: opts.facets }),
          ...perPage,
        },
      });
    }
    ch.push({
      name: 'exact',
      weight: 1,
      search: product(tenant, {
        q: src.folded,
        query_by: EXACT_QUERY_BY,
        query_by_weights: EXACT_WEIGHTS,
        num_typos: isCode ? 0 : EXACT_TYPOS,
        prefix: true,
        ...perPage,
        ...filter,
        ...facet,
        ...relaxed,
      }),
    });
    if (src.stemmed && src.stemmed !== src.folded)
      ch.push({
        name: 'stemmed',
        weight: 0.7,
        search: product(tenant, { q: src.stemmed, query_by: 'title_stemmed', num_typos: 1, prefix: false, ...perPage, ...filter, ...facet, ...relaxed }),
      });
    if (src.compounds !== src.folded)
      ch.push({
        name: 'compounds',
        weight: 0.8,
        search: product(tenant, { q: src.compounds, query_by: 'title_compounds', num_typos: isCode ? 0 : 1, prefix: false, ...perPage, ...filter }),
      });
    if (!isCode) {
      ch.push({
        name: 'greeklish',
        weight: 0.45,
        search: product(tenant, {
          q: src.greeklish,
          query_by: GREEKLISH_QUERY_BY,
          query_by_weights: GREEKLISH_WEIGHTS,
          min_len_1typo: 6,
          num_typos: 1,
          prefix: true,
          ...perPage,
          ...filter,
          ...facet,
          ...relaxed,
        }),
      });
    }
    if (src.tokens.length === 1 && isCodeFragment(src.tokens[0]!)) {
      ch.push({
        name: 'code_infix',
        weight: 0.55,
        search: product(tenant, {
          q: normalizeIdentifier(src.folded),
          query_by: 'sku,title_folded',
          query_by_weights: '110,100',
          infix: 'always,always',
          num_typos: 0,
          prefix: false,
          ...perPage,
          ...filter,
          ...facet,
          ...relaxed,
        }),
      });
    } else if (src.tokens.length === 1 && !isCode && isCompoundWordToken(src.tokens[0]!)) {
      ch.push({
        name: 'word_infix',
        weight: 0.6,
        search: product(tenant, {
          q: src.folded,
          query_by: 'title_folded',
          infix: 'always',
          num_typos: 0,
          prefix: false,
          ...perPage,
          ...filter,
          ...facet,
          ...relaxed,
        }),
      });
    }
  }
  if (negating)
    ch.push({
      name: 'negation',
      weight: 3.0,
      boostOnly: hasCore,
      search: product(tenant, {
        q: a.negationPhrases.join(' '),
        query_by: 'negation_phrases',
        num_typos: 0,
        prefix: false,
        drop_tokens_threshold: 10,
        ...perPage,
        ...filter,
      }),
    });
  for (const exp of opts.expansions ?? []) {
    const ea = analyze(exp, 'query');
    if (!ea.folded) continue;
    ch.push({
      name: 'synonym',
      weight: 0.65,
      search: product(tenant, {
        q: ea.folded,
        query_by: EXACT_QUERY_BY,
        query_by_weights: EXACT_WEIGHTS,
        num_typos: EXACT_TYPOS,
        prefix: true,
        ...perPage,
        ...filter,
        ...relaxed,
      }),
    });
    if (ea.stemmed && ea.stemmed !== ea.folded)
      ch.push({
        name: 'synonym_stemmed',
        weight: 0.5,
        search: product(tenant, { q: ea.stemmed, query_by: 'title_stemmed', num_typos: 1, prefix: false, ...perPage, ...filter, ...relaxed }),
      });
  }
  for (const b of (opts.boosts ?? []).slice(0, 3)) {
    const fieldName = b.field === 'brand' ? 'facet_brand' : 'facet_categories';
    const boostFilter = combineFilters(opts.filterBy, `${fieldName}:=${quoteTs(b.value)}`);
    ch.push({
      name: `boost:${b.field}`,
      weight: Math.max(0.1, Math.min(10, b.weight ?? 1.5)),
      boostOnly: true,
      search: product(tenant, {
        q: '*',
        ...(boostFilter && { filter_by: boostFilter }),
        ...perPage,
      }),
    });
  }
  return ch;
}

export function buildIdentifierSearch(
  tenant: string,
  q: string,
  opts: { filterBy?: string; facets?: boolean } = {},
): Record<string, unknown> {
  return product(tenant, {
    q: normalizeIdentifier(q),
    query_by: 'identifiers,sku',
    query_by_weights: '120,110',
    num_typos: 0,
    prefix: false,
    per_page: 10,
    ...(opts.filterBy && { filter_by: opts.filterBy }),
    ...(opts.facets && { facet_by: FACET_BY, max_facet_values: 50 }),
  });
}

function taxonomySearches(tenant: string, a: Analysis, lang?: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const type of ['category', 'brand']) {
    const filterBy = combineFilters(`type:=${type}`, lang ? `lang:=${quoteTs(lang)}` : undefined);
    for (const [field, q] of [['name_folded', a.folded], ['name_greeklish', a.greeklish]] as const)
      out.push({
        collection: taxonomiesAlias(tenant),
        q,
        query_by: field,
        filter_by: filterBy,
        per_page: 4,
        num_typos: 1,
        prefix: true,
        highlight_fields: 'none',
        include_fields: 'type,display_name,url,image_url,product_count',
        _type: type, // stripped before send
      });
  }
  return out;
}

function taxonomyBrowseSearches(tenant: string, lang?: string): Record<string, unknown>[] {
  return ['category', 'brand'].map((type) => ({
    collection: taxonomiesAlias(tenant),
    q: '*',
    filter_by: combineFilters(`type:=${type}`, lang ? `lang:=${quoteTs(lang)}` : undefined),
    sort_by: 'product_count:desc',
    per_page: 6,
    highlight_fields: 'none',
    include_fields: 'type,display_name,url,image_url,product_count',
    _type: type,
  }));
}

// ---------- merge ----------

export interface Ranked {
  id: string;
  doc: Record<string, unknown>;
  score: number;
}

/** Reciprocal-rank fusion across channels; ties: in_stock, then popularity (already in channel order), then id. */
export function mergeChannels(
  channels: Array<{ weight: number; hits: SearchHit[]; boostOnly?: boolean }>,
  sort?: (a: Ranked, b: Ranked) => number,
): Ranked[] {
  const by = new Map<string, Ranked>();
  const add = (c: { weight: number; hits: SearchHit[] }, existingOnly: boolean) => {
    c.hits.forEach((h, rank) => {
      const id = String(h.document.id);
      if (existingOnly && !by.has(id)) return;
      const r = by.get(id) ?? { id, doc: h.document, score: 0 };
      r.score += c.weight / (RRF_K + rank);
      by.set(id, r);
    });
  };
  for (const c of channels) if (!c.boostOnly) add(c, false);
  const hasPositive = by.size > 0;
  for (const c of channels) if (c.boostOnly) add(c, hasPositive);
  const all = [...by.values()];
  // explicit sort: union of per-channel top-N by that field, re-sorted (global top-N is inside the union)
  if (sort) return all.sort((x, y) => sort(x, y) || y.score - x.score);
  return all.sort(
    (x, y) =>
      y.score - x.score ||
      Number(Boolean(y.doc.in_stock)) - Number(Boolean(x.doc.in_stock)) ||
      x.id.localeCompare(y.id),
  );
}

// ---------- orchestration ----------

const num = (r: Ranked, k: string) => Number(r.doc[k] ?? 0);
const SORT_CMP: Record<string, (a: Ranked, b: Ranked) => number> = {
  price_asc: (a, b) => num(a, 'price') - num(b, 'price'),
  price_desc: (a, b) => num(b, 'price') - num(a, 'price'),
  newest: (a, b) => num(b, 'created_at') - num(a, 'created_at'),
  rating_desc: (a, b) => num(b, 'rating') - num(a, 'rating') || num(b, 'review_count') - num(a, 'review_count'),
  popular: (a, b) => num(b, 'popularity_score') - num(a, 'popularity_score'),
};

const strip = ({ _type, ...rest }: Record<string, unknown>) => rest;

export class Searcher {
  constructor(private ts: Pick<Typesense, 'multiSearch'>) {}

  async search(tenant: string, p: SearchParams, explain = false): Promise<{ response: SearchResponse; explain?: Explain }> {
    const t0 = performance.now();
    const stages: Explain['stages'] = [];
    const stage = (name: string, t: number, detail?: unknown): void => {
      stages.push({ stage: name, ms: Math.round((performance.now() - t) * 100) / 100, detail });
    };

    const q = guardQuery(p.q);
    const page = Math.max(1, Math.floor(p.page ?? 1));
    const perPage = Math.min(40, Math.max(0, Math.floor(p.perPage ?? 20)));
    const depth = Math.max(CHANNEL_DEPTH, Math.min(250, page * Math.max(1, perPage)));
    const lang = validateLang(p.lang);
    const userFilter = p.filterBy ? validateFilter(p.filterBy) : undefined;
    const sortBy = SORTS[p.sort ?? 'relevance'];
    if (sortBy === undefined) throw new SearchError(400, `unknown sort: ${p.sort}`);

    const hiddenIds = matchHide(q, p.rules?.hides);
    const hiddenSet = new Set(hiddenIds);
    const hideFilter = hiddenIds.length ? `id:!=[${hiddenIds.map(quoteTs).join(',')}]` : undefined;
    const filterBy = combineFilters(userFilter, lang ? `lang:=${quoteTs(lang)}` : undefined, hideFilter);

    const ex: Explain = { analysis: analyze(q, 'query'), layout_candidate: layoutCandidate(q), stages, channels: [] };
    if (hiddenIds.length) ex.matched_hides = hiddenIds;

    const finish = (
      r: Omit<SearchResponse, 'took_ms' | 'page' | 'q'> & { q?: string },
    ): { response: SearchResponse; explain?: Explain } => ({
      response: { q: r.q ?? q, page, took_ms: Math.round(performance.now() - t0), ...r },
      explain: explain ? ex : undefined,
    });
    const slice = (ranked: Ranked[]) => (perPage === 0 ? [] : ranked.slice((page - 1) * perPage, page * perPage).map((r) => r.doc));
    if (!q) {
      return this.browse(tenant, {
        page, perPage, filterBy, lang, sortBy, taxonomies: p.taxonomies, facets: p.facets,
        popularQueries: p.popularQueries, hiddenSet, finish, ex, stage,
      });
    }
    if (!ex.analysis.tokens.length) return finish({ found: 0, hits: [] }); // punctuation only

    const tRedir = performance.now();
    const redirect = matchRedirect(q, p.rules?.redirects);
    if (redirect) {
      ex.matched_redirect = redirect;
      stage('redirect', tRedir, redirect);
      return finish({ found: 0, hits: [], redirect });
    }

    // 2. barcode fast path (8-14 digit EAN/GTIN is globally unique; shorter SKUs merge with title/model matches)
    if (isBarcode(q)) {
      const t = performance.now();
      const req = buildIdentifierSearch(tenant, q, { filterBy, facets: p.facets });
      const { results } = await this.execMultiSearch([req]);
      const r = results[0]!;
      this.record(ex, 'identifier', 1, req, r);
      stage('identifier', t, { found: r.found });
      const visible = (r.hits ?? []).map((h) => h.document).filter((d) => !this.isHidden(d, hiddenSet));
      if (visible.length > 0) {
        const facets = p.facets ? formatFacets(r.facet_counts) : undefined;
        return finish({ found: r.found, hits: visible, ...(facets && { facets }) });
      }
    }

    // 3-4. main pass
    let used = ex.analysis;
    const syn = expandSynonyms(used.folded, p.rules?.synonyms);
    if (syn.matched.length) ex.matched_synonyms = syn.matched;
    const pinnedIds = (!p.sort || p.sort === 'relevance' ? matchPin(q, p.rules?.pins) : []).filter((id) => !hiddenSet.has(id));
    if (pinnedIds.length) ex.matched_pins = pinnedIds;
    const boosts = !p.sort || p.sort === 'relevance' ? matchBoost(q, p.rules?.boosts) : [];
    if (boosts.length) ex.matched_boosts = boosts;

    let ranked = await this.run(tenant, used, { filterBy, lang, sortBy, sortKey: p.sort, taxonomies: p.taxonomies, facets: p.facets, depth, expansions: syn.expansions, pinnedIds, boosts, hiddenSet }, ex, stage);
    let taxo = ranked.taxo;
    let facets = ranked.facets;
    let corrected_from: string | undefined;
    let effectiveQ = q;

    // 5. conditional fallback
    // wrong-layout input rarely matches anything; only correct a zero-result query (avoids bogus corrections)
    if (ranked.merged.length === 0 && ex.layout_candidate) {
      const alt = analyze(ex.layout_candidate, 'query');
      const r2 = await this.run(tenant, alt, { filterBy, lang, sortBy, sortKey: p.sort, taxonomies: p.taxonomies, facets: p.facets, depth, boosts, hiddenSet }, ex, stage, 'layout');
      if (r2.merged.length > ranked.merged.length) {
        ranked = r2;
        taxo = r2.taxo;
        facets = r2.facets;
        used = alt;
        effectiveQ = ex.layout_candidate;
        corrected_from = q;
      }
    }
    if (ranked.merged.length < MIN_HITS && used.tokens.length > 1) {
      const joined = joinAdjacentDigits(used.tokens);
      if (joined) {
        const alt = analyze(joined, 'query');
        const rJoin = await this.run(tenant, alt, { filterBy, lang, sortBy, sortKey: p.sort, taxonomies: p.taxonomies, facets: p.facets, depth, expansions: syn.expansions, pinnedIds, boosts, hiddenSet }, ex, stage, 'digit_join');
        if (rJoin.merged.length > ranked.merged.length) {
          ranked = rJoin;
          taxo = rJoin.taxo ?? taxo;
          facets = rJoin.facets;
          used = alt;
        }
      }
    }
    if (ranked.merged.length === 0 && used.tokens.length > 1) {
      for (const joined of joinAdjacentWords(used.tokens)) {
        const alt = analyze(joined, 'query');
        const rWord = await this.run(tenant, alt, { filterBy, lang, sortBy, sortKey: p.sort, taxonomies: p.taxonomies, facets: p.facets, depth, expansions: syn.expansions, pinnedIds, boosts, hiddenSet }, ex, stage, 'word_join');
        if (rWord.merged.length > ranked.merged.length) {
          ranked = rWord;
          taxo = rWord.taxo ?? taxo;
          facets = rWord.facets;
          used = alt;
          effectiveQ = joined;
          corrected_from = corrected_from ?? q;
          break;
        }
      }
    }
    if (ranked.merged.length === 0 && used.tokens.length > 1) {
      const codeTokens = used.tokens.filter(isCodeFragment);
      if (codeTokens.length === 1) {
        const otherTokens = used.tokens.filter((t) => t !== codeTokens[0]);
        const t = performance.now();
        const req = product(tenant, {
          q: normalizeIdentifier(codeTokens[0]!),
          query_by: 'sku,title_folded',
          query_by_weights: '110,100',
          infix: 'always,always',
          num_typos: 0,
          prefix: false,
          per_page: depth,
          ...(filterBy && { filter_by: filterBy }),
          ...(p.facets && { facet_by: FACET_BY, max_facet_values: 50 }),
        });
        const { results } = await this.execMultiSearch([req]);
        const r = results[0];
        if (r && !r.error) {
          this.record(ex, 'code_infix:multi', 0.55, req, r);
          const matchedHits = (r.hits ?? []).filter((h) => {
            if (this.isHidden(h.document, hiddenSet)) return false;
            const hay = fold(`${h.document.display_title ?? ''} ${h.document.display_brand ?? ''}`);
            return otherTokens.every((tok) => hay.includes(tok));
          });
          stage('code_infix', t, { found: matchedHits.length });
          if (matchedHits.length > 0) {
            const merged = mergeChannels(
              [{ weight: 0.55, hits: matchedHits }],
              p.sort ? SORT_CMP[p.sort] : undefined,
            );
            ranked = { merged, maxFound: merged.length, taxo, facets: p.facets ? formatFacets(r.facet_counts) : facets };
            facets = ranked.facets;
          }
        }
      }
    }
    if (ranked.merged.length < MIN_HITS && used.tokens.length > 1 && used.negatedTokens.length === 0) {
      const wordTokens = used.tokens.filter(isCompoundWordToken);
      if (wordTokens.length > 0 && wordTokens.length <= 3) {
        const t = performance.now();
        const reqs = wordTokens.map((tok) =>
          product(tenant, {
            q: tok,
            query_by: 'title_folded',
            infix: 'always',
            num_typos: 0,
            prefix: false,
            per_page: depth,
            ...(filterBy && { filter_by: filterBy }),
            ...(p.facets && { facet_by: FACET_BY, max_facet_values: 50 }),
          }),
        );
        const { results } = await this.execMultiSearch(reqs);
        const matchedChannels: Array<{ weight: number; hits: SearchHit[] }> = [];
        let bestFacets: FacetGroup[] | undefined;
        let bestCount = 0;
        results.forEach((r, idx) => {
          if (!r || r.error) return;
          this.record(ex, `word_infix:multi:${wordTokens[idx]}`, 0.6, reqs[idx], r);
          const matchedHits = (r.hits ?? []).filter((h) => {
            if (this.isHidden(h.document, hiddenSet)) return false;
            const hay = fold(`${h.document.display_title ?? ''} ${h.document.display_brand ?? ''}`);
            const hayTokens: string[] = hay.match(/\p{L}+|\p{N}+/gu) ?? [];
            return used.tokens.every((tok) => (tok.length >= 4 ? hay.includes(tok) : hayTokens.includes(tok)));
          });
          if (matchedHits.length > 0) {
            matchedChannels.push({ weight: 0.6, hits: matchedHits });
            if (p.facets && matchedHits.length > bestCount) {
              bestCount = matchedHits.length;
              bestFacets = formatFacets(r.facet_counts);
            }
          }
        });
        stage('word_infix', t, { tokens: wordTokens, matched: matchedChannels.reduce((n, c) => n + c.hits.length, 0) });
        if (matchedChannels.length > 0) {
          const infixMerged = mergeChannels(matchedChannels, p.sort ? SORT_CMP[p.sort] : undefined);
          if (ranked.merged.length === 0) {
            ranked = { merged: infixMerged, maxFound: infixMerged.length, taxo, facets: bestFacets ?? facets };
          } else {
            const seen = new Set(ranked.merged.map((r) => r.id));
            const extra = infixMerged.filter((r) => !seen.has(r.id));
            if (extra.length > 0) {
              const combined = [...ranked.merged, ...extra];
              if (p.sort && SORT_CMP[p.sort]) combined.sort(SORT_CMP[p.sort]);
              ranked = { merged: combined, maxFound: Math.max(ranked.maxFound, combined.length), taxo, facets: facets ?? bestFacets };
            }
          }
          facets = ranked.facets;
        }
      }
    }
    let relaxed = false;
    if (used.tokens.length > 1 && ranked.merged.length === 0) {
      // dropping tokens must never leave 1-2 letter fragments (`usb-c` -> `c`) or let bare numbers hijack word queries (`katsavidi 999 11` -> `11-...`)
      const alphaWords = used.tokens.filter((t) => /\p{L}/u.test(t) && t.length >= 3);
      const strong = alphaWords.length > 0 ? alphaWords : used.tokens.filter((t) => t.length >= 3 || /\d/.test(t));
      if (strong.length > 0) {
        const r3 = await this.run(tenant, analyze(strong.join(' '), 'query'), { filterBy, lang, sortBy, sortKey: p.sort, taxonomies: false, facets: p.facets, depth, relaxed: true, boosts, hiddenSet }, ex, stage, 'relaxed');
        if (r3.merged.length > ranked.merged.length) {
          ranked = r3;
          facets = r3.facets;
          relaxed = true;
        }
      }
    }

    const found = Math.max(ranked.merged.length, ranked.maxFound);
    const suggestions = querySuggestions(effectiveQ, p.popularQueries);
    let fallback_hits: Array<Record<string, unknown>> | undefined;
    if (found === 0 && p.fallback) {
      const fbFilter = combineFilters('in_stock:=true', lang ? `lang:=${quoteTs(lang)}` : undefined, hideFilter);
      const fbReq = product(tenant, {
        q: '*',
        per_page: 4,
        sort_by: 'popularity_score:desc',
        ...(fbFilter && { filter_by: fbFilter }),
      });
      try {
        const fbRes = await this.execMultiSearch([fbReq]);
        const hits = (fbRes.results[0]?.hits ?? []).map((h) => h.document).filter((d) => !this.isHidden(d, hiddenSet));
        if (hits.length) fallback_hits = hits;
      } catch {
        // optional recovery never fails the search response
      }
    }

    return finish({
      q: effectiveQ,
      found,
      hits: slice(ranked.merged),
      ...(taxo && { categories: taxo.categories, brands: taxo.brands }),
      ...(facets && { facets }),
      ...(suggestions && { suggestions }),
      ...(fallback_hits && { fallback_hits }),
      ...(relaxed && { relaxed }),
      ...(corrected_from && { corrected_from }),
    });
  }

  private isHidden(doc: Record<string, unknown>, hiddenSet: Set<string>): boolean {
    if (!hiddenSet.size) return false;
    return hiddenSet.has(String(doc.id ?? '')) || hiddenSet.has(String(doc.product_id ?? ''));
  }

  /** Empty query: match-all (facet/category pages & overlay empty-focus). Popularity order unless an explicit sort is set. */
  private async browse(
    tenant: string,
    o: {
      page: number; perPage: number; filterBy?: string; lang?: string; sortBy?: string; taxonomies?: boolean; facets?: boolean; popularQueries?: string[];
      hiddenSet: Set<string>;
      finish: (r: Omit<SearchResponse, 'took_ms' | 'page' | 'q'>) => { response: SearchResponse; explain?: Explain };
      ex: Explain; stage: (name: string, t: number, detail?: unknown) => void;
    },
  ) {
    const req = product(tenant, {
      q: '*',
      per_page: o.perPage,
      page: o.page,
      sort_by: o.sortBy || 'in_stock:desc,popularity_score:desc',
      ...(o.filterBy && { filter_by: o.filterBy }),
      ...(o.facets && { facet_by: FACET_BY, max_facet_values: 50 }),
    });
    const taxo = o.taxonomies ? taxonomyBrowseSearches(tenant, o.lang) : [];
    const t = performance.now();
    const { results } = await this.execMultiSearch([req, ...taxo.map(strip)]);
    const r = results[0]!;
    if (r?.error) throw new SearchError(502, `Typesense browse: ${r.error}`);
    o.stage('browse', t, { found: r.found });
    this.record(o.ex, 'browse', 1, req, r);
    const categories = taxo.length ? (results[1]?.hits ?? []).map((h) => h.document) : undefined;
    const brands = taxo.length ? (results[2]?.hits ?? []).map((h) => h.document) : undefined;
    const facets = o.facets ? formatFacets(r.facet_counts) : undefined;
    const visibleHits = o.perPage === 0 ? [] : (r.hits ?? []).map((h) => h.document).filter((d) => !this.isHidden(d, o.hiddenSet));
    return o.finish({
      found: r.found,
      hits: visibleHits,
      ...(taxo.length && { categories, brands }),
      ...(facets && { facets }),
      ...(o.popularQueries?.length && { popular_queries: o.popularQueries }),
    });
  }

  private async execMultiSearch(searches: Array<Record<string, unknown>>): Promise<{ results: SearchResult[] }> {
    let cur = searches;
    let out = await this.ts.multiSearch(cur);
    for (let pass = 0; pass < 3; pass++) {
      const missingAttrFacet = out.results.some((r) => typeof r?.error === 'string' && r.error.includes('facet_attributes.*'));
      const missingTagsField = out.results.some((r) => typeof r?.error === 'string' && (r.error.includes('tags_folded') || r.error.includes('tags_greeklish')));
      const missingLangField = out.results.some((r) => typeof r?.error === 'string' && r.error.includes('lang'));
      const missingRatingField = out.results.some((r) => typeof r?.error === 'string' && (r.error.includes('rating') || r.error.includes('review_count')));
      const missingInfix = out.results.some((r) => typeof r?.error === 'string' && r.error.toLowerCase().includes('infix'));
      if (!missingAttrFacet && !missingTagsField && !missingLangField && !missingRatingField && !missingInfix) return out;

      let changed = false;
      cur = cur.map((s) => {
        const next = { ...s };
        if (missingInfix && next.infix) {
          delete next.infix;
          changed = true;
        }
        if (missingAttrFacet && next.facet_by === FACET_BY) {
          next.facet_by = FACET_BY_BASE;
          changed = true;
        }
        if (missingTagsField && next.query_by === EXACT_QUERY_BY) {
          next.query_by = 'title_folded,brand_folded,attributes_folded,categories_folded,short_description_folded';
          next.query_by_weights = '100,70,40,15,6';
          next.num_typos = '2,2,1,1,0';
          changed = true;
        }
        if (missingTagsField && next.query_by === GREEKLISH_QUERY_BY) {
          next.query_by = 'title_greeklish,brand_greeklish,attributes_greeklish,categories_greeklish';
          next.query_by_weights = '65,35,20,10';
          changed = true;
        }
        if (missingLangField && typeof next.filter_by === 'string' && /\blang:=/.test(next.filter_by)) {
          next.filter_by = next.filter_by.replace(/\(?\blang:=`[^`]*`\)?\s*&&\s*|\s*&&\s*\(?\blang:=`[^`]*`\)?|\blang:=`[^`]*`/g, '').trim();
          if (!next.filter_by) delete next.filter_by;
          changed = true;
        }
        if (missingRatingField && typeof next.sort_by === 'string' && next.sort_by.includes('rating:')) {
          next.sort_by = 'in_stock:desc,popularity_score:desc';
          changed = true;
        }
        return next;
      });
      if (!changed) return out;
      out = await this.ts.multiSearch(cur);
    }
    return out;
  }

  private record(ex: Explain, name: string, weight: number, req: unknown, r: SearchResult) {
    ex.channels.push({
      name, weight, request: req, found: r.found, search_time_ms: r.search_time_ms,
      hits: (r.hits ?? []).slice(0, 10).map((h) => ({ id: h.document.id, title: h.document.display_title, text_match: h.text_match, info: h.text_match_info })),
    });
  }

  private async run(
    tenant: string,
    a: Analysis,
    o: { filterBy?: string; lang?: string; sortBy?: string; sortKey?: string; taxonomies?: boolean; facets?: boolean; depth?: number; relaxed?: boolean; expansions?: string[]; pinnedIds?: string[]; boosts?: BoostRule[]; hiddenSet: Set<string> },
    ex: Explain,
    stage: (name: string, t: number, detail?: unknown) => void,
    label = 'main',
  ) {
    const channels = buildChannels(tenant, a, { filterBy: o.filterBy, relaxed: o.relaxed, expansions: o.expansions, boosts: o.boosts, facets: o.facets, depth: o.depth });
    if (o.sortBy) for (const c of channels) c.search.sort_by = `${o.sortBy},_text_match:desc`; // explicit sort overrides relevance order
    const taxo = o.taxonomies ? taxonomySearches(tenant, a, o.lang) : [];
    const pinSearch = o.pinnedIds?.length
      ? {
          collection: productsAlias(tenant),
          q: '*',
          filter_by: combineFilters(
            o.lang
              ? `(id:[${o.pinnedIds.map(quoteTs).join(',')}] || product_id:[${o.pinnedIds.map(quoteTs).join(',')}])`
              : `id:[${o.pinnedIds.map(quoteTs).join(',')}]`,
            o.filterBy,
          ),
          per_page: o.pinnedIds.length * 2,
          include_fields: DISPLAY_FIELDS,
          highlight_fields: 'none',
        }
      : null;
    const t = performance.now();
    const { results } = await this.execMultiSearch([...channels.map((c) => c.search), ...taxo.map(strip), ...(pinSearch ? [pinSearch] : [])]);
    stage(`search:${label}`, t, { channels: channels.map((c) => c.name) });

    let bestFacetResult: SearchResult | undefined;
    let bestFound = -1;
    let maxFound = 0;
    channels.forEach((c, i) => {
      const r = results[i];
      if (r?.error) throw new SearchError(502, `Typesense channel ${c.name}: ${r.error}`);
      if (r) {
        this.record(ex, `${label}:${c.name}`, c.weight, c.search, r);
        if (!c.boostOnly && r.found > maxFound) maxFound = r.found;
        if (o.facets && !c.boostOnly && r.facet_counts && (r.found > bestFound || (r.found === bestFound && c.name === 'exact'))) {
          bestFound = r.found;
          bestFacetResult = r;
        }
      }
    });
    let merged = mergeChannels(
      channels.map((c, i) => ({ weight: c.weight, boostOnly: c.boostOnly, hits: results[i]?.hits ?? [] })),
      o.sortKey ? SORT_CMP[o.sortKey] : undefined,
    ).filter((r) => !this.isHidden(r.doc, o.hiddenSet));

    if (pinSearch && o.pinnedIds?.length) {
      const pinRes = results[channels.length + taxo.length];
      if (pinRes && !pinRes.error && pinRes.hits?.length) {
        const byId = new Map<string, Record<string, unknown>>();
        for (const h of pinRes.hits) {
          if (this.isHidden(h.document, o.hiddenSet)) continue;
          byId.set(String(h.document.id), h.document);
          if (h.document.product_id) byId.set(String(h.document.product_id), h.document);
        }
        const pinned: Ranked[] = [];
        const seen = new Set<string>();
        for (const id of o.pinnedIds) {
          const doc = byId.get(id);
          const docId = doc ? String(doc.id) : '';
          if (doc && docId && !seen.has(docId)) {
            seen.add(docId);
            pinned.push({ id: docId, doc, score: Number.POSITIVE_INFINITY });
          }
        }
        if (pinned.length) {
          merged = [...pinned, ...merged.filter((r) => !seen.has(r.id))];
        }
      }
    }

    let taxoOut: { categories: Array<Record<string, unknown>>; brands: Array<Record<string, unknown>> } | undefined;
    if (taxo.length) {
      const pick = (type: string) => {
        const seen = new Set<string>();
        return taxo
          .map((s, i) => ({ s, r: results[channels.length + i] }))
          .filter(({ s }) => s._type === type)
          .flatMap(({ r }) => r?.hits ?? [])
          .map((h) => h.document)
          .filter((d) => !seen.has(String(d.url)) && seen.add(String(d.url)))
          .slice(0, 4);
      };
      taxoOut = { categories: pick('category'), brands: pick('brand') };
    }
    const facets = o.facets ? formatFacets(bestFacetResult?.facet_counts) : undefined;
    return { merged, maxFound, taxo: taxoOut, facets };
  }
}
