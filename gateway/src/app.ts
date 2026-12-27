import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { registerAdminRoutes } from './admin.js';
import type { AnalyticsStore, EventType } from './analytics.js';
import { buildProductDoc, buildStockPatch, type IngestProduct } from './document.js';
import { Metrics } from './metrics.js';
import { RateLimiter } from './ratelimit.js';
import { mergeRules } from './rules.js';
import { SearchError, Searcher, type SortKey } from './search.js';
import { bearer, type Tenant, TenantRegistry } from './tenants.js';
import type { Typesense } from './typesense/client.js';
import { TypesenseError } from './typesense/client.js';
import { abortReindex, finishReindex, replaceTaxonomies, startReindex } from './typesense/reindex.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';
import { analyze } from './text/pipeline.js';

export interface AppDeps {
  ts: Typesense;
  tenants: TenantRegistry;
  analytics?: AnalyticsStore;
  metrics?: Metrics;
  adminKey?: string;
  trustProxy?: boolean | string | string[];
  searchPerMinutePerIp?: number;
  searchPerMinutePerTenant?: number;
  eventsPerMinutePerIp?: number;
  adminPerMinutePerIp?: number;
  reloadTenants?: () => Promise<{ count: number; added: string[] }>;
  runBackup?: () => Promise<{ snapshot: string; dbBackup: string | null; prunedSnapshots?: number; prunedDbs?: number; offboxSynced?: boolean }>;
  pluginDir?: string;
}

