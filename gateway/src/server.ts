import { AnalyticsStore } from './analytics.js';
import { buildApp } from './app.js';
import { openDb } from './db.js';
import { TenantRegistry, loadTenants } from './tenants.js';
import { Typesense } from './typesense/client.js';
import { ensureTenant } from './typesense/reindex.js';

const url = process.env.TYPESENSE_URL ?? 'http://localhost:8108';
const apiKey = process.env.TYPESENSE_API_KEY;
if (!apiKey) throw new Error('TYPESENSE_API_KEY required');

const ts = new Typesense({ url, apiKey });
const tenants = new TenantRegistry(loadTenants(process.env.TENANTS_FILE ?? './tenants.json'));
for (const t of tenants.all()) await ensureTenant(ts, t.id);

const db = openDb(process.env.DB_PATH ?? './data/eureka.db');
const analytics = new AnalyticsStore(db);
analytics.purgeExpired(90);
setInterval(() => analytics.purgeExpired(90), 24 * 60 * 60 * 1000).unref();

const app = buildApp({ ts, tenants, analytics, adminKey: process.env.ADMIN_API_KEY });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
