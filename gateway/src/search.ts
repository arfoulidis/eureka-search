import { type TenantRules, expandSynonyms, matchRedirect } from './rules.js';
import type { SearchHit, SearchResult } from './typesense/client.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';
import { isBarcode, looksLikeIdentifier, normalizeIdentifier } from './text/compound.js';
import { layoutCandidate } from './text/keyboard.js';
import { type Analysis, analyze } from './text/pipeline.js';

export interface MultiSearcher {
  multiSearch(searches: object[]): Promise<{ results: SearchResult[] }>;
}

export const MAX_QUERY_CHARS = 120;
export const MAX_QUERY_TOKENS = 12;
const CHANNEL_DEPTH = 60; // hits fetched per channel before merge
const RRF_K = 10;
const MIN_HITS = 3;

const SORTS: Record<string, string> = {
  relevance: '',
  price_asc: 'price:asc',
  price_desc: 'price:desc',
  newest: 'created_at:desc',
};
export type SortKey = keyof typeof SORTS;

export interface SearchParams {
  q: string;
  page?: number;
  perPage?: number;
  filterBy?: string;
  sort?: SortKey;
  /** also return top categories + brands (instant overlay) */
  taxonomies?: boolean;
  rules?: TenantRules;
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
  stages: Array<{ stage: string; ms: number; detail?: unknown }>;
  channels: Array<{ name: string; weight: number; request: unknown; found: number; hits: unknown[]; search_time_ms?: number }>;
}

const DISPLAY_FIELDS =
  'id,display_title,display_brand,url,image_url,created_at,price,regular_price,on_sale,discount_percent,in_stock,stock_status,sku';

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

const FILTER_FIELDS = new Set([
  'facet_categories', 'facet_brand', 'brand_folded', 'categories_folded', 'price', 'on_sale', 'in_stock',
  'stock_status', 'regular_price', 'variants', 'facet_attributes',
]);

/** Allow only whitelisted fields in client-supplied filter_by. Throws SearchError(400). */
export function validateFilter(f: string): string {
  if (f.length > 500) throw new SearchError(400, 'filter_by too long');
  // nested groups: variants.{color:=X && size:=M} / facet_attributes.{...} - inner names are free-form identifiers
  const outer = f.replace(/(variants|facet_attributes)\.\{[^{}]*\}/g, '$1');
  for (const m of outer.matchAll(/([A-Za-z_][\w.]*)\s*:/g)) {
    if (!FILTER_FIELDS.has(m[1]!)) throw new SearchError(400, `filter_by field not allowed: ${m[1]}`);
  }
  return f;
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
    sort_by: '_text_match(buckets: 10):desc,in_stock:desc,popularity_score:desc',
    ...extra,
  };
}

/** Product channels for an analyzed query. Each channel has its own `q` (Typesense: one q per search). */
export function buildChannels(
  tenant: string,
  a: Analysis,
  opts: { filterBy?: string; relaxed?: boolean; expansions?: string[] } = {},
): ChannelDef[] {
  const filter = opts.filterBy ? { filter_by: opts.filterBy } : {};
  const relaxed = opts.relaxed ? { drop_tokens_threshold: 1 } : {};
  const negating = a.negatedTokens.length > 0;
  // `χωρίς X`: do not search X positively; boost docs holding the negation phrase instead
  const core = negating ? analyze(a.coreTokens.join(' '), 'query') : a;
  const hasCore = core.tokens.length > 0;
  const src = core;
  const ch: ChannelDef[] = [];

  if (src.folded && hasCore) {
    ch.push({
      name: 'exact',
      weight: 1,
      search: product(tenant, {
        q: src.folded,
        query_by: 'title_folded,brand_folded,attributes_folded,categories_folded,short_description_folded',
        query_by_weights: '80,70,45,30,8',
        num_typos: '2,2,1,1,0',
        prefix: true,
        ...filter,
        ...relaxed,
      }),
    });
    if (src.stemmed && src.stemmed !== src.folded)
      ch.push({
        name: 'stemmed',
        weight: 0.7,
        search: product(tenant, { q: src.stemmed, query_by: 'title_stemmed', num_typos: 1, prefix: true, ...filter, ...relaxed }),
      });
    if (src.compounds !== src.folded)
      ch.push({
        name: 'compounds',
        weight: 0.8,
        search: product(tenant, { q: src.compounds, query_by: 'title_compounds', num_typos: 1, prefix: false, ...filter }),
      });
    ch.push({
      name: 'greeklish',
      weight: 0.45,
      search: product(tenant, {
        q: src.greeklish,
        query_by: 'title_greeklish,brand_greeklish,attributes_greeklish,categories_greeklish',
        query_by_weights: '35,28,22,18',
        num_typos: 1,
        prefix: true,
        ...filter,
        ...relaxed,
      }),
    });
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
        query_by: 'title_folded,brand_folded,attributes_folded,categories_folded,short_description_folded',
        query_by_weights: '80,70,45,30,8',
        num_typos: '2,2,1,1,0',
        prefix: true,
        ...filter,
        ...relaxed,
      }),
    });
    if (ea.stemmed && ea.stemmed !== ea.folded)
      ch.push({
        name: 'synonym_stemmed',
        weight: 0.5,
        search: product(tenant, { q: ea.stemmed, query_by: 'title_stemmed', num_typos: 1, prefix: true, ...filter, ...relaxed }),
      });
  }
  return ch;
}

