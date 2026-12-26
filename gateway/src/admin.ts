import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AnalyticsStore } from './analytics.js';
import { dashboardHtml } from './dashboard.js';
import { RateLimiter } from './ratelimit.js';
import { mergeRules } from './rules.js';
import type { Searcher, SortKey } from './search.js';
import type { Tenant, TenantRegistry } from './tenants.js';
import type { Typesense } from './typesense/client.js';
import { productsAlias, taxonomiesAlias } from './typesense/schema.js';

export interface AdminDeps {
  ts: Typesense;
  tenants: TenantRegistry;
  analytics?: AnalyticsStore;
  adminKey?: string;
  searcher: Searcher;
  adminPerMinutePerIp?: number;
  reloadTenants?: () => Promise<{ count: number; added: string[] }>;
  runBackup?: () => Promise<{ snapshot: string; dbBackup: string | null }>;
}

type Actor = { role: 'agency'; tenantId: null } | { role: 'tenant'; tenantId: string };

const bearer = (req: FastifyRequest) => req.headers.authorization?.replace(/^Bearer\s+/i, '');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): void {
  const adminKey = deps.adminKey ?? process.env.ADMIN_API_KEY ?? '';
  const adminPerIp = new RateLimiter(deps.adminPerMinutePerIp ?? 60, Math.min(20, deps.adminPerMinutePerIp ?? 60));

  const authorize = (req: FastifyRequest, reply: FastifyReply): Actor | undefined => {
    if (!adminPerIp.take(req.ip)) {
      reply.header('Retry-After', '5').code(429).send({ error: 'rate limited' });
      return undefined;
    }
    const key = bearer(req);
    if (!key) {
      reply.code(401).send({ error: 'missing admin key' });
      return undefined;
    }
    if (adminKey && same(key, adminKey)) {
      return { role: 'agency', tenantId: null };
    }
    const t = deps.tenants.byIngestKey(key);
    if (t) {
      return { role: 'tenant', tenantId: t.id };
    }
    reply.code(401).send({ error: 'invalid key' });
    return undefined;
  };

  const resolveTenant = (actor: Actor, id: string, reply: FastifyReply): Tenant | undefined => {
    if (actor.role === 'tenant' && actor.tenantId !== id) {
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
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      )
      .header('X-Frame-Options', 'DENY')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(dashboardHtml());
  });

  app.get('/v1/admin/tenants', async (req, reply) => {
    const actor = authorize(req, reply);
    if (!actor) return reply;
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
        zero_result_queries: [],
        top_reformulations: [],
      };
    }
    return deps.analytics.summary(t.id, Number.isFinite(days) ? days : 30);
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
    const body = (req.body ?? {}) as { kind?: 'synonym' | 'redirect' | 'pin'; payload?: unknown };
    try {
      const rule = deps.analytics.addRule(t.id, body.kind as 'synonym' | 'redirect' | 'pin', body.payload, undefined, t.origins);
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
    const q = (req.query as { q?: string; filter_by?: string; sort?: string }).q ?? '';
    const filterBy = (req.query as { filter_by?: string }).filter_by;
    const sort = (req.query as { sort?: string }).sort as SortKey | undefined;
    const rules = mergeRules(
      { synonyms: t.synonyms, redirects: t.redirects, pins: t.pins },
      deps.analytics?.tenantRules(t.id),
    );
    return deps.searcher.search(t.id, { q, filterBy, sort, rules }, true);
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
