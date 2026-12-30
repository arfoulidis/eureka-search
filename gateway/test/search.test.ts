import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { buildProductDoc, buildStockPatch } from '../src/document.js';
import { SearchError, Searcher, buildChannels, buildIdentifierSearch, guardQuery, mergeChannels, validateFilter } from '../src/search.js';
import { TenantRegistry } from '../src/tenants.js';
import { type SearchHit, type SearchResult, Typesense, TypesenseError } from '../src/typesense/client.js';
import { productSchema } from '../src/typesense/schema.js';
import { analyze } from '../src/text/pipeline.js';

// real Typesense omits `id` unless include_fields lists it
it('requests id in include_fields', () => {
  expect(buildChannels('t', analyze('κρεμα', 'query'))[0]!.search.include_fields).toMatch(/^id,/);
});

const hit = (id: string, extra: Record<string, unknown> = {}): SearchHit => ({
  document: { id, display_title: id, in_stock: true, ...extra },
  text_match: 1,
});
const res = (...ids: string[]): SearchResult => ({ found: ids.length, hits: ids.map((i) => hit(i)) });

/** Fake multiSearch: responder maps each search request to a result. */
function fake(responder: (s: Record<string, unknown>) => SearchResult) {
  const calls: Array<Record<string, unknown>[]> = [];
  return {
    calls,
    ts: {
      multiSearch: async (s: object[]) => {
        calls.push(s as Record<string, unknown>[]);
        return { results: (s as Record<string, unknown>[]).map(responder) };
      },
    },
  };
}

