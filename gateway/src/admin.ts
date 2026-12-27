import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AnalyticsStore, RuleKind } from './analytics.js';
import { dashboardHtml } from './dashboard.js';
import type { Metrics } from './metrics.js';
import { RateLimiter } from './ratelimit.js';
import { mergeRules } from './rules.js';
import type { Searcher, SortKey } from './search.js';
import { bearer, same, type Tenant, type TenantRegistry } from './tenants.js';
import type { Typesense } from './typesense/client.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';

export interface AdminDeps {
  ts: Typesense;
  tenants: TenantRegistry;
  analytics?: AnalyticsStore;
  metrics?: Metrics;
  adminKey?: string;
  searcher: Searcher;
  adminPerMinutePerIp?: number;
  reloadTenants?: () => Promise<{ count: number; added: string[] }>;
  runBackup?: () => Promise<{ snapshot: string; dbBackup: string | null; prunedSnapshots?: number; prunedDbs?: number; offboxSynced?: boolean }>;
}

type Actor =
  | { role: 'agency'; tenantId: null }
  | { role: 'tenant'; tenantId: string }
  | { role: 'dashboard'; tenantId: string };

export function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): void {
  const adminKey = deps.adminKey ?? process.env.ADMIN_API_KEY ?? '';
  const adminPerIp = new RateLimiter(deps.adminPerMinutePerIp ?? 60, Math.min(20, deps.adminPerMinutePerIp ?? 60));

  const authorize = (req: FastifyRequest, reply: FastifyReply): Actor | undefined => {
    if (!adminPerIp.take(req.ip)) {
      reply.header('Retry-After', '5').code(429).send({ error: 'rate limited' });
      return undefined;
    }
    const key = bearer(req.headers.authorization);
    if (!key) {
      reply.code(401).send({ error: 'missing admin key' });
      return undefined;
    }
    if (adminKey && same(key, adminKey)) {
      return { role: 'agency', tenantId: null };
    }
    const dashTenant = deps.tenants.byDashboardKey(key);
    if (dashTenant) {
      return { role: 'dashboard', tenantId: dashTenant.id };
    }
    const ingestTenant = deps.tenants.byIngestKey(key);
    if (ingestTenant) {
      return { role: 'tenant', tenantId: ingestTenant.id };
    }
    reply.code(401).send({ error: 'invalid key' });
    return undefined;
  };

  const resolveTenant = (actor: Actor, id: string, reply: FastifyReply): Tenant | undefined => {
    if (actor.role !== 'agency' && actor.tenantId !== id) {
      reply.code(403).send({ error: 'forbidden for tenant' });
      return undefined;
    }
    const t = deps.tenants.all().find((x) => x.id === id);
    if (!t) {
      reply.code(404).send({ error: 'tenant not found' });
      return undefined;
    }
    return t;
  };

  app.get('/admin', async (_req, reply) => {
    const nonce = randomBytes(16).toString('base64');
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' https: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
      )
      .header('X-Frame-Options', 'DENY')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(dashboardHtml(nonce));
  });

  app.get('/v1/admin/tenants', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    reply.header('X-Eureka-Role', actor.role);
    const list = actor.role === 'agency' ? deps.tenants.all() : deps.tenants.all().filter((t) => t.id === actor.tenantId);

    const out = await Promise.all(
      list.map(async (t) => {
        let productsCollection: string | null = null;
        let productsCount: number | null = null;
        let taxonomiesCount: number | null = null;
        let healthy = false;
        try {
          productsCollection = await deps.ts.aliasTarget(productsAlias(t.id));
          if (productsCollection) productsCount = await deps.ts.collectionCount(productsCollection);
          const taxCol = await deps.ts.aliasTarget(taxonomiesAlias(t.id));
          if (taxCol) taxonomiesCount = await deps.ts.collectionCount(taxCol);
          healthy = Boolean(productsCollection);
        } catch {
          healthy = false;
        }
        return {
          id: t.id,
          active: t.active,
          origins: t.origins,
          popularQueries: t.popularQueries ?? [],
          has_dashboard_key: Boolean(t.dashboardKey),
          products_collection: productsCollection,
          products_count: productsCount,
          taxonomies_count: taxonomiesCount,
          healthy,
        };
      }),
    );
    return out;
  });

  app.get('/v1/admin/tenants/:id/analytics', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    const days = Number((req.query as { days?: string }).days ?? 30);
    if (!deps.analytics) {
      return {
        days,
        totals: { searches: 0, zero_results: 0, zero_result_rate: 0, clicks: 0, ctr: 0, avg_click_position: null, reformulations: 0 },
        daily: [],
        top_queries: [],
        low_ctr_queries: [],
        zero_result_queries: [],
        top_reformulations: [],
        shadow_comparison: null,
      };
    }
    return deps.analytics.summary(t.id, Number.isFinite(days) ? days : 30);
  });

  app.get('/v1/admin/tenants/:id/analytics.csv', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    const q = req.query as { days?: string; kind?: string };
    const days = Number(q.days ?? 30);
    const kind = q.kind === 'zero' ? 'zero' : 'top';
    const csv = deps.analytics ? deps.analytics.exportCsv(t.id, kind, Number.isFinite(days) ? days : 30) : 'query\n';
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="eureka-${t.id}-${kind}.csv"`)
      .header('Cache-Control', 'no-store')
      .send(csv);
  });

  /** Product picker endpoint for merchandising Pin / Hide rules in /admin. */
  app.get('/v1/admin/tenants/:id/products', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    const q = (req.query as { q?: string; lang?: string }).q ?? '';
    const lang = (req.query as { lang?: string }).lang;
    const { response } = await deps.searcher.search(t.id, { q, perPage: 12, lang });
    return {
      hits: response.hits.map((h) => ({
        id: String(h.product_id ?? h.id),
        doc_id: String(h.id),
        title: String(h.display_title ?? ''),
        brand: h.display_brand ? String(h.display_brand) : undefined,
        sku: h.sku ? String(h.sku) : undefined,
        price: h.price,
        in_stock: Boolean(h.in_stock),
        image_url: h.image_url ? String(h.image_url) : undefined,
      })),
    };
  });

  app.get('/v1/admin/tenants/:id/rules', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    return {
      static: {
        synonyms: t.synonyms ?? [],
        redirects: t.redirects ?? [],
        pins: t.pins ?? [],
        hides: t.hides ?? [],
        boosts: t.boosts ?? [],
      },
      dynamic: deps.analytics ? deps.analytics.listRules(t.id) : [],
    };
  });

  app.post('/v1/admin/tenants/:id/rules', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    if (!deps.analytics) return reply.code(503).send({ error: 'analytics store not enabled' });
    const body = (req.body ?? {}) as { kind?: RuleKind; payload?: unknown };
    try {
      const rule = deps.analytics.addRule(t.id, body.kind as RuleKind, body.payload, undefined, t.origins);
      return reply.code(201).send(rule);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete('/v1/admin/tenants/:id/rules/:ruleId', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id, ruleId } = req.params as { id: string; ruleId: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    if (!deps.analytics) return reply.code(503).send({ error: 'analytics store not enabled' });
    const ok = deps.analytics.deleteRule(t.id, Number(ruleId));
    return ok ? { ok: true } : reply.code(404).send({ error: 'rule not found' });
  });

  app.get('/v1/admin/tenants/:id/explain', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    const { id } = req.params as { id: string };
    const t = resolveTenant(actor, id, reply);
    if (!t) return reply;
    const rq = req.query as { q?: string; filter_by?: string; sort?: string; lang?: string };
    const rules = mergeRules(
      { synonyms: t.synonyms, redirects: t.redirects, pins: t.pins, hides: t.hides, boosts: t.boosts },
      deps.analytics?.tenantRules(t.id),
    );
    return deps.searcher.search(t.id, { q: rq.q ?? '', filterBy: rq.filter_by, sort: rq.sort as SortKey | undefined, lang: rq.lang, rules }, true);
  });

  app.get('/v1/admin/metrics', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    if (actor.role !== 'agency') return reply.code(403).send({ error: 'agency key required' });
    const text = deps.metrics ? deps.metrics.render() : '';
    return reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').header('Cache-Control', 'no-store').send(text);
  });

  app.post('/v1/admin/purge', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    if (actor.role !== 'agency') return reply.code(403).send({ error: 'agency key required' });
    if (!deps.analytics) return { deleted: 0 };
    const days = Number(((req.body ?? {}) as { days?: number }).days ?? 90);
    return deps.analytics.purgeExpired(Number.isFinite(days) ? days : 90);
  });

  app.post('/v1/admin/reload', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    if (actor.role !== 'agency') return reply.code(403).send({ error: 'agency key required' });
    if (!deps.reloadTenants) return reply.code(503).send({ error: 'tenant reload not configured' });
    return deps.reloadTenants();
  });

  app.post('/v1/admin/backup', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
    if (actor.role !== 'agency') return reply.code(403).send({ error: 'agency key required' });
    if (!deps.runBackup) return reply.code(503).send({ error: 'backups not configured' });
    return deps.runBackup();
  });
}
