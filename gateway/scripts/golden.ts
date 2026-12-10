import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const INGEST_KEY = process.env.INGEST_KEY ?? 'ing_dev_local_key';

interface GoldenQuery {
  category: string;
  q: string;
  filter_by?: string;
  top1?: string[];
  top3?: string[];
  exactIds?: string[];
  mustNotContain?: string[];
  expectZero?: boolean;
  expectRedirect?: string;
}

interface GoldenSuite {
  bars: Record<string, number>;
  queries: GoldenQuery[];
}

interface CatalogFile {
  products: unknown[];
  taxonomies: unknown[];
}

const authHeaders = { Authorization: `Bearer ${INGEST_KEY}` };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function seedCatalog(catalogPath: string) {
  const cat = JSON.parse(readFileSync(catalogPath, 'utf8')) as CatalogFile;
  const { collection } = await api<{ collection: string }>('/v1/reindex/start', { method: 'POST', headers: authHeaders });
  try {
    await api('/v1/ingest', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ collection, products: cat.products }),
    });
    await api('/v1/reindex/finish', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ collection, expected: cat.products.length }),
    });
  } catch (e) {
    await api('/v1/reindex/abort', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ collection }),
    }).catch(() => undefined);
    throw e;
  }
  if (cat.taxonomies?.length) {
    await api('/v1/taxonomies', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ items: cat.taxonomies }),
    });
  }
  return cat.products.length;
}

function evaluate(
  g: GoldenQuery,
  resp: { found: number; hits: Array<{ id: string; display_title?: string }>; redirect?: { url: string } },
): { ok: boolean; reason?: string } {
  const ids = resp.hits.map((h) => String(h.id));
  if (g.expectRedirect !== undefined) {
    return resp.redirect?.url === g.expectRedirect
      ? { ok: true }
      : { ok: false, reason: `expected redirect ${g.expectRedirect}, got ${JSON.stringify(resp.redirect)}` };
  }
  if (g.mustNotContain?.some((bad) => ids.includes(bad))) {
    return { ok: false, reason: `leaked forbidden id in [${ids.join(',')}]` };
  }
  if (g.expectZero) {
    return resp.found === 0 && ids.length === 0
      ? { ok: true }
      : { ok: false, reason: `expected 0 hits, got found=${resp.found} ids=[${ids.join(',')}]` };
  }
  if (g.exactIds !== undefined) {
    const got = [...ids].sort();
    const exp = [...g.exactIds].sort();
    const same = got.length === exp.length && got.every((v, i) => v === exp[i]);
    return same ? { ok: true } : { ok: false, reason: `expected exact [${exp.join(',')}], got [${got.join(',')}]` };
  }
  if (g.top1) {
    return ids[0] && g.top1.includes(ids[0])
      ? { ok: true }
      : { ok: false, reason: `expected top1 in [${g.top1.join(',')}], got [${ids.slice(0, 3).join(',')}]` };
  }
  if (g.top3) {
    const hit3 = ids.slice(0, 3).some((id) => g.top3!.includes(id));
    return hit3
      ? { ok: true }
      : { ok: false, reason: `expected top3 to intersect [${g.top3.join(',')}], got [${ids.slice(0, 3).join(',')}]` };
  }
  return { ok: true };
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))]!;
}

async function main() {
  const catalogPath = resolve(here, '../golden/catalog.json');
  const suitePath = resolve(here, '../golden/queries.json');
  const count = await seedCatalog(catalogPath);
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as GoldenSuite;

  const stats = new Map<string, { pass: number; total: number }>();
  const failures: Array<{ query: GoldenQuery; reason: string; explain: unknown }> = [];
  const tookMs: number[] = [];
  const wallMs: number[] = [];

  for (const g of suite.queries) {
    const u = new URL(`${BASE}/v1/explain`);
    u.searchParams.set('q', g.q);
    if (g.filter_by) u.searchParams.set('filter_by', g.filter_by);

    const t0 = performance.now();
    const body = await api<{
      response: { found: number; took_ms: number; hits: Array<{ id: string; display_title?: string }>; redirect?: { url: string } };
      explain: unknown;
    }>(u.pathname + u.search, { headers: { Authorization: `Bearer ${INGEST_KEY}` } });
    wallMs.push(Math.round((performance.now() - t0) * 100) / 100);
    tookMs.push(body.response.took_ms);

    const res = evaluate(g, body.response);
    const s = stats.get(g.category) ?? { pass: 0, total: 0 };
    s.total += 1;
    if (res.ok) s.pass += 1;
    else failures.push({ query: g, reason: res.reason ?? 'failed', explain: body.explain });
    stats.set(g.category, s);
  }

  console.log(`Seeded ${count} products. Ran ${suite.queries.length} golden queries against ${BASE}.\n`);
  console.log('Category                  Pass   Total   Rate    Bar     Status');
  console.log('---------------------------------------------------------------');
  let allMet = true;
  for (const [cat, s] of stats) {
    const rate = s.pass / s.total;
    const bar = suite.bars[cat] ?? 1.0;
    const ok = rate >= bar;
    if (!ok) allMet = false;
    console.log(
      `${cat.padEnd(24)}  ${String(s.pass).padStart(4)}   ${String(s.total).padStart(5)}  ${(rate * 100).toFixed(0).padStart(4)}%  ${(bar * 100).toFixed(0).padStart(4)}%   ${ok ? 'PASS' : 'FAIL'}`,
    );
  }
  console.log(`\nGateway took_ms: p50=${pct(tookMs, 50)}ms p95=${pct(tookMs, 95)}ms | HTTP wall: p50=${pct(wallMs, 50)}ms p95=${pct(wallMs, 95)}ms`);

  if (failures.length) {
    console.log(`\nFailures (${failures.length}):`);
    for (const f of failures) {
      const ex = f.explain as { analysis?: { folded?: string; stemmed?: string; greeklish?: string }; matched_synonyms?: string[]; channels?: Array<{ name: string; found: number; hits: Array<{ id: string; title?: string }> }> };
      console.log(`- [${f.query.category}] q=${JSON.stringify(f.query.q)} ${f.query.filter_by ?? ''}`);
      console.log(`  reason: ${f.reason}`);
      console.log(`  analysis: folded=${ex.analysis?.folded} stemmed=${ex.analysis?.stemmed} greeklish=${ex.analysis?.greeklish} syn=${JSON.stringify(ex.matched_synonyms ?? [])}`);
      for (const c of ex.channels ?? []) {
        console.log(`  ch ${c.name}: found=${c.found} top=${c.hits.slice(0, 3).map((h) => `${h.id}:${h.title}`).join(' | ')}`);
      }
    }
  }

  if (!allMet) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