describe('guardrails', () => {
  it('truncates chars and tokens', () => {
    expect(guardQuery('a'.repeat(500))).toHaveLength(120);
    expect(guardQuery(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ')).split(' ')).toHaveLength(12);
  });
  it('filter whitelist', () => {
    expect(validateFilter('in_stock:=true && price:<50')).toBeTruthy();
    expect(validateFilter('variants.{color:=Μαύρο && size:=M && in_stock:=true}')).toBeTruthy();
    expect(() => validateFilter('secret_field:=1')).toThrow(SearchError);
  });
});

describe('channels', () => {
  it('χωρίς: negated token not searched positively, negation channel added', () => {
    const ch = buildChannels('t', analyze('αντηλιακό χωρίς χρώμα', 'query'));
    const exact = ch.find((c) => c.name === 'exact')!;
    expect(exact.search.q).toBe('αντηλιακο');
    expect(ch.find((c) => c.name === 'negation')).toBeTruthy();
  });
  it('plain query has no negation channel; exact never uses Greek stems', () => {
    const ch = buildChannels('t', analyze('αντηλιακά', 'query'));
    expect(ch.map((c) => c.name)).toEqual(['exact', 'stemmed', 'greeklish', 'word_infix']);
    expect(ch[1]!.search.q).toBe('αντηλιακ');
    expect(ch[1]!.search.prefix).toBe(false);
  });
  it('compound channel (query) uses pieces, not joined forms', () => {
    const ch = buildChannels('t', analyze('SPF50+', 'query'));
    expect(ch.find((c) => c.name === 'compounds')!.search.q).toBe('spf50 spf 50');
  });
  it('identifiers/SKU never fuzzy, normalized', () => {
    const s = buildIdentifierSearch('t', 'ab-123');
    expect(s.num_typos).toBe(0);
    expect(s.q).toBe('AB123');
  });
});

describe('RRF merge', () => {
  it('doc in many channels outranks single-channel doc', () => {
    const m = mergeChannels([
      { weight: 1, hits: [hit('a'), hit('b')] },
      { weight: 0.5, hits: [hit('b')] },
    ]);
    expect(m.map((r) => r.id)).toEqual(['b', 'a']);
  });
  it('ties prefer in stock', () => {
    const m = mergeChannels([{ weight: 1, hits: [hit('a', { in_stock: false }) ] }, { weight: 1, hits: [hit('b')] }]);
    expect(m[0]!.id).toBe('b'); // same rank 0 in both channels -> tie -> in stock first
  });
  it('boostOnly negation beats multi-channel positive match and does not inject unrelated docs', () => {
    const ch = buildChannels('t', analyze('αντηλιακό χωρίς άρωμα', 'query'));
    const neg = ch.find((c) => c.name === 'negation')!;
    expect(neg.boostOnly).toBe(true);
    expect(neg.weight).toBe(3.0);

    const m = mergeChannels([
      { weight: 1, hits: [hit('plain'), hit('no_scent')] },
      { weight: 0.7, hits: [hit('plain'), hit('no_scent')] },
      { weight: 0.45, hits: [hit('plain'), hit('no_scent')] },
      { weight: 3.0, boostOnly: true, hits: [hit('unrelated_shampoo'), hit('no_scent')] },
    ]);
    expect(m.map((r) => r.id)).toEqual(['no_scent', 'plain']);
  });
  it('pure negation query returns negation hits without core tokens', () => {
    const ch = buildChannels('t', analyze('χωρίς άρωμα', 'query'));
    const neg = ch.find((c) => c.name === 'negation')!;
    expect(neg.boostOnly).toBe(false);
    const m = mergeChannels([{ weight: 3.0, boostOnly: false, hits: [hit('no_scent')] }]);
    expect(m.map((r) => r.id)).toEqual(['no_scent']);
  });
});

describe('Searcher', () => {
  it('barcode fast path returns immediately', async () => {
    const f = fake(() => res('p1'));
    const out = await new Searcher(f.ts).search('t', { q: '5201234567890' });
    expect(out.response.hits).toHaveLength(1);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]![0]!.query_by).toBe('identifiers,sku');
    expect(f.calls[0]![0]!.num_typos).toBe(0);
  });
  it('barcode miss falls through to normal search', async () => {
    const f = fake((s) => (s.query_by === 'identifiers,sku' ? res() : res('p1', 'p2', 'p3')));
    const out = await new Searcher(f.ts).search('t', { q: '5201234567890' });
    expect(out.response.found).toBe(3);
  });
  it('wrong layout recovered', async () => {
    // original ιπηονε finds nothing; candidate "iphone" finds docs
    const f2 = fake((s) => (String(s.q).includes('iphone') ? res('a', 'b', 'c') : res()));
    const out = await new Searcher(f2.ts).search('t', { q: 'ιπηονε' });
    expect(out.response.corrected_from).toBe('ιπηονε');
    expect(out.response.q).toBe('iphone');
    expect(out.response.found).toBe(3);
  });
  it('found uses true channel found count when catalog matches exceed CHANNEL_DEPTH', async () => {
    const f = fake(() => ({ found: 320, hits: [hit('p1'), hit('p2'), hit('p3')] }));
    const out = await new Searcher(f.ts).search('t', { q: 'κρεμα', perPage: 20 });
    expect(out.response.found).toBe(320);
    expect(out.response.hits).toHaveLength(3);
  });
  it('relaxed pass flagged', async () => {
    const f = fake((s) => (s.drop_tokens_threshold === 1 ? res('a') : res()));
    const out = await new Searcher(f.ts).search('t', { q: 'κρεμα ξενο' });
    expect(out.response.relaxed).toBe(true);
  });
  it('relaxed never keeps 1-2 letter fragments', async () => {
    const f = fake((s) => (s.drop_tokens_threshold === 1 ? res('a') : res()));
    const out = await new Searcher(f.ts).search('t', { q: 'usb c' });
    expect(out.response.found).toBe(1); // relaxed pass ran on `usb` only
    const relaxedReq = f.calls.flat().find((s) => s.drop_tokens_threshold === 1)!;
    expect(relaxedReq.q).toBe('usb');
  });
  it('joins split model numbers (katsavidi 884 11 -> katsavidi 88411) without relaxing exact hit', async () => {
    const f = fake((s) => {
      const q = String(s.q);
      if (q.includes('88411')) return res('force_88411');
      if (s.drop_tokens_threshold === 1) return res('noise_1', 'noise_2', 'noise_3');
      return res();
    });
    const out = await new Searcher(f.ts).search('t', { q: 'katsavidi 884 11' });
    expect(out.response.hits.map((h) => h.id)).toEqual(['force_88411']);
    expect(out.response.relaxed).toBeUndefined();
  });
  it('joins accidentally split words (katsav idi -> katsavidi) before relaxing to bogus fragments', async () => {
    const f = fake((s) => {
      if (String(s.q) === 'katsavidi' || String(s.q) === 'katsavid') return res('screw_1', 'screw_2', 'screw_3');
      if (s.drop_tokens_threshold === 1) return res('indian_head');
      return res();
    });
    const out = await new Searcher(f.ts).search('t', { q: 'katsav idi' });
    expect(out.response.hits.map((h) => h.id)).toEqual(['screw_1', 'screw_2', 'screw_3']);
    expect(out.response.q).toBe('katsavidi');
    expect(out.response.corrected_from).toBe('katsav idi');
    expect(out.response.relaxed).toBeUndefined();
  });
  it('does not relax or dilute small exact multi-word hit sets (< 3 hits)', async () => {
    const f = fake((s) => {
      if (s.drop_tokens_threshold === 1) return res('generic_1', 'generic_2', 'generic_3', 'generic_4');
      return res('exact_backpack');
    });
    const out = await new Searcher(f.ts).search('t', { q: 'ergaliothiki platis' });
    expect(out.response.hits.map((h) => h.id)).toEqual(['exact_backpack']);
    expect(out.response.relaxed).toBeUndefined();
  });
  it('relaxed pass drops bare numbers when alphabetic words exist so numbers cannot hijack results', async () => {
    const f = fake((s) => (s.drop_tokens_threshold === 1 && String(s.q) === 'katsavidi' ? res('screw_1', 'screw_2') : res()));
    const out = await new Searcher(f.ts).search('t', { q: 'katsavidi 999 11' });
    expect(out.response.relaxed).toBe(true);
    expect(out.response.hits.map((h) => h.id)).toEqual(['screw_1', 'screw_2']);
    const relaxedReqs = f.calls.flat().filter((s) => s.drop_tokens_threshold === 1);
    expect(relaxedReqs.every((r) => !String(r.q).includes('11') && !String(r.q).includes('999'))).toBe(true);
  });
  it('gibberish -> clean zero', async () => {
    const f = fake(() => res());
    const out = await new Searcher(f.ts).search('t', { q: 'ζζζζζζ' });
    expect(out.response.found).toBe(0);
    expect(out.response.hits).toEqual([]);
  });
  it('empty query browses (match-all, popularity order)', async () => {
    const f = fake(() => res('a', 'b'));
    const out = await new Searcher(f.ts).search('t', { q: '   ', filterBy: 'in_stock:=true' });
    expect(f.calls[0]![0]).toMatchObject({ q: '*', filter_by: 'in_stock:=true' });
    expect(out.response.found).toBe(2);
  });
  it('punctuation-only query: no Typesense call, clean zero', async () => {
    const f = fake(() => res('a'));
    const out = await new Searcher(f.ts).search('t', { q: '***' });
    expect(f.calls).toHaveLength(0);
    expect(out.response.hits).toEqual([]);
  });
  it('explain returns analysis + stages + channels', async () => {
    const f = fake(() => res('a', 'b', 'c'));
    const out = await new Searcher(f.ts).search('t', { q: 'αντηλιακά' }, true);
    expect(out.explain!.analysis.stemmed).toBe('αντηλιακ');
    expect(out.explain!.stages.length).toBeGreaterThan(0);
    expect(out.explain!.channels.length).toBeGreaterThan(0);
  });
  it('taxonomies in same multi_search round-trip', async () => {
    const f = fake((s) => (s.collection === 'store_t_taxonomies' ? { found: 1, hits: [{ document: { id: 'x', url: '/c', display_name: 'C' } }] } : res('a', 'b', 'c')));
    const out = await new Searcher(f.ts).search('t', { q: 'κρεμα', taxonomies: true });
    expect(f.calls).toHaveLength(1);
    expect(out.response.categories).toHaveLength(1);
  });
});