function resolveTrustProxy(v?: boolean | string | string[]): boolean | string | string[] {
  if (v !== undefined) return v;
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return 'loopback, linklocal, uniquelocal';
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ trustProxy: resolveTrustProxy(deps.trustProxy), bodyLimit: 8 * 1024 * 1024, logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.query.key', 'req.url'] } });
  const searcher = new Searcher(deps.ts);
  const metrics = deps.metrics ?? new Metrics();
  const perIp = new RateLimiter(deps.searchPerMinutePerIp ?? 120, 30);
  const perTenant = new RateLimiter(deps.searchPerMinutePerTenant ?? 6000, 600);
  const eventsPerIp = new RateLimiter(deps.eventsPerMinutePerIp ?? 90, 20);

  // ---- helpers ----
  const publicTenant = (
    req: FastifyRequest,
    reply: FastifyReply,
    keyOverride?: string,
    limiter: RateLimiter = perIp,
  ): Tenant | undefined => {
    const key = keyOverride ?? (req.query as Record<string, string | undefined>).key;
    const t = deps.tenants.byPublicToken(key);
    if (!t) return void reply.code(401).send({ error: 'invalid key' });
    const origin = req.headers.origin;
    if (origin && !t.origins.includes(origin)) return void reply.code(403).send({ error: 'origin not allowed' });
    if (origin) reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
    if (!limiter.take(`${t.id}|${req.ip}`) || !perTenant.take(t.id)) {
      metrics.inc('eureka_rate_limited_total');
      reply.header('Retry-After', '5').code(429).send({ error: 'rate limited' });
      return undefined;
    }
    return t;
  };
  const adminTenant = (req: FastifyRequest, reply: FastifyReply): Tenant | undefined => {
    const t = deps.tenants.byIngestKey(bearer(req.headers.authorization));
    if (!t) reply.code(401).send({ error: 'invalid ingest key' });
    return t;
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof SearchError) return reply.code(err.statusCode).send({ error: err.message });
    // missing doc on PATCH: plugin falls back to a full upsert
    if (err instanceof TypesenseError && err.status === 404) return reply.code(404).send({ error: 'not found' });
    if (typeof (err as { statusCode?: unknown }).statusCode === 'number' && (err as { statusCode: number }).statusCode < 500) {
      return reply.code((err as { statusCode: number }).statusCode).send({ error: (err as Error).message });
    }
    metrics.inc('eureka_upstream_errors_total');
    app.log.error(err);
    reply.code(502).send({ error: 'upstream error' });
  });

  // ---- routes ----
  app.get('/healthz', async (_req, reply) => {
    try {
      await deps.ts.health();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  // Self-hosted WordPress plugin update manifest & zip (strictly allowlisted filenames)
  const pluginDir = deps.pluginDir ?? process.env.PLUGIN_DIR ?? '';
  app.get('/plugin/manifest.json', async (_req, reply) => {
    const file = pluginDir ? join(pluginDir, 'manifest.json') : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'not found' });
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Cache-Control', 'public, max-age=300')
      .send(readFileSync(file));
  });
  app.get('/plugin/eureka-search-wp.zip', async (_req, reply) => {
    const file = pluginDir ? join(pluginDir, 'eureka-search-wp.zip') : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'not found' });
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', 'attachment; filename="eureka-search-wp.zip"')
      .header('Cache-Control', 'public, max-age=300')
      .send(readFileSync(file));
  });

  // CORS preflight for the public search endpoint (GET with no custom headers needs none; kept for robustness)
  app.options('/v1/search', async (req, reply) => {
    const origin = req.headers.origin;
    const ok = origin && deps.tenants.all().some((t) => t.origins.includes(origin));
    if (!ok) return reply.code(403).send();
    return reply.header('Access-Control-Allow-Origin', origin).header('Access-Control-Allow-Methods', 'GET').header('Vary', 'Origin').code(204).send();
  });

  type SearchQuery = { q?: string; page?: string; per_page?: string; filter_by?: string; sort?: string; lang?: string; taxonomies?: string; facets?: string; fallback?: string };
  const params = (q: SearchQuery) => ({
    q: q.q ?? '',
    page: q.page ? Number(q.page) : undefined,
    perPage: q.per_page !== undefined ? Number(q.per_page) : undefined,
    filterBy: q.filter_by,
    sort: q.sort as SortKey | undefined,
    lang: q.lang,
    taxonomies: q.taxonomies === '1',
    facets: q.facets === '1',
    fallback: q.fallback === '1',
  });

  app.get('/v1/search', async (req, reply) => {
    const t = publicTenant(req, reply);
    if (!t) return reply;
    const sp = params(req.query as SearchQuery);
    const rules = mergeRules(
      { synonyms: t.synonyms, redirects: t.redirects, pins: t.pins, hides: t.hides, boosts: t.boosts },
      deps.analytics?.tenantRules(t.id),
    );
    let popularQueries: string[] | undefined;
    if (!sp.q.trim()) {
      const livePopular = deps.analytics?.popularQueries(t.id);
      popularQueries = livePopular?.length ? livePopular : t.popularQueries;
    } else {
      const cachedPopular = deps.analytics?.cachedPopularQueries(t.id);
      popularQueries = cachedPopular?.length ? cachedPopular : t.popularQueries;
    }
    const { response } = await searcher.search(t.id, { ...sp, popularQueries, rules });
    metrics.inc('eureka_search_requests_total');
    metrics.observeSearchMs(response.took_ms);
    if (sp.q.trim() && response.found === 0 && !response.redirect) {
      metrics.inc('eureka_search_zero_results_total');
    }
    return reply.header('Cache-Control', 'public, max-age=30').send(response);
  });

  app.options('/v1/events', async (req, reply) => {
    const origin = req.headers.origin;
    const ok = origin && deps.tenants.all().some((t) => t.origins.includes(origin));
    if (!ok) return reply.code(403).send();
    return reply
      .header('Access-Control-Allow-Origin', origin)
      .header('Access-Control-Allow-Methods', 'POST')
      .header('Access-Control-Allow-Headers', 'Content-Type')
      .header('Vary', 'Origin')
      .code(204)
      .send();
  });

  const EVENT_TYPES = new Set<EventType>(['search', 'click', 'zero_result', 'reformulation']);
  app.post('/v1/events', async (req, reply) => {
    let body: Record<string, unknown> = {};
    if (typeof req.body === 'string') {
      try {
        body = JSON.parse(req.body) as Record<string, unknown>;
      } catch {
        return reply.code(400).send({ error: 'invalid json' });
      }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body as Record<string, unknown>;
    }
    const keyOverride = typeof body.key === 'string' ? body.key : undefined;
    const t = publicTenant(req, reply, keyOverride, eventsPerIp);
    if (!t) return reply;

    const type = body.type as EventType;
    const q = typeof body.q === 'string' ? body.q.trim() : '';
    if (!EVENT_TYPES.has(type) || !q || q.length > 200) {
      return reply.code(400).send({ error: 'valid type and q required' });
    }
    const recorded = deps.analytics?.recordEvent(
      t.id,
      {
        type,
        q,
        found: typeof body.found === 'number' && Number.isFinite(body.found) ? body.found : undefined,
        native_found: typeof body.native_found === 'number' && Number.isFinite(body.native_found) ? body.native_found : undefined,
        product_id: typeof body.product_id === 'string' || typeof body.product_id === 'number' ? String(body.product_id) : undefined,
        position: typeof body.position === 'number' && Number.isFinite(body.position) ? body.position : undefined,
        prev_query: typeof body.prev_query === 'string' ? body.prev_query : undefined,
        token: typeof body.token === 'string' ? body.token : undefined,
      },
      t.sensitivePatterns,
    );
    if (recorded === false) metrics.inc('eureka_events_deduped_total');
    else metrics.inc('eureka_events_ingested_total');
    return reply.code(202).send({ ok: true });
  });

  app.get('/v1/explain', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const rules = mergeRules(
      { synonyms: t.synonyms, redirects: t.redirects, pins: t.pins, hides: t.hides, boosts: t.boosts },
      deps.analytics?.tenantRules(t.id),
    );
    const out = await searcher.search(t.id, { ...params(req.query as SearchQuery), popularQueries: t.popularQueries, rules }, true);
    return out;
  });

  // ---- ingest (server-to-server) ----
  app.post('/v1/ingest', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { products, collection } = req.body as { products?: IngestProduct[]; collection?: string };
    if (!Array.isArray(products)) return reply.code(400).send({ error: 'products[] required' });
    // `collection` targets a reindex build; otherwise the live alias
    const target = collection ?? productsAlias(t.id);
    if (collection && !collection.startsWith(`${productsAlias(t.id)}_`)) return reply.code(403).send({ error: 'collection not allowed' });
    const n = await deps.ts.importDocs(target, products.map(buildProductDoc));
    metrics.inc('eureka_ingest_docs_total', n);
    return { imported: n };
  });

  app.patch('/v1/products/:id', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    await deps.ts.patchDoc(productsAlias(t.id), (req.params as { id: string }).id, buildStockPatch(req.body as IngestProduct));
    return { ok: true };
  });

  app.delete('/v1/products/:id', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    await deps.ts.deleteDoc(productsAlias(t.id), (req.params as { id: string }).id);
    return { ok: true };
  });

  // batch delete (queue drains, reconciler orphans)
  app.post('/v1/products/delete', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { ids } = (req.body ?? {}) as { ids?: Array<string | number> };
    if (!Array.isArray(ids) || ids.length > 1000) return reply.code(400).send({ error: 'ids[] (max 1000) required' });
    return { deleted: await deps.ts.deleteDocs(productsAlias(t.id), ids.map(String)) };
  });

  // indexed ids for nightly reconciliation
  app.get('/v1/products/ids', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    return { ids: await deps.ts.exportIds(productsAlias(t.id)) };
  });

  app.post('/v1/taxonomies', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { items, replace } = req.body as { replace?: boolean; items?: Array<{ id: string; type: 'category' | 'brand'; name: string; url: string; image_url?: string; product_count: number; lang?: string }> };
    if (!Array.isArray(items)) return reply.code(400).send({ error: 'items[] required' });
    const docs = items.map((i) => {
      const a = analyze(i.name, 'index');
      return {
        id: i.lang ? `${i.type}:${i.id}:${i.lang}` : `${i.type}:${i.id}`,
        type: i.type,
        ...(i.lang && { lang: i.lang }),
        name_folded: a.folded, name_stemmed: a.stemmed, name_greeklish: a.greeklish,
        display_name: i.name, url: i.url, product_count: i.product_count, ...(i.image_url && { image_url: i.image_url }),
      };
    });
    if (replace) return { imported: await replaceTaxonomies(deps.ts, t.id, docs), replaced: true };
    return { imported: await deps.ts.importDocs(taxonomiesAlias(t.id), docs) };
  });

  // ---- reindex (atomic alias swap) ----
  app.post('/v1/reindex/start', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    return { collection: await startReindex(deps.ts, t.id) };
  });
  app.post('/v1/reindex/finish', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { collection, expected } = req.body as { collection: string; expected: number };
    try {
      return await finishReindex(deps.ts, t.id, collection, expected);
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
  });
  app.post('/v1/reindex/abort', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { collection } = req.body as { collection: string };
    if (!collection?.startsWith(`${productsAlias(t.id)}_`)) return reply.code(403).send({ error: 'collection not allowed' });
    await abortReindex(deps.ts, collection);
    return { ok: true };
  });

  registerAdminRoutes(app, {
    ts: deps.ts,
    tenants: deps.tenants,
    analytics: deps.analytics,
    metrics,
    adminKey: deps.adminKey,
    searcher,
    adminPerMinutePerIp: deps.adminPerMinutePerIp,
    reloadTenants: deps.reloadTenants,
    runBackup: deps.runBackup,
  });

  return app;
}
