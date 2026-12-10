import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { buildProductDoc } from '../src/document.js';
import { SearchError, Searcher, buildChannels, buildIdentifierSearch, guardQuery, mergeChannels, validateFilter } from '../src/search.js';
import { TenantRegistry } from '../src/tenants.js';
import type { SearchHit, SearchResult, Typesense } from '../src/typesense/client.js';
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
    expect(ch.map((c) => c.name)).toEqual(['exact', 'stemmed', 'greeklish']);
    expect(ch[1]!.search.q).toBe('αντηλιακ');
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
    expect(out.response.found).toBe(3);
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