describe('document builder', () => {
  const doc = buildProductDoc({
    id: 7, sku: 'KOL-BLK-M', title: 'Αντηλιακό Spray SPF50+ χωρίς άρωμα', brand: 'Caudalie', categories: ['Αντηλιακά'],
    price: 8, regular_price: 10, in_stock: true, url: '/p/7', gtin: ['5201234567890'],
    variations: [{ sku: 'V-1', in_stock: true, color: 'Μαύρο' }],
  });
  it('channels populated', () => {
    expect(doc.id).toBe('7');
    expect(doc.title_stemmed).toContain('αντηλιακ');
    expect(doc.title_compounds).toContain('spf50');
    expect(doc.identifiers).toEqual(expect.arrayContaining(['KOLBLKM', '5201234567890', 'V1']));
    expect(doc.discount_percent).toBe(20);
    expect(doc.on_sale).toBe(true);
    expect((doc.negation_phrases as string[]).some((p) => p.startsWith('χωρισ_'))).toBe(true);
  });
  it('doc fields exist in schema', () => {
    const names = new Set(productSchema('x').fields.map((f) => f.name).concat('id'));
    for (const k of Object.keys(doc)) expect(names.has(k), k).toBe(true);
  });
  it('buildStockPatch updates and clears discount_percent', () => {
    expect(buildStockPatch({ in_stock: true, price: 7, regular_price: 10 }).discount_percent).toBe(30);
    expect(buildStockPatch({ in_stock: true, price: 10, regular_price: 10, on_sale: false }).discount_percent).toBe(0);
    expect(buildStockPatch({ in_stock: false, price: 10 }).discount_percent).toBe(0);
  });
});

