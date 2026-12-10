import { describe, expect, it } from 'vitest';
import { AnalyticsStore } from '../src/analytics.js';
import { buildApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TenantRegistry } from '../src/tenants.js';
import type { SearchHit, SearchResult, Typesense } from '../src/typesense/client.js';

const hit = (id: string, extra: Record<string, unknown> = {}): SearchHit => ({
  document: { id, display_title: id, in_stock: true, ...extra },
  text_match: 1,
});
const res = (...ids: string[]): SearchResult => ({ found: ids.length, hits: ids.map((i) => hit(i)) });

function makeEnv() {
  const db = openDb(':memory:');
  const analytics = new AnalyticsStore(db);
  const tenants = new TenantRegistry([
    {
      id: 'pharm',
      publicToken: 'pub_pharm',
      ingestKey: 'ing_pharm',
      origins: ['https://pharm.gr'],
      active: true,
      sensitivePatterns: ['hiv', 'αφροδισια'],
    },
    {
      id: 'sport',
      publicToken: 'pub_sport',
      ingestKey: 'ing_sport',
      origins: ['https://sport.gr'],
      active: true,
    },
  ]);

  const ts = {
    health: async () => ({ ok: true }),
    aliasTarget: async (a: string) => `${a}_1`,
    collectionCount: async () => 42,
    multiSearch: async (searches: Array<Record<string, unknown>>) => ({
      results: searches.map((s) => {
        if (String(s.filter_by ?? '').includes('id:[')) {
          return { found: 1, hits: [hit('p99')] };
        }
        return res('p1', 'p2');
      }),
    }),
  } as unknown as Typesense;

  const app = buildApp({ ts, tenants, analytics, adminKey: 'adm_agency' });
  return { db, analytics, app };
}

describe('GDPR analytics schema & store', () => {
  it('search_events schema has zero PII columns', () => {
    const { db } = makeEnv();
    const cols = (db.prepare('PRAGMA table_info(search_events)').all() as Array<{ name: string }>).map((c) => c.name);
    for (const forbidden of ['ip', 'user_id', 'cookie', 'session_id', 'order_id', 'user_agent', 'token']) {
      expect(cols).not.toContain(forbidden);
    }
  });

  it('denylist increments daily_stats without storing raw query text', () => {
    const { db, analytics } = makeEnv();
    const now = 1796920000;
    analytics.recordEvent('pharm', { type: 'search', q: 'HIV test kit', found: 3 }, ['hiv'], now);
    analytics.recordEvent('pharm', { type: 'search', q: 'Αντηλιακή', found: 5 }, ['hiv'], now);

    const rows = db.prepare('SELECT query_norm FROM search_events WHERE tenant_id = ?').all('pharm') as Array<{ query_norm: string }>;
    expect(rows.map((r) => r.query_norm)).toEqual(['αντηλιακη']);

    const sum = analytics.summary('pharm', 30, now);
    expect(sum.totals.searches).toBe(2);
    expect(sum.top_queries.map((q) => q.query)).toEqual(['αντηλιακη']);
  });

  it('detects reformulation via ephemeral token within 120s without persisting token', () => {
    const { analytics } = makeEnv();
    const t0 = 1796920000;
    analytics.recordEvent('pharm', { type: 'search', q: 'αντηλιακο σπρει', found: 0, token: 'ephem1' }, undefined, t0);
    analytics.recordEvent('pharm', { type: 'search', q: 'αντηλιακο spray', found: 4, token: 'ephem1' }, undefined, t0 + 30);

    const sum = analytics.summary('pharm', 30, t0 + 30);
    expect(sum.totals.reformulations).toBe(1);
    expect(sum.top_reformulations).toEqual([{ prev_query: 'αντηλιακο σπρει', next_query: 'αντηλιακο spray', count: 1 }]);
  });

  it('purges expired raw search_events after 90 days while keeping daily_stats', () => {
    const { analytics } = makeEnv();
    const oldTs = 1700000000;
    const nowTs = oldTs + 95 * 86400;
    analytics.recordEvent('pharm', { type: 'search', q: 'κρεμα', found: 2 }, undefined, oldTs);
    analytics.recordEvent('pharm', { type: 'search', q: 'σαμπουαν', found: 4 }, undefined, nowTs);

    const purged = analytics.purgeExpired(90, nowTs);
    expect(purged.deleted).toBe(1);

    const sum = analytics.summary('pharm', 365, nowTs);
    expect(sum.totals.searches).toBe(2);
    expect(sum.top_queries.map((q) => q.query)).toEqual(['σαμπουαν']);
  });
});