export function buildIdentifierSearch(tenant: string, q: string): Record<string, unknown> {
  return product(tenant, {
    q: normalizeIdentifier(q),
    query_by: 'identifiers,sku',
    query_by_weights: '120,110',
    num_typos: 0,
    prefix: false,
    per_page: 10,
  });
}

function taxonomySearches(tenant: string, a: Analysis): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const type of ['category', 'brand'])
    for (const [field, q] of [['name_folded', a.folded], ['name_greeklish', a.greeklish]] as const)
      out.push({
        collection: taxonomiesAlias(tenant),
        q,
        query_by: field,
        filter_by: `type:=${type}`,
        per_page: 4,
        num_typos: 1,
        prefix: true,
        highlight_fields: 'none',
        include_fields: 'type,display_name,url,image_url,product_count',
        _type: type, // stripped before send
      });
  return out;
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
};

const strip = ({ _type, ...rest }: Record<string, unknown>) => rest;

export class Searcher {
  constructor(private ts: MultiSearcher) {}

  async search(tenant: string, p: SearchParams, explain = false): Promise<{ response: SearchResponse; explain?: Explain }> {
    const t0 = performance.now();
    const stages: Explain['stages'] = [];
    const stage = <T>(name: string, t: number, detail?: unknown): void => {
      stages.push({ stage: name, ms: Math.round((performance.now() - t) * 100) / 100, detail });
    };

    const q = guardQuery(p.q);
    const page = Math.max(1, Math.floor(p.page ?? 1));
    const perPage = Math.min(40, Math.max(1, Math.floor(p.perPage ?? 20)));
    const filterBy = p.filterBy ? validateFilter(p.filterBy) : undefined;
    const sortBy = SORTS[p.sort ?? 'relevance'];
    if (sortBy === undefined) throw new SearchError(400, `unknown sort: ${p.sort}`);

    const ex: Explain = { analysis: analyze(q, 'query'), layout_candidate: layoutCandidate(q), stages, channels: [] };
    const finish = (r: Omit<SearchResponse, 'took_ms' | 'page' | 'q'>): { response: SearchResponse; explain?: Explain } => ({
      response: { q, page, took_ms: Math.round(performance.now() - t0), ...r },
      explain: explain ? ex : undefined,
    });
    const slice = (ranked: Ranked[]) => ranked.slice((page - 1) * perPage, page * perPage).map((r) => r.doc);
    if (!q) return this.browse(tenant, { page, perPage, filterBy, sortBy, finish, ex, stage });
    if (!ex.analysis.tokens.length) return finish({ found: 0, hits: [] }); // punctuation only

    const tRedir = performance.now();
    const redirect = matchRedirect(q, p.rules?.redirects);
    if (redirect) {
      ex.matched_redirect = redirect;
      stage('redirect', tRedir, redirect);
      return finish({ found: 0, hits: [], redirect });
    }

    // 2. identifier fast path
    if (isBarcode(q) || looksLikeIdentifier(q)) {
      const t = performance.now();
      const req = buildIdentifierSearch(tenant, q);
      const { results } = await this.ts.multiSearch([req]);
      const r = results[0]!;
      this.record(ex, 'identifier', 1, req, r);
      stage('identifier', t, { found: r.found });
      if (r.found > 0) return finish({ found: r.found, hits: r.hits.map((h) => h.document) });
    }

    // 3-4. main pass
    let used = ex.analysis;
    const syn = expandSynonyms(used.folded, p.rules?.synonyms);
    if (syn.matched.length) ex.matched_synonyms = syn.matched;
    let ranked = await this.run(tenant, used, { filterBy, sortBy, sortKey: p.sort, taxonomies: p.taxonomies, expansions: syn.expansions }, ex, stage);
    let taxo = ranked.taxo;
    let corrected_from: string | undefined;

    // 5. conditional fallback
    // wrong-layout input rarely matches anything; only correct a zero-result query (avoids bogus corrections)
    if (ranked.merged.length === 0 && ex.layout_candidate) {
      const alt = analyze(ex.layout_candidate, 'query');
      const r2 = await this.run(tenant, alt, { filterBy, sortBy, sortKey: p.sort, taxonomies: p.taxonomies }, ex, stage, 'layout');
      if (r2.merged.length > ranked.merged.length) {
        ranked = r2;
        taxo = r2.taxo;
        used = alt;
        corrected_from = q;
      }
    }
    let relaxed = false;
    if (ranked.merged.length < MIN_HITS && used.tokens.length > 1) {
      // dropping tokens must never leave 1-2 letter fragments (`usb-c` -> `c` matches half the catalog)
      const strong = used.tokens.filter((t) => t.length >= 3 || /\d/.test(t));
      if (strong.length > 0) {
        const r3 = await this.run(tenant, analyze(strong.join(' '), 'query'), { filterBy, sortBy, sortKey: p.sort, taxonomies: false, relaxed: true }, ex, stage, 'relaxed');
        if (r3.merged.length > ranked.merged.length) {
          ranked = r3;
          relaxed = true;
        }
      }
    }

    return finish({
      found: ranked.merged.length,
      hits: slice(ranked.merged),
      ...(taxo && { categories: taxo.categories, brands: taxo.brands }),
      ...(relaxed && { relaxed }),
      ...(corrected_from && { corrected_from }),
    });
  }