describe('app', () => {
  const tenants = new TenantRegistry([
    { id: 'a', publicToken: 'pub-a', ingestKey: 'ing-a', origins: ['https://a.gr'], active: true },
    { id: 'off', publicToken: 'pub-off', ingestKey: 'ing-off', origins: [], active: false },
  ]);
  const mk = (over = {}) => {
    const imported: Array<{ c: string; docs: object[] }> = [];
    const f = fake(() => res('p1', 'p2', 'p3'));
    const ts = { ...f.ts, health: async () => ({ ok: true }), importDocs: async (c: string, docs: object[]) => (imported.push({ c, docs }), docs.length) } as unknown as Typesense & typeof f.ts;
    return { app: buildApp({ ts, tenants, ...over }), imported, f };
  };

  it('401 without key / disabled tenant', async () => {
    const { app } = mk();
    expect((await app.inject('/v1/search?q=x')).statusCode).toBe(401);
    expect((await app.inject('/v1/search?q=x&key=pub-off')).statusCode).toBe(401);
  });
  it('403 foreign origin, CORS for allowed', async () => {
    const { app } = mk();
    expect((await app.inject({ url: '/v1/search?q=x&key=pub-a', headers: { origin: 'https://evil.gr' } })).statusCode).toBe(403);
    const ok = await app.inject({ url: '/v1/search?q=κρεμα&key=pub-a', headers: { origin: 'https://a.gr' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe('https://a.gr');
    expect(ok.json().hits).toHaveLength(3);
  });
  it('400 on disallowed filter', async () => {
    const { app } = mk();
    expect((await app.inject('/v1/search?q=x&key=pub-a&filter_by=secret:=1')).statusCode).toBe(400);
  });
  it('429 after burst', async () => {
    const { app } = mk({ searchPerMinutePerIp: 2 });
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await app.inject('/v1/search?q=κρεμα&key=pub-a')).statusCode);
    expect(codes).toContain(429);
  });
  it('explain/ingest need ingest key; public token rejected', async () => {
    const { app } = mk();
    expect((await app.inject('/v1/explain?q=x')).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/explain?q=x', headers: { authorization: 'Bearer pub-a' } })).statusCode).toBe(401);
    const ok = await app.inject({ url: '/v1/explain?q=αντηλιακά', headers: { authorization: 'Bearer ing-a' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().explain.analysis.stemmed).toBe('αντηλιακ');
  });
  it('ingest builds docs into tenant alias; blocks foreign collection', async () => {
    const { app, imported } = mk();
    const body = { products: [{ id: 1, title: 'Κρέμα', price: 5, in_stock: true, url: '/p/1' }] };
    const h = { authorization: 'Bearer ing-a' };
    const r = await app.inject({ method: 'POST', url: '/v1/ingest', headers: h, payload: body });
    expect(r.json()).toEqual({ imported: 1 });
    expect(imported[0]!.c).toBe('store_a_products');
    const bad = await app.inject({ method: 'POST', url: '/v1/ingest', headers: h, payload: { ...body, collection: 'store_other_products_1' } });
    expect(bad.statusCode).toBe(403);
  });
  it('healthz', async () => {
    expect((await mk().app.inject('/healthz')).statusCode).toBe(200);
  });
  it('PATCH on missing doc -> 404 (plugin falls back to upsert)', async () => {
    const tenantsX = tenants;
    const f = fake(() => res());
    const ts = { ...f.ts, patchDoc: async () => { throw new TypesenseError(404, { message: 'Could not find a document' }, '/x'); } } as unknown as Typesense & typeof f.ts;
    const app = buildApp({ ts, tenants: tenantsX });
    const r = await app.inject({ method: 'PATCH', url: '/v1/products/9', headers: { authorization: 'Bearer ing-a' }, payload: { in_stock: false, price: 1 } });
    expect(r.statusCode).toBe(404);
  });
  it('ids export + batch delete + taxonomy replace', async () => {
    const calls: string[] = [];
    const f = fake(() => res());
    const ts = {
      ...f.ts,
      exportIds: async (c: string) => (calls.push(`export:${c}`), ['1', '2']),
      deleteDocs: async (c: string, ids: string[]) => (calls.push(`del:${c}:${ids.join(',')}`), ids.length),
      createCollection: async (s: { name: string }) => calls.push(`create:${s.name.replace(/_\d+$/, '_T')}`),
      importDocs: async (c: string, d: object[]) => (calls.push(`import:${c.replace(/_\d+$/, '_T')}`), d.length),
      aliasTarget: async () => 'store_a_taxonomies_1',
      setAlias: async (a: string) => calls.push(`alias:${a}`),
      dropCollection: async (c: string) => calls.push(`drop:${c}`),
    } as unknown as Typesense & typeof f.ts;
    const app = buildApp({ ts, tenants });
    const h = { authorization: 'Bearer ing-a' };
    expect((await app.inject({ url: '/v1/products/ids', headers: h })).json()).toEqual({ ids: ['1', '2'] });
    expect((await app.inject({ method: 'POST', url: '/v1/products/delete', headers: h, payload: { ids: [3, 4] } })).json()).toEqual({ deleted: 2 });
    expect((await app.inject({ method: 'POST', url: '/v1/products/delete', headers: h, payload: {} })).statusCode).toBe(400);
    const tx = await app.inject({ method: 'POST', url: '/v1/taxonomies', headers: h, payload: { replace: true, items: [{ id: '5', type: 'category', name: 'Αντηλιακά', url: '/c/5', product_count: 3 }] } });
    expect(tx.json()).toEqual({ imported: 1, replaced: true });
    expect(calls).toEqual([
      'export:store_a_products',
      'del:store_a_products:3,4',
      'create:store_a_taxonomies_T',
      'import:store_a_taxonomies_T',
      'alias:store_a_taxonomies',
      'drop:store_a_taxonomies_1',
    ]);
  });
});

describe('explicit sort', () => {
  it('re-sorts the channel union by the sort field', () => {
    const d = (id: string, price: number) => hit(id, { price });
    const m = mergeChannels(
      [{ weight: 1, hits: [d('a', 30), d('b', 10)] }, { weight: 0.5, hits: [d('c', 20)] }],
      (x, y) => Number(x.doc.price) - Number(y.doc.price),
    );
    expect(m.map((r) => r.id)).toEqual(['b', 'c', 'a']);
  });
  it('sorted search passes channel sort_by', async () => {
    const f = fake(() => res('a', 'b', 'c'));
    await new Searcher(f.ts).search('t', { q: 'κρεμα', sort: 'price_asc' });
    expect(String(f.calls[0]![0]!.sort_by)).toMatch(/^price:asc/);
  });
});

describe('facets & browse empty-focus', () => {
  it('facets=1 formats facet_counts including price stats and picks highest-found channel', async () => {
    const f = fake((s) => {
      if (String(s.query_by).startsWith('title_folded')) {
        return {
          found: 5,
          hits: [hit('p1'), hit('p2'), hit('p3')],
          facet_counts: [
            { field_name: 'facet_brand', counts: [{ value: 'Frezyderm', count: 3 }] },
            { field_name: 'price', counts: [], stats: { min: 10, max: 35, total_values: 5 } },
            { field_name: 'empty_attr', counts: [] },
          ],
        };
      }
      return res('p1');
    });
    const out = await new Searcher(f.ts).search('t', { q: 'κρεμα', facets: true });
    expect(f.calls[0]![0]!.facet_by).toContain('facet_categories');
    expect(out.response.facets).toEqual([
      { field: 'facet_brand', counts: [{ value: 'Frezyderm', count: 3 }] },
      { field: 'price', counts: [], stats: { min: 10, max: 35, total_values: 5 } },
    ]);
  });

  it('browse with taxonomies=1, perPage=0, popularQueries returns empty hits + taxonomies', async () => {
    const f = fake((s) => {
      if (String(s.collection) === 'store_t_taxonomies') {
        const isCat = s.filter_by === 'type:=category';
        return {
          found: 1,
          hits: [{ document: { type: isCat ? 'category' : 'brand', display_name: isCat ? 'Αντηλιακά' : 'Caudalie', url: isCat ? '/c/1' : '/b/1', product_count: 10 } }],
        };
      }
      return { found: 42, hits: [hit('p1')], facet_counts: [{ field_name: 'in_stock', counts: [{ value: 'true', count: 40 }] }] };
    });
    const out = await new Searcher(f.ts).search('t', { q: '', perPage: 0, taxonomies: true, facets: true, popularQueries: ['αντηλιακό', 'κολάν'] });
    expect(out.response.hits).toEqual([]);
    expect(out.response.found).toBe(42);
    expect(out.response.categories?.[0]?.display_name).toBe('Αντηλιακά');
    expect(out.response.brands?.[0]?.display_name).toBe('Caudalie');
    expect(out.response.popular_queries).toEqual(['αντηλιακό', 'κολάν']);
    expect(out.response.facets).toEqual([{ field: 'in_stock', counts: [{ value: 'true', count: 40 }] }]);
  });

  it('identifier search forwards filter_by and facets', async () => {
    const f = fake(() => ({
      found: 1,
      hits: [hit('p9')],
      facet_counts: [{ field_name: 'in_stock', counts: [{ value: 'true', count: 1 }] }],
    }));
    const out = await new Searcher(f.ts).search('t', { q: '5202888200106', filterBy: 'in_stock:=true', facets: true });
    expect(f.calls[0]![0]!.filter_by).toBe('in_stock:=true');
    expect(f.calls[0]![0]!.facet_by).toContain('facet_categories');
    expect(out.response.facets).toEqual([{ field: 'in_stock', counts: [{ value: 'true', count: 1 }] }]);
  });

  it('raises per_page depth when paginating past 60', async () => {
    const f = fake(() => res('p1', 'p2', 'p3'));
    await new Searcher(f.ts).search('t', { q: 'κρεμα', page: 4, perPage: 20 });
    expect(f.calls[0]![0]!.per_page).toBe(80);
  });

  it('allows facet_attributes.<name> (including Greek) in filter_by and rejects unknown fields', () => {
    expect(validateFilter('facet_attributes.spf:[`50+`] && facet_attributes.χρώμα:[`Μαύρο`]')).toContain('facet_attributes.spf');
    expect(() => validateFilter('secret_field:=1')).toThrow(/not allowed/);
  });

  it('promotes pinned products in exact order and exposes matched_pins in explain', async () => {
    const f = fake((s) => {
      if (String(s.filter_by ?? '').includes('id:[')) {
        return { found: 2, hits: [hit('p5'), hit('p9')] };
      }
      return res('p1', 'p9', 'p2');
    });
    const out = await new Searcher(f.ts).search(
      't',
      { q: 'αντηλιακο', rules: { pins: [{ query: 'αντηλιακο', productIds: ['p9', 'p5'] }] } },
      true,
    );
    expect(out.explain?.matched_pins).toEqual(['p9', 'p5']);
    expect(out.response.hits.map((h) => h.id)).toEqual(['p9', 'p5', 'p1', 'p2']);
  });

  it('scopes products, taxonomies, and pins by TranslatePress lang and handles hide/boost/fallback', async () => {
    const f = fake((s) => {
      if (String(s.collection) === 'store_t_taxonomies') {
        return { found: 1, hits: [{ document: { type: 'category', display_name: 'Sunscreen', url: '/en/c/sun', product_count: 5 } }] };
      }
      if (String(s.filter_by ?? '').includes('product_id:[')) {
        return { found: 1, hits: [hit('99:en_US', { product_id: '99', lang: 'en_US' })] };
      }
      if (String(s.q) === '*') {
        return { found: 2, hits: [hit('2:en_US', { product_id: '2', lang: 'en_US' }), hit('1:en_US', { product_id: '1', lang: 'en_US' })] };
      }
      return { found: 2, hits: [hit('1:en_US', { product_id: '1', lang: 'en_US' }), hit('2:en_US', { product_id: '2', lang: 'en_US' })] };
    });
    const out = await new Searcher(f.ts).search(
      't',
      {
        q: 'sunscreen',
        lang: 'en_US',
        taxonomies: true,
        popularQueries: ['sunscreen spf50', 'cleanser'],
        rules: {
          pins: [{ query: 'sunscreen', productIds: ['99'] }],
          hides: [{ productIds: ['1'] }],
          boosts: [{ field: 'brand', value: 'Caudalie', weight: 2.0 }],
        },
      },
      true,
    );
    expect(f.calls[0]!.every((s) => String(s.filter_by ?? '').includes('lang:=`en_US`'))).toBe(true);
    expect(out.response.hits.map((h) => h.id)).toEqual(['99:en_US', '2:en_US']);
    expect(out.response.suggestions).toEqual(['sunscreen spf50']);
    expect(out.explain?.matched_hides).toEqual(['1']);
    expect(out.explain?.matched_boosts).toHaveLength(1);
  });

  it('returns fallback_hits on zero results when fallback=true', async () => {
    const f = fake((s) => (String(s.q) === '*' ? res('pop1', 'pop2') : res()));
    const out = await new Searcher(f.ts).search('t', { q: 'ανυπαρκτο', fallback: true });
    expect(out.response.found).toBe(0);
    expect(out.response.hits).toEqual([]);
    expect(out.response.fallback_hits?.map((h) => h.id)).toEqual(['pop1', 'pop2']);
  });

  it('recovers sequentially when legacy collection lacks both tags_folded and facet_attributes.*', async () => {
    const f = fake((s) => {
      if (String(s.query_by ?? '').includes('tags_folded')) {
        return { found: 0, hits: [], error: "Could not find a field named 'tags_folded' in the schema." };
      }
      if (String(s.facet_by ?? '').includes('facet_attributes.*')) {
        return { found: 0, hits: [], error: 'Could not find a facet field for `facet_attributes.*` in the schema.' };
      }
      return { found: 2, hits: [hit('p1'), hit('p2')], facet_counts: [{ field_name: 'in_stock', counts: [{ value: 'true', count: 2 }] }] };
    });
    const out = await new Searcher(f.ts).search('t', { q: 'katsa', facets: true });
    expect(out.response.found).toBe(2);
    expect(out.response.facets).toEqual([{ field: 'in_stock', counts: [{ value: 'true', count: 2 }] }]);
  });

  it('Typesense client retries transient 503 on multiSearch but never retries 404', async () => {
    let n = 0;
    const ts = new Typesense({ url: 'http://ts', apiKey: 'k', retries: 2 }, async () => {
      n++;
      if (n === 1) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });
    await expect(ts.multiSearch([])).resolves.toEqual({ results: [] });
    expect(n).toBe(2);

    let m = 0;
    const ts404 = new Typesense({ url: 'http://ts', apiKey: 'k', retries: 2 }, async () => {
      m++;
      return new Response('not found', { status: 404 });
    });
    await expect(ts404.patchDoc('c', '1', {})).rejects.toBeInstanceOf(TypesenseError);
    expect(m).toBe(1);
  });

  it('serves self-hosted plugin manifest and zip from pluginDir', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'eureka-plg-'));
    try {
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: '0.2.1', package: 'https://app.eureka-search.top/plugin/eureka-search-wp.zip' }));
      writeFileSync(join(dir, 'eureka-search-wp.zip'), 'PK-fake-zip');
      const app = buildApp({ ts: fake(() => res()).ts as unknown as Typesense, tenants: new TenantRegistry([]), pluginDir: dir });
      const m = await app.inject('/plugin/manifest.json');
      expect(m.statusCode).toBe(200);
      expect(m.json().version).toBe('0.2.1');
      const z = await app.inject('/plugin/eureka-search-wp.zip');
      expect(z.statusCode).toBe(200);
      expect(z.headers['content-type']).toBe('application/zip');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sort=popular includes popularity_score and orders merged hits by popularity_score desc', async () => {
    const f = fake(() => ({
      found: 3,
      hits: [
        hit('low', { popularity_score: 0.5 }),
        hit('top', { popularity_score: 5.2 }),
        hit('mid', { popularity_score: 2.1 }),
      ],
    }));
    const out = await new Searcher(f.ts).search('t', { q: 'κρεμα', sort: 'popular' });
    expect(String(f.calls[0]![0]!.include_fields)).toContain('popularity_score');
    expect(out.response.hits.map((h) => h.id)).toEqual(['top', 'mid', 'low']);
  });

  it('validateFilter rejects unbalanced parentheses and unclosed backticks while allowing balanced groups', () => {
    expect(validateFilter('(in_stock:=true && price:<50)')).toBeTruthy();
    expect(validateFilter('facet_brand:[`Brand (Pro)`] && in_stock:=true')).toBeTruthy();
    expect(() => validateFilter('in_stock:=true) || (in_stock:=true')).toThrow(SearchError);
    expect(() => validateFilter('(in_stock:=true')).toThrow(SearchError);
    expect(() => validateFilter('facet_brand:[`unclosed')).toThrow(SearchError);
  });

  it('Typesense.deleteDocs chunks large id arrays into URL-safe batches and sums deleted counts', async () => {
    const urls: string[] = [];
    const ts = new Typesense({ url: 'http://ts', apiKey: 'k' }, async (u) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ num_deleted: 100 }), { status: 200 });
    });
    const ids = Array.from({ length: 350 }, (_, i) => `${i + 1}:en_US`);
    const deleted = await ts.deleteDocs('store_t_products', ids);
    expect(urls).toHaveLength(3);
    expect(deleted).toBe(300);
    for (const u of urls) expect(u.length).toBeLessThan(4000);
  });

  it('adds code_infix for >=4-char code fragments (430862 and milwaukee 430862 -> 4932430862) and skips plain words/short numbers', async () => {
    const chCode = buildChannels('t', analyze('430862', 'query'));
    const infixSingle = chCode.find((c) => c.name === 'code_infix');
    expect(infixSingle?.search.infix).toBe('always,always');
    expect(infixSingle?.search.query_by).toBe('sku,title_folded');
    expect(infixSingle?.search.num_typos).toBe(0);

    expect(buildChannels('t', analyze('κατσαβίδι', 'query')).find((c) => c.name === 'code_infix')).toBeUndefined();
    expect(buildChannels('t', analyze('100', 'query')).find((c) => c.name === 'code_infix')).toBeUndefined();

    // Multi-word brand + code suffix (`milwaukee 430862`) queries infix on code token and filters by brand/title
    const fMulti = fake((s) => {
      if (s.infix === 'always,always' && s.q === '430862') {
        return {
          found: 2,
          hits: [
            hit('1', { display_title: 'MILWAUKEE 4932430862 Μύτη PZ1x90', display_brand: 'MILWAUKEE' }),
            hit('2', { display_title: 'BOSCH 2608430862 Δίσκος', display_brand: 'BOSCH' }),
          ],
        };
      }
      return res();
    });
    const outMulti = await new Searcher(fMulti.ts).search('t', { q: 'milwaukee 430862' });
    expect(outMulti.response.found).toBe(1);
    expect(outMulti.response.hits.map((h) => h.id)).toEqual(['1']);

    // Graceful degradation on legacy collection without infix enabled
    const f = fake((s) => {
      if (s.infix) return { found: 0, hits: [], error: 'Could not find `title_folded` in the infix index.' };
      return res('p1');
    });
    const out = await new Searcher(f.ts).search('t', { q: '430862' });
    expect(out.response.found).toBe(1);
  });

  it('non-barcode numeric code (12043) merges SKU hit and title model hit without short-circuiting', async () => {
    const f = fake((s) => {
      if (s.query_by === 'identifiers,sku') return { found: 1, hits: [hit('sku_hit', { sku: '12043', display_title: 'TACTIX 410953' })] };
      if (String(s.query_by).startsWith('title_folded')) return { found: 1, hits: [hit('title_hit', { sku: '99999', display_title: 'PROF 12043 Lighter' })] };
      return res();
    });
    const out = await new Searcher(f.ts).search('t', { q: '12043' });
    expect(out.response.hits.map((h) => h.id)).toEqual(['sku_hit', 'title_hit']);
    // Exact channel for code queries must disable typos (no 12044/12049 noise)
    const exactReq = f.calls[0]!.find((s) => String(s.query_by).startsWith('title_folded'));
    expect(exactReq?.num_typos).toBe(0);
  });

  it('matches Greek compound words via word_infix (μαστος -> σωληνομαστος, μαστος 1/2) while ranking exact matches first', async () => {
    const chWord = buildChannels('t', analyze('μαστος', 'query'));
    const wi = chWord.find((c) => c.name === 'word_infix');
    expect(wi?.search.infix).toBe('always');
    expect(wi?.search.query_by).toBe('title_folded');
    expect(wi?.search.num_typos).toBe(0);
    expect(wi?.search.prefix).toBe(false);
    // Short 3-letter words skip word_infix to avoid substring noise
    expect(buildChannels('t', analyze('σετ', 'query')).find((c) => c.name === 'word_infix')).toBeUndefined();

    // Exact match ranks ahead of compound word match
    const fSingle = fake((s) => {
      if (s.infix === 'always') {
        return {
          found: 2,
          hits: [
            hit('compound', { display_title: 'INOX 304 Σωληνομαστός 1/2"' }),
            hit('exact', { display_title: 'Μαστός 1/2"' }),
          ],
        };
      }
      return { found: 1, hits: [hit('exact', { display_title: 'Μαστός 1/2"' })] };
    });
    const outSingle = await new Searcher(fSingle.ts).search('t', { q: 'μαστος' });
    expect(outSingle.response.hits.map((h) => h.id)).toEqual(['exact', 'compound']);

    // Multi-word compound query (`μαστος 1/2`) matches only matching dimension, not `1" - 15cm`
    const fMulti = fake((s) => {
      if (s.infix === 'always' && s.q === 'μαστοσ') {
        return {
          found: 2,
          hits: [
            hit('half', { display_title: 'INOX 304 Σωληνομαστός 1/2" -10cm' }),
            hit('one', { display_title: 'INOX 304 Σωληνομαστός 1" - 15cm' }),
          ],
        };
      }
      return res();
    });
    const outMulti = await new Searcher(fMulti.ts).search('t', { q: 'μαστος 1/2' });
    expect(outMulti.response.found).toBe(1);
    expect(outMulti.response.hits.map((h) => h.id)).toEqual(['half']);
  });
});
