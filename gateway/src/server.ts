import { buildApp } from './app.js';
import { TenantRegistry, loadTenants } from './tenants.js';
import { Typesense } from './typesense/client.js';
import { ensureTenant } from './typesense/reindex.js';

const url = process.env.TYPESENSE_URL ?? 'http://localhost:8108';
const apiKey = process.env.TYPESENSE_API_KEY;
if (!apiKey) throw new Error('TYPESENSE_API_KEY required');

const ts = new Typesense({ url, apiKey });
const tenants = new TenantRegistry(loadTenants(process.env.TENANTS_FILE ?? './tenants.json'));
for (const t of tenants.all()) await ensureTenant(ts, t.id);

const app = buildApp({ ts, tenants });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