  /** Empty query: match-all (facet/category pages). Popularity order unless an explicit sort is set. */
  private async browse(
    tenant: string,
    o: {
      page: number; perPage: number; filterBy?: string; sortBy?: string;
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
    });
    const t = performance.now();
    const { results } = await this.ts.multiSearch([req]);
    const r = results[0]!;
    if (r.error) throw new SearchError(502, `Typesense browse: ${r.error}`);
    o.stage('browse', t, { found: r.found });
    this.record(o.ex, 'browse', 1, req, r);
    return o.finish({ found: r.found, hits: r.hits.map((h) => h.document) });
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
    o: { filterBy?: string; sortBy?: string; sortKey?: string; taxonomies?: boolean; relaxed?: boolean; expansions?: string[] },
    ex: Explain,
    stage: (name: string, t: number, detail?: unknown) => void,
    label = 'main',
  ) {
    const channels = buildChannels(tenant, a, { filterBy: o.filterBy, relaxed: o.relaxed, expansions: o.expansions });
    if (o.sortBy) for (const c of channels) c.search.sort_by = `${o.sortBy},_text_match:desc`; // explicit sort overrides relevance order
    const taxo = o.taxonomies ? taxonomySearches(tenant, a) : [];
    const t = performance.now();
    const { results } = await this.ts.multiSearch([...channels.map((c) => c.search), ...taxo.map(strip)]);
    stage(`search:${label}`, t, { channels: channels.map((c) => c.name) });

    channels.forEach((c, i) => {
      const r = results[i];
      if (r?.error) throw new SearchError(502, `Typesense channel ${c.name}: ${r.error}`);
      if (r) this.record(ex, `${label}:${c.name}`, c.weight, c.search, r);
    });
    const merged = mergeChannels(
      channels.map((c, i) => ({ weight: c.weight, boostOnly: c.boostOnly, hits: results[i]?.hits ?? [] })),
      o.sortKey ? SORT_CMP[o.sortKey] : undefined,
    );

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
    return { merged, taxo: taxoOut };
  }
}
