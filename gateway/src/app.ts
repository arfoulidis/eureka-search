import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { buildProductDoc, buildStockPatch, type IngestProduct } from './document.js';
import { RateLimiter } from './ratelimit.js';
import { type MultiSearcher, SearchError, Searcher, type SortKey } from './search.js';
import { type Tenant, TenantRegistry } from './tenants.js';
import type { Typesense } from './typesense/client.js';
import { abortReindex, finishReindex, startReindex } from './typesense/reindex.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';
import { analyze } from './text/pipeline.js';

export interface AppDeps {
  ts: Typesense & MultiSearcher;
  tenants: TenantRegistry;
  searchPerMinutePerIp?: number;
  searchPerMinutePerTenant?: number;
}

const bearer = (req: FastifyRequest) => req.headers.authorization?.replace(/^Bearer\s+/i, '');

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ trustProxy: true, bodyLimit: 8 * 1024 * 1024, logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.query.key', 'req.url'] } });
  const searcher = new Searcher(deps.ts);
  const perIp = new RateLimiter(deps.searchPerMinutePerIp ?? 120, 30);
  const perTenant = new RateLimiter(deps.searchPerMinutePerTenant ?? 6000, 600);

  // ---- helpers ----
  const publicTenant = (req: FastifyRequest, reply: FastifyReply): Tenant | undefined => {
    const key = (req.query as Record<string, string | undefined>).key;
    const t = deps.tenants.byPublicToken(key);
    if (!t) return void reply.code(401).send({ error: 'invalid key' });
    const origin = req.headers.origin;
    if (origin && !t.origins.includes(origin)) return void reply.code(403).send({ error: 'origin not allowed' });
    if (origin) reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
    if (!perIp.take(`${t.id}|${req.ip}`) || !perTenant.take(t.id)) {
      reply.header('Retry-After', '5').code(429).send({ error: 'rate limited' });
      return undefined;
    }
    return t;
  };
  const adminTenant = (req: FastifyRequest, reply: FastifyReply): Tenant | undefined => {
    const t = deps.tenants.byIngestKey(bearer(req));
    if (!t) reply.code(401).send({ error: 'invalid ingest key' });
    return t;
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof SearchError) return reply.code(err.statusCode).send({ error: err.message });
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

  // CORS preflight for the public search endpoint (GET with no custom headers needs none; kept for robustness)
  app.options('/v1/search', async (req, reply) => {
    const origin = req.headers.origin;
    const ok = origin && deps.tenants.all().some((t) => t.origins.includes(origin));
    if (!ok) return reply.code(403).send();
    return reply.header('Access-Control-Allow-Origin', origin).header('Access-Control-Allow-Methods', 'GET').header('Vary', 'Origin').code(204).send();
  });

  type SearchQuery = { q?: string; page?: string; per_page?: string; filter_by?: string; sort?: string; taxonomies?: string };
  const params = (q: SearchQuery) => ({
    q: q.q ?? '',
    page: q.page ? Number(q.page) : undefined,
    perPage: q.per_page ? Number(q.per_page) : undefined,
    filterBy: q.filter_by,
    sort: q.sort as SortKey | undefined,
    taxonomies: q.taxonomies === '1',
  });

  app.get('/v1/search', async (req, reply) => {
    const t = publicTenant(req, reply);
    if (!t) return reply;
    const { response } = await searcher.search(t.id, { ...params(req.query as SearchQuery), rules: { synonyms: t.synonyms, redirects: t.redirects } });
    return reply.header('Cache-Control', 'public, max-age=30').send(response);
  });

  app.get('/v1/explain', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const out = await searcher.search(t.id, { ...params(req.query as SearchQuery), rules: { synonyms: t.synonyms, redirects: t.redirects } }, true);
    return out;
  });

  app.get('/v1/analyze', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { q = '', mode = 'query' } = req.query as { q?: string; mode?: string };
    return analyze(q, mode === 'index' ? 'index' : 'query');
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

  app.post('/v1/taxonomies', async (req, reply) => {
    const t = adminTenant(req, reply);
    if (!t) return reply;
    const { items } = req.body as { items?: Array<{ id: string; type: 'category' | 'brand'; name: string; url: string; image_url?: string; product_count: number }> };
    if (!Array.isArray(items)) return reply.code(400).send({ error: 'items[] required' });
    const docs = items.map((i) => {
      const a = analyze(i.name, 'index');
      return {
        id: `${i.type}:${i.id}`, type: i.type, name_folded: a.folded, name_stemmed: a.stemmed, name_greeklish: a.greeklish,
        display_name: i.name, url: i.url, product_count: i.product_count, ...(i.image_url && { image_url: i.image_url }),
      };
    });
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

  return app;
}
