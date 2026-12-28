import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { BoostRule, HideRule, MatchMode, PinRule, RedirectRule, SynonymRule, TenantRules } from './rules.js';
import { fold } from './text/fold.js';

export type EventType = 'search' | 'click' | 'zero_result' | 'reformulation';
export type RuleKind = 'synonym' | 'redirect' | 'pin' | 'hide' | 'boost';

export interface SearchEventInput {
  type: EventType;
  q: string;
  found?: number;
  native_found?: number;
  product_id?: string;
  position?: number;
  prev_query?: string;
  token?: string;
}

export interface StoredRule {
  id: number;
  kind: RuleKind;
  payload: SynonymRule | RedirectRule | PinRule | HideRule | BoostRule;
  created_at: number;
}

const MAX_EPHEMERAL = 5000;
const EPHEMERAL_TTL_SEC = 300;
const REFORMULATION_WINDOW_SEC = 120;
const POPULAR_CACHE_TTL_SEC = 300;
const DEDUP_WINDOW_SEC = 300;
const MAX_REGEX_LEN = 200;

const normQuery = (q: string) => fold(q).trim().replace(/\s+/g, ' ').slice(0, 120);
const dayStr = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);

type CompiledMatcher = { kind: 'regex'; re: RegExp } | { kind: 'literal'; needle: string };
const compiledPatternCache = new Map<string, CompiledMatcher[]>();

