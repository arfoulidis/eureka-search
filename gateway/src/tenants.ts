import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import type { BoostRule, HideRule, PinRule, RedirectRule, SynonymRule } from './rules.js';

export interface Tenant {
  id: string; // [a-z0-9_]+
  publicToken: string; // read-only, browser-safe, Origin-restricted
  ingestKey: string; // server-to-server only (write/reindex)
  dashboardKey?: string; // read-only analytics + merchandising rules only (no ingest/delete/reindex)
  origins: string[]; // allowed Origins for the public token
  active: boolean;
  synonyms?: SynonymRule[];
  redirects?: RedirectRule[];
  pins?: PinRule[];
  hides?: HideRule[];
  boosts?: BoostRule[];
  popularQueries?: string[];
  sensitivePatterns?: string[];
}

const ID = /^[a-z0-9_]{1,40}$/;

export function loadTenants(file: string): Tenant[] {
  const list = JSON.parse(readFileSync(file, 'utf8')) as Tenant[];
  for (const t of list) if (!ID.test(t.id)) throw new Error(`invalid tenant id: ${t.id}`);
  return list;
}

export const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const bearer = (authHeader: string | undefined) => authHeader?.replace(/^Bearer\s+/i, '');

export class TenantRegistry {
  constructor(private tenants: Tenant[]) {}
  replace(next: Tenant[]) {
    this.tenants = next;
  }
  all() {
    return this.tenants.filter((t) => t.active);
  }
  byPublicToken(token: string | undefined): Tenant | undefined {
    return token ? this.all().find((t) => same(t.publicToken, token)) : undefined;
  }
  byIngestKey(key: string | undefined): Tenant | undefined {
    return key ? this.all().find((t) => same(t.ingestKey, key)) : undefined;
  }
  byDashboardKey(key: string | undefined): Tenant | undefined {
    return key ? this.all().find((t) => Boolean(t.dashboardKey) && same(t.dashboardKey!, key)) : undefined;
  }
}
