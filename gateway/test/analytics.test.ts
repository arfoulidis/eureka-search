import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsStore, isSafeRedirectUrl, isSensitive } from '../src/analytics.js';
import { buildApp } from '../src/app.js';
import { pruneBackups } from '../src/backup.js';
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
      dashboardKey: 'dsh_pharm',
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

  const app = buildApp({
    ts,
    tenants,
    analytics,
    adminKey: 'adm_agency',
    reloadTenants: async () => ({ count: tenants.all().length, added: [] }),
    runBackup: async () => ({ snapshot: '/snapshots/ts-now', dbBackup: '/backups/eureka-now.db' }),
  });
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

    // Embedded dashboard HTML + security headers
    const html = await app.inject('/admin');
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.headers['x-frame-options']).toBe('DENY');
    expect(html.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(html.headers['cache-control']).toBe('no-store');
    expect(html.body).toContain('Eureka Search Admin');

    // Redirect URL validation blocks XSS & foreign origins, allows relative and own origin
    for (const badUrl of ['javascript:alert(1)', '//evil.gr/phish', 'https://evil.gr/x', 'data:text/html,hi']) {
      const bad = await app.inject({
        method: 'POST',
        url: '/v1/admin/tenants/pharm/rules',
        headers: { authorization: 'Bearer ing_pharm' },
        payload: { kind: 'redirect', payload: { match: ['test'], url: badUrl } },
      });
      expect(bad.statusCode, badUrl).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/admin/tenants/pharm/rules',
          headers: { authorization: 'Bearer ing_pharm' },
          payload: { kind: 'redirect', payload: { match: ['shipping'], url: '/shipping-info' } },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/admin/tenants/pharm/rules',
          headers: { authorization: 'Bearer ing_pharm' },
          payload: { kind: 'redirect', payload: { match: ['offers'], url: 'https://pharm.gr/offers' } },
        })
      ).statusCode,
    ).toBe(201);

    // Agency reload & backup endpoints
    expect((await app.inject({ method: 'POST', url: '/v1/admin/reload', headers: { authorization: 'Bearer ing_pharm' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/reload', headers: { authorization: 'Bearer adm_agency' } })).json()).toEqual({ count: 2, added: [] });
    expect((await app.inject({ method: 'POST', url: '/v1/admin/backup', headers: { authorization: 'Bearer adm_agency' } })).statusCode).toBe(200);
  });

  it('skips popularQueries SQL on non-empty search, guards ReDoS patterns, and backs up SQLite', async () => {
    const { analytics, app } = makeEnv();
    const popSpy = vi.spyOn(analytics, 'popularQueries');
    await app.inject('/v1/search?q=κρεμα&key=pub_pharm');
    expect(popSpy).not.toHaveBeenCalled();
    await app.inject('/v1/search?q=&key=pub_pharm');
    expect(popSpy).toHaveBeenCalledTimes(1);

    // ReDoS nested quantifier rejected safely
    expect(isSensitive('aaaaaaaaaaaaaaaaaaaaaaaaaaaa!', ['/(a+)+$/'])).toBe(false);
    expect(isSafeRedirectUrl('/ok')).toBe(true);
    expect(isSafeRedirectUrl('javascript:alert(1)')).toBe(false);

    // SQLite VACUUM INTO backup & snapshot pruning
    const dir = mkdtempSync(join(tmpdir(), 'eureka-bk-'));
    try {
      const dest = join(dir, 'snap.db');
      analytics.backupTo(dest);
      expect(existsSync(dest)).toBe(true);

      for (const d of ['ts-2026-12-01', 'ts-2026-12-02', 'ts-2026-12-03', 'ts-2026-12-04']) {
        mkdirSync(join(dir, d));
        writeFileSync(join(dir, d, 'meta'), 'ok');
      }
      expect(pruneBackups(dir, 'ts-', '', 2)).toBe(2);
      expect(existsSync(join(dir, 'ts-2026-12-01'))).toBe(false);
      expect(existsSync(join(dir, 'ts-2026-12-04'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces dashboardKey least-privilege, CSP nonce without unsafe-inline, dedup, shadow diff, CSV & metrics', async () => {
    const { analytics, app } = makeEnv();

    // dashboardKey accesses analytics, rules, products picker, CSV — NEVER ingest or agency ops
    expect((await app.inject({ url: '/v1/admin/tenants', headers: { authorization: 'Bearer dsh_pharm' } })).headers['x-eureka-role']).toBe('dashboard');
    expect((await app.inject({ url: '/v1/admin/tenants/pharm/analytics', headers: { authorization: 'Bearer dsh_pharm' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/admin/tenants/pharm/products?q=test', headers: { authorization: 'Bearer dsh_pharm' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/ingest', headers: { authorization: 'Bearer dsh_pharm' }, payload: { products: [] } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/admin/metrics', headers: { authorization: 'Bearer dsh_pharm' } })).statusCode).toBe(403);

    // Agency Prometheus metrics
    await app.inject('/v1/search?q=κρεμα&key=pub_pharm');
    const met = await app.inject({ url: '/v1/admin/metrics', headers: { authorization: 'Bearer adm_agency' } });
    expect(met.statusCode).toBe(200);
    expect(met.body).toContain('eureka_search_requests_total 1');
    expect(met.body).toContain('eureka_search_duration_ms_count 1');

    // Strict CSP nonce on /admin (zero unsafe-inline)
    const html = await app.inject('/admin');
    const csp = String(html.headers['content-security-policy']);
    expect(csp).not.toContain('unsafe-inline');
    const m = csp.match(/script-src 'nonce-([^']+)'/);
    expect(m).toBeTruthy();
    expect(html.body).toContain(`<script nonce="${m![1]}">`);
    expect(html.body).toContain(`<style nonce="${m![1]}">`);

    // Event dedup blocks spam from same token within window
    const t0 = 1796920000;
    expect(analytics.recordEvent('pharm', { type: 'search', q: 'spam', found: 5, token: 'tok1' }, undefined, t0)).toBe(true);
    expect(analytics.recordEvent('pharm', { type: 'search', q: 'spam', found: 5, token: 'tok1' }, undefined, t0 + 5)).toBe(false);

    // Shadow comparison + low-CTR + CSV formula neutralization
    for (let i = 0; i < 6; i++) {
      analytics.recordEvent('pharm', { type: 'search', q: '=cmd|calc', found: 3, native_found: 0, token: `u${i}` }, undefined, t0 + i);
    }
    const sum = analytics.summary('pharm', 30, t0 + 10);
    expect(sum.shadow_comparison).toMatchObject({ samples: 6, native_zero_rate: 1, eureka_zero_rate: 0, recovered_zero_queries: 6 });
    expect(sum.low_ctr_queries.some((q) => q.query === '=cmd|calc')).toBe(true);

    const csv = await app.inject({ url: '/v1/admin/tenants/pharm/analytics.csv?kind=top', headers: { authorization: 'Bearer dsh_pharm' } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain("'=cmd|calc");
  });
});