/** Heuristic guard against catastrophic backtracking (nested quantifiers). */
function isSafeRegexSource(src: string): boolean {
  if (!src || src.length > MAX_REGEX_LEN) return false;
  if (/(\([^()]*[+*?][^()]*\))\s*([+*?]|\{\d+)/.test(src)) return false;
  if (/([+*?]|\{\d+,?\d*\})\s*([+*?]|\{\d+)/.test(src)) return false;
  return true;
}

function getCompiledMatchers(patterns?: string[]): CompiledMatcher[] {
  const envRaw = process.env.SENSITIVE_QUERY_DENYLIST ?? '';
  const key = `${(patterns ?? []).join('\0')}\x01${envRaw}`;
  const cached = compiledPatternCache.get(key);
  if (cached) return cached;

  const all = [
    ...(patterns ?? []),
    ...envRaw.split(',').map((s) => s.trim()).filter(Boolean),
  ];
  const matchers: CompiledMatcher[] = [];
  for (const p of all) {
    if (!p) continue;
    if (p.startsWith('/') && p.lastIndexOf('/') > 0) {
      const last = p.lastIndexOf('/');
      const src = p.slice(1, last);
      const flags = p.slice(last + 1) || 'i';
      if (isSafeRegexSource(src)) {
        try {
          matchers.push({ kind: 'regex', re: new RegExp(src, flags) });
          continue;
        } catch {
          // invalid regex falls back to literal substring
        }
      }
    }
    const needle = fold(p).trim();
    if (needle) matchers.push({ kind: 'literal', needle });
  }
  if (compiledPatternCache.size >= 100) {
    const oldest = compiledPatternCache.keys().next().value;
    if (oldest !== undefined) compiledPatternCache.delete(oldest);
  }
  compiledPatternCache.set(key, matchers);
  return matchers;
}

export function isSensitive(queryNorm: string, patterns?: string[]): boolean {
  for (const m of getCompiledMatchers(patterns)) {
    if (m.kind === 'regex') {
      if (m.re.test(queryNorm)) return true;
    } else if (queryNorm.includes(m.needle)) {
      return true;
    }
  }
  return false;
}

/** Allow only safe relative paths (`/foo`) or http(s) URLs matching an allowed tenant origin. */
export function isSafeRedirectUrl(url: string, allowedOrigins?: string[]): boolean {
  if (!url || /[\r\n\t\0]/.test(url)) return false;
  if (url.startsWith('/')) {
    return !url.startsWith('//') && !url.startsWith('/\\');
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (!allowedOrigins?.length) return false;
    return allowedOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

/** Escape a cell for RFC 4180 CSV and neutralize spreadsheet formula injection (=, +, -, @). */
function csvCell(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export class AnalyticsStore {
  private ephemeral = new Map<string, { q: string; ts: number }>();
  private dedup = new Map<string, number>();
  private rulesCache = new Map<string, TenantRules>();
  private popularCache = new Map<string, { at: number; queries: string[] }>();
  private readonly stmtDaily: StatementSync;
  private readonly stmtEvent: StatementSync;

  constructor(private readonly db: DatabaseSync) {
    this.stmtDaily = db.prepare(`
      INSERT INTO daily_stats (tenant_id, day, searches, zero_results, clicks, reformulations)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, day) DO UPDATE SET
        searches = searches + excluded.searches,
        zero_results = zero_results + excluded.zero_results,
        clicks = clicks + excluded.clicks,
        reformulations = reformulations + excluded.reformulations
    `);
    this.stmtEvent = db.prepare(`
      INSERT INTO search_events (tenant_id, day, ts, event_type, query_norm, found, native_found, clicked_id, position, prev_query)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  /** Returns false if dropped (empty or duplicate spam within window). */
  recordEvent(
    tenantId: string,
    ev: SearchEventInput,
    sensitivePatterns?: string[],
    nowSec = Math.floor(Date.now() / 1000),
  ): boolean {
    const qNorm = normQuery(ev.q);
    if (!qNorm) return false;

    // Prevent single-token spam poisoning analytics / popularQueries (in-memory only, never persisted)
    if (ev.token && (ev.type === 'search' || ev.type === 'zero_result')) {
      const dk = `${tenantId}:${ev.token.slice(0, 40)}:${ev.type}:${qNorm}`;
      const prevTs = this.dedup.get(dk);
      if (prevTs !== undefined && nowSec - prevTs < DEDUP_WINDOW_SEC) {
        return false;
      }
      if (this.dedup.size >= MAX_EPHEMERAL) {
        const cutoff = nowSec - DEDUP_WINDOW_SEC;
        for (const [k, ts] of this.dedup) {
          if (ts < cutoff || this.dedup.size >= MAX_EPHEMERAL) this.dedup.delete(k);
          else break;
        }
      }
      this.dedup.set(dk, nowSec);
    }

    const day = dayStr(nowSec);
    const sensitive = isSensitive(qNorm, sensitivePatterns);

    let prevQuery = ev.prev_query ? normQuery(ev.prev_query) : undefined;
    let emitReformulation = false;

    if (ev.type === 'search' && ev.token) {
      const k = `${tenantId}:${ev.token.slice(0, 40)}`;
      const prev = this.ephemeral.get(k);
      if (prev && nowSec - prev.ts <= REFORMULATION_WINDOW_SEC && prev.q !== qNorm && !sensitive && !isSensitive(prev.q, sensitivePatterns)) {
        prevQuery = prev.q;
        emitReformulation = true;
      }
      if (this.ephemeral.size >= MAX_EPHEMERAL) {
        const cutoff = nowSec - EPHEMERAL_TTL_SEC;
        for (const [ek, v] of this.ephemeral) {
          if (v.ts < cutoff || this.ephemeral.size >= MAX_EPHEMERAL) this.ephemeral.delete(ek);
          else break;
        }
      }
      this.ephemeral.set(k, { q: qNorm, ts: nowSec });
    }

    const isZero = ev.type === 'zero_result' || (ev.type === 'search' && ev.found === 0);
    const dSearch = ev.type === 'search' || ev.type === 'zero_result' ? 1 : 0;
    const dZero = isZero ? 1 : 0;
    const dClick = ev.type === 'click' ? 1 : 0;
    const dReform = ev.type === 'reformulation' || emitReformulation ? 1 : 0;

    const storedType = isZero && ev.type === 'search' ? 'zero_result' : ev.type;
    const foundVal = ev.found !== undefined ? Math.max(0, Math.min(1_000_000, Math.floor(ev.found))) : null;
    const nativeFoundVal = ev.native_found !== undefined ? Math.max(0, Math.min(1_000_000, Math.floor(ev.native_found))) : null;
    const clickedVal = ev.product_id ? String(ev.product_id).slice(0, 64) : null;
    const posVal = ev.position !== undefined ? Math.max(1, Math.min(1000, Math.floor(ev.position))) : null;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.stmtDaily.run(tenantId, day, dSearch, dZero, dClick, dReform);
      if (!sensitive) {
        this.stmtEvent.run(tenantId, day, nowSec, storedType, qNorm, foundVal, nativeFoundVal, clickedVal, posVal, prevQuery ?? null);
        if (emitReformulation && prevQuery) {
          this.stmtEvent.run(tenantId, day, nowSec, 'reformulation', qNorm, null, null, null, null, prevQuery);
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return true;
  }

  summary(tenantId: string, days = 30, nowSec = Math.floor(Date.now() / 1000)) {
    const clampedDays = Math.max(1, Math.min(365, Math.floor(days)));
    const sinceDay = dayStr(nowSec - (clampedDays - 1) * 86400);

    const daily = this.db.prepare(`
      SELECT day, searches, zero_results, clicks, reformulations
      FROM daily_stats
      WHERE tenant_id = ? AND day >= ?
      ORDER BY day ASC
    `).all(tenantId, sinceDay) as Array<{ day: string; searches: number; zero_results: number; clicks: number; reformulations: number }>;

    const agg = this.db.prepare(`
      SELECT
        COALESCE(SUM(searches), 0) AS searches,
        COALESCE(SUM(zero_results), 0) AS zero_results,
        COALESCE(SUM(clicks), 0) AS clicks,
        COALESCE(SUM(reformulations), 0) AS reformulations
      FROM daily_stats
      WHERE tenant_id = ? AND day >= ?
    `).get(tenantId, sinceDay) as { searches: number; zero_results: number; clicks: number; reformulations: number };

    const avgPosRow = this.db.prepare(`
      SELECT AVG(position) AS avg_pos
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type = 'click' AND position IS NOT NULL
    `).get(tenantId, sinceDay) as { avg_pos: number | null };

    const topQueries = this.db.prepare(`
      SELECT
        query_norm AS query,
        SUM(CASE WHEN event_type IN ('search', 'zero_result') THEN 1 ELSE 0 END) AS searches,
        SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS clicks,
        AVG(CASE WHEN event_type = 'click' THEN position END) AS avg_position
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type IN ('search', 'zero_result', 'click')
      GROUP BY query_norm
      HAVING searches > 0
      ORDER BY searches DESC, clicks DESC
      LIMIT 25
    `).all(tenantId, sinceDay) as Array<{ query: string; searches: number; clicks: number; avg_position: number | null }>;

    const lowCtrQueries = this.db.prepare(`
      SELECT
        query_norm AS query,
        SUM(CASE WHEN event_type = 'search' THEN 1 ELSE 0 END) AS searches,
        SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS clicks
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type IN ('search', 'click')
      GROUP BY query_norm
      HAVING searches >= 5 AND (CAST(clicks AS REAL) / searches) < 0.15
      ORDER BY searches DESC
      LIMIT 15
    `).all(tenantId, sinceDay) as Array<{ query: string; searches: number; clicks: number }>;

    const zeroQueries = this.db.prepare(`
      SELECT query_norm AS query, COUNT(*) AS count
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND (event_type = 'zero_result' OR (event_type = 'search' AND found = 0))
      GROUP BY query_norm
      ORDER BY count DESC, query_norm ASC
      LIMIT 25
    `).all(tenantId, sinceDay) as Array<{ query: string; count: number }>;

    const topReformulations = this.db.prepare(`
      SELECT prev_query, query_norm AS next_query, COUNT(*) AS count
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type = 'reformulation' AND prev_query IS NOT NULL
      GROUP BY prev_query, query_norm
      ORDER BY count DESC
      LIMIT 15
    `).all(tenantId, sinceDay) as Array<{ prev_query: string; next_query: string; count: number }>;

    const shadowAgg = this.db.prepare(`
      SELECT
        COUNT(*) AS samples,
        SUM(CASE WHEN COALESCE(found, 0) = 0 THEN 1 ELSE 0 END) AS eureka_zero,
        SUM(CASE WHEN native_found = 0 THEN 1 ELSE 0 END) AS native_zero,
        SUM(CASE WHEN native_found = 0 AND COALESCE(found, 0) > 0 THEN 1 ELSE 0 END) AS recovered,
        AVG(COALESCE(found, 0)) AS eureka_avg,
        AVG(native_found) AS native_avg
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type IN ('search', 'zero_result') AND native_found IS NOT NULL
    `).get(tenantId, sinceDay) as {
      samples: number; eureka_zero: number | null; native_zero: number | null;
      recovered: number | null; eureka_avg: number | null; native_avg: number | null;
    };

    const shadowGaps = shadowAgg.samples > 0
      ? (this.db.prepare(`
          SELECT query_norm AS query, COUNT(*) AS count, MAX(found) AS eureka_found
          FROM search_events
          WHERE tenant_id = ? AND day >= ? AND event_type IN ('search', 'zero_result')
            AND native_found = 0 AND COALESCE(found, 0) > 0
          GROUP BY query_norm
          ORDER BY count DESC
          LIMIT 15
        `).all(tenantId, sinceDay) as Array<{ query: string; count: number; eureka_found: number }>)
      : [];

    const searches = Number(agg.searches || 0);
    const zeroResults = Number(agg.zero_results || 0);
    const clicks = Number(agg.clicks || 0);
    const samples = Number(shadowAgg?.samples || 0);

    return {
      days: clampedDays,
      totals: {
        searches,
        zero_results: zeroResults,
        zero_result_rate: searches ? Math.round((zeroResults / searches) * 1000) / 1000 : 0,
        clicks,
        ctr: searches ? Math.round((clicks / searches) * 1000) / 1000 : 0,
        avg_click_position: avgPosRow?.avg_pos ? Math.round(avgPosRow.avg_pos * 100) / 100 : null,
        reformulations: Number(agg.reformulations || 0),
      },
      daily,
      top_queries: topQueries.map((r) => ({
        query: r.query,
        searches: r.searches,
        clicks: r.clicks,
        ctr: r.searches ? Math.round((r.clicks / r.searches) * 1000) / 1000 : 0,
        avg_position: r.avg_position ? Math.round(r.avg_position * 100) / 100 : null,
      })),
      low_ctr_queries: lowCtrQueries.map((r) => ({
        query: r.query,
        searches: r.searches,
        clicks: r.clicks,
        ctr: r.searches ? Math.round((r.clicks / r.searches) * 1000) / 1000 : 0,
      })),
      zero_result_queries: zeroQueries,
      top_reformulations: topReformulations,
      shadow_comparison: samples > 0
        ? {
            samples,
            eureka_zero_rate: Math.round((Number(shadowAgg.eureka_zero || 0) / samples) * 1000) / 1000,
            native_zero_rate: Math.round((Number(shadowAgg.native_zero || 0) / samples) * 1000) / 1000,
            recovered_zero_queries: Number(shadowAgg.recovered || 0),
            eureka_avg_found: Math.round(Number(shadowAgg.eureka_avg || 0) * 10) / 10,
            native_avg_found: Math.round(Number(shadowAgg.native_avg || 0) * 10) / 10,
            recovered_examples: shadowGaps,
          }
        : null,
    };
  }

  exportCsv(tenantId: string, kind: 'top' | 'zero', days = 30, nowSec = Math.floor(Date.now() / 1000)): string {
    const sum = this.summary(tenantId, days, nowSec);
    if (kind === 'zero') {
      const lines = ['query,zero_hits'];
      for (const r of sum.zero_result_queries) {
        lines.push(`${csvCell(r.query)},${csvCell(r.count)}`);
      }
      return lines.join('\n') + '\n';
    }
    const lines = ['query,searches,clicks,ctr,avg_position'];
    for (const r of sum.top_queries) {
      lines.push([csvCell(r.query), csvCell(r.searches), csvCell(r.clicks), csvCell(r.ctr), csvCell(r.avg_position)].join(','));
    }
    return lines.join('\n') + '\n';
  }

  /** Return cached popular queries without running SQL (safe on hot search path). */
  cachedPopularQueries(tenantId: string, days = 30, limit = 6, nowSec = Math.floor(Date.now() / 1000)): string[] | undefined {
    const cached = this.popularCache.get(`${tenantId}:${days}:${limit}`);
    return cached && Math.abs(nowSec - cached.at) < POPULAR_CACHE_TTL_SEC ? cached.queries : undefined;
  }

  popularQueries(tenantId: string, days = 30, limit = 6, nowSec = Math.floor(Date.now() / 1000)): string[] {
    const cacheKey = `${tenantId}:${days}:${limit}`;
    const cached = this.popularCache.get(cacheKey);
    if (cached && Math.abs(nowSec - cached.at) < POPULAR_CACHE_TTL_SEC) {
      return cached.queries;
    }
    const sinceDay = dayStr(nowSec - (Math.max(1, days) - 1) * 86400);
    const rows = this.db.prepare(`
      SELECT query_norm AS query, COUNT(*) AS cnt
      FROM search_events
      WHERE tenant_id = ? AND day >= ? AND event_type = 'search' AND COALESCE(found, 1) > 0
      GROUP BY query_norm
      HAVING cnt >= 2
      ORDER BY cnt DESC
      LIMIT ?
    `).all(tenantId, sinceDay, limit) as Array<{ query: string; cnt: number }>;
    const queries = rows.map((r) => r.query);
    this.popularCache.set(cacheKey, { at: nowSec, queries });
    return queries;
  }

  purgeExpired(retentionDays = 90, nowSec = Math.floor(Date.now() / 1000)): { deleted: number } {
    const cutoff = nowSec - Math.max(1, retentionDays) * 86400;
    const res = this.db.prepare('DELETE FROM search_events WHERE ts < ?').run(cutoff);
    this.popularCache.clear();
    return { deleted: Number(res.changes ?? 0) };
  }

  /** Online SQLite snapshot backup via VACUUM INTO (safe with WAL). */
  backupTo(destPath: string): void {
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  // ---- Runtime rules CRUD ----

  listRules(tenantId: string): StoredRule[] {
    const rows = this.db.prepare(`
      SELECT id, kind, payload, created_at
      FROM tenant_rules
      WHERE tenant_id = ?
      ORDER BY id DESC
    `).all(tenantId) as Array<{ id: number; kind: RuleKind; payload: string; created_at: number }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      payload: JSON.parse(r.payload) as StoredRule['payload'],
      created_at: r.created_at,
    }));
  }

  tenantRules(tenantId: string): TenantRules {
    const cached = this.rulesCache.get(tenantId);
    if (cached) return cached;
    const synonyms: SynonymRule[] = [];
    const redirects: RedirectRule[] = [];
    const pins: PinRule[] = [];
    const hides: HideRule[] = [];
    const boosts: BoostRule[] = [];
    for (const r of this.listRules(tenantId)) {
      if (r.kind === 'synonym') synonyms.push(r.payload as SynonymRule);
      else if (r.kind === 'redirect') redirects.push(r.payload as RedirectRule);
      else if (r.kind === 'pin') pins.push(r.payload as PinRule);
      else if (r.kind === 'hide') hides.push(r.payload as HideRule);
      else if (r.kind === 'boost') boosts.push(r.payload as BoostRule);
    }
    const rules = { synonyms, redirects, pins, hides, boosts };
    this.rulesCache.set(tenantId, rules);
    return rules;
  }

  addRule(
    tenantId: string,
    kind: RuleKind,
    payload: unknown,
    nowSec = Math.floor(Date.now() / 1000),
    allowedOrigins?: string[],
  ): StoredRule {
    const clean = validateRulePayload(kind, payload, allowedOrigins);
    const res = this.db.prepare(`
      INSERT INTO tenant_rules (tenant_id, kind, payload, created_at)
      VALUES (?, ?, ?, ?)
    `).run(tenantId, kind, JSON.stringify(clean), nowSec);
    this.rulesCache.delete(tenantId);
    return { id: Number(res.lastInsertRowid), kind, payload: clean, created_at: nowSec };
  }

  deleteRule(tenantId: string, id: number): boolean {
    const res = this.db.prepare('DELETE FROM tenant_rules WHERE tenant_id = ? AND id = ?').run(tenantId, id);
    const ok = Number(res.changes ?? 0) > 0;
    if (ok) this.rulesCache.delete(tenantId);
    return ok;
  }
}

function parseSchedule(p: Record<string, unknown>): { startsAt?: string; endsAt?: string } {
  const out: { startsAt?: string; endsAt?: string } = {};
  for (const key of ['startsAt', 'endsAt'] as const) {
    const v = p[key];
    if (v === undefined || v === null || v === '') continue;
    const s = String(v).trim();
    if (!Number.isFinite(Date.parse(s))) throw new Error(`invalid ${key} date`);
    out[key] = s;
  }
  if (out.startsAt && out.endsAt && Date.parse(out.startsAt) > Date.parse(out.endsAt)) {
    throw new Error('startsAt must be before endsAt');
  }
  return out;
}

function parseMatchMode(p: Record<string, unknown>): MatchMode | undefined {
  if (p.matchMode === undefined || p.matchMode === '' || p.matchMode === 'exact') return undefined;
  if (p.matchMode === 'contains') return 'contains';
  throw new Error('matchMode must be exact or contains');
}

function validateRulePayload(
  kind: string,
  raw: unknown,
  allowedOrigins?: string[],
): SynonymRule | RedirectRule | PinRule | HideRule | BoostRule {
  if (!raw || typeof raw !== 'object') throw new Error('rule payload object required');
  const p = raw as Record<string, unknown>;
  const sched = parseSchedule(p);

  if (kind === 'synonym') {
    if (p.type === 'one_way') {
      const from = String(p.from ?? '').trim();
      const to = Array.isArray(p.to) ? p.to.map((x) => String(x).trim()).filter(Boolean) : [];
      if (!from || !to.length) throw new Error('one_way synonym requires from and to[]');
      return { type: 'one_way', from, to, ...sched };
    }
    if (p.type === 'two_way') {
      const terms = Array.isArray(p.terms) ? p.terms.map((x) => String(x).trim()).filter(Boolean) : [];
      if (terms.length < 2) throw new Error('two_way synonym requires >= 2 terms');
      return { type: 'two_way', terms, ...sched };
    }
    throw new Error('synonym type must be one_way or two_way');
  }
  if (kind === 'redirect') {
    const match = Array.isArray(p.match) ? p.match.map((x) => String(x).trim()).filter(Boolean) : [];
    const url = String(p.url ?? '').trim();
    const label = p.label ? String(p.label).trim() : undefined;
    const matchMode = parseMatchMode(p);
    if (!match.length || !url) throw new Error('redirect requires match[] and url');
    if (!isSafeRedirectUrl(url, allowedOrigins)) {
      throw new Error('redirect url must be a relative path (/) or match an allowed tenant origin');
    }
    return { match, url, ...(label && { label }), ...(matchMode && { matchMode }), ...sched };
  }
  if (kind === 'pin') {
    const query = String(p.query ?? '').trim();
    const productIds = Array.isArray(p.productIds) ? p.productIds.map((x) => String(x).trim()).filter(Boolean) : [];
    const matchMode = parseMatchMode(p);
    if (!query || !productIds.length) throw new Error('pin requires query and productIds[]');
    return { query, productIds, ...(matchMode && { matchMode }), ...sched };
  }
  if (kind === 'hide') {
    const query = p.query ? String(p.query).trim() : undefined;
    const productIds = Array.isArray(p.productIds) ? p.productIds.map((x) => String(x).trim()).filter(Boolean) : [];
    const matchMode = parseMatchMode(p);
    if (!productIds.length) throw new Error('hide requires productIds[]');
    return { ...(query && { query }), productIds, ...(matchMode && { matchMode }), ...sched };
  }
  if (kind === 'boost') {
    const field = p.field === 'brand' || p.field === 'category' ? p.field : null;
    const value = String(p.value ?? '').trim();
    const query = p.query ? String(p.query).trim() : undefined;
    const matchMode = parseMatchMode(p);
    const weight = p.weight !== undefined ? Number(p.weight) : undefined;
    if (!field || !value) throw new Error('boost requires field (brand|category) and value');
    if (weight !== undefined && (!Number.isFinite(weight) || weight <= 0 || weight > 10)) {
      throw new Error('boost weight must be between 0.1 and 10');
    }
    return { field, value, ...(query && { query }), ...(weight && { weight }), ...(matchMode && { matchMode }), ...sched };
  }
  throw new Error(`unknown rule kind: ${kind}`);
}