describe('Events, Admin API & Embedded Dashboard', () => {
  it('POST /v1/events accepts JSON & text/plain sendBeacon, validates token & Origin', async () => {
    const { app } = makeEnv();
    const bad = await app.inject({ method: 'POST', url: '/v1/events', payload: { type: 'search', q: 'x' } });
    expect(bad.statusCode).toBe(401);

    const badOrigin = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { origin: 'https://evil.gr', 'content-type': 'text/plain' },
      payload: JSON.stringify({ key: 'pub_pharm', type: 'search', q: 'κρεμα', found: 2 }),
    });
    expect(badOrigin.statusCode).toBe(403);

    const beacon = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { origin: 'https://pharm.gr', 'content-type': 'text/plain' },
      payload: JSON.stringify({ key: 'pub_pharm', type: 'search', q: 'κρέμα', found: 3, token: 't1' }),
    });
    expect(beacon.statusCode).toBe(202);

    const click = await app.inject({
      method: 'POST',
      url: '/v1/events?key=pub_pharm',
      headers: { origin: 'https://pharm.gr' },
      payload: { type: 'click', q: 'κρέμα', product_id: '10', position: 2, token: 't1' },
    });
    expect(click.statusCode).toBe(202);
  });

  it('enforces admin auth scopes, CRUD rules take effect immediately in /v1/search, serves /admin HTML', async () => {
    const { app } = makeEnv();

    expect((await app.inject('/v1/admin/tenants')).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/admin/tenants/sport/analytics', headers: { authorization: 'Bearer ing_pharm' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/purge', headers: { authorization: 'Bearer ing_pharm' }, payload: {} })).statusCode).toBe(403);

    // Agency key sees all tenants
    const list = await app.inject({ url: '/v1/admin/tenants', headers: { authorization: 'Bearer adm_agency' } });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((t: { id: string }) => t.id)).toEqual(['pharm', 'sport']);

    // Add 1-click synonym + pin rule dynamically
    const synRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants/pharm/rules',
      headers: { authorization: 'Bearer adm_agency' },
      payload: { kind: 'synonym', payload: { type: 'one_way', from: 'γυαλια', to: ['φακοι'] } },
    });
    expect(synRes.statusCode).toBe(201);

    const pinRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants/pharm/rules',
      headers: { authorization: 'Bearer ing_pharm' },
      payload: { kind: 'pin', payload: { query: 'γυαλια', productIds: ['p99'] } },
    });
    expect(pinRes.statusCode).toBe(201);
    const pinId = pinRes.json().id;

    // Search immediately applies both dynamic synonym & pin
    const s = await app.inject('/v1/search?q=γυαλια&key=pub_pharm');
    expect(s.statusCode).toBe(200);
    expect(s.json().hits[0].id).toBe('p99');

    // Delete pin rule
    const del = await app.inject({
      method: 'DELETE',
      url: `/v1/admin/tenants/pharm/rules/${pinId}`,
      headers: { authorization: 'Bearer ing_pharm' },
    });
    expect(del.statusCode).toBe(200);

    // Agency purge
    const purge = await app.inject({ method: 'POST', url: '/v1/admin/purge', headers: { authorization: 'Bearer adm_agency' }, payload: { days: 90 } });
    expect(purge.statusCode).toBe(200);

    // Embedded dashboard HTML
    const html = await app.inject('/admin');
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.body).toContain('Eureka Search Admin');
  });
});
