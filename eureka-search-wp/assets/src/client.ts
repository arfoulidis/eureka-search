import type { SearchResponse, SortKey } from './types';

export interface SearchOptions {
  q: string;
  page?: number;
  perPage?: number;
  filterBy?: string;
  sort?: SortKey;
  taxonomies?: boolean;
  facets?: boolean;
}

interface CacheEntry {
  at: number;
  data: SearchResponse;
}

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 40;

export class SearchClient {
  private controllers = new Map<string, AbortController>();
  private cache = new Map<string, CacheEntry>();
  private readonly ephemeralToken = Math.random().toString(36).slice(2, 12);

  constructor(
    private readonly baseUrl: string,
    private readonly publicKey: string,
    private readonly timeoutMs = 1500,
  ) {}

  async search(slot: string, opts: SearchOptions): Promise<SearchResponse> {
    const params = new URLSearchParams();
    params.set('q', opts.q);
    params.set('key', this.publicKey);
    if (opts.page && opts.page > 1) params.set('page', String(opts.page));
    if (opts.perPage !== undefined) params.set('per_page', String(opts.perPage));
    if (opts.filterBy) params.set('filter_by', opts.filterBy);
    if (opts.sort && opts.sort !== 'relevance') params.set('sort', opts.sort);
    if (opts.taxonomies) params.set('taxonomies', '1');
    if (opts.facets) params.set('facets', '1');

    const url = `${this.baseUrl.replace(/\/+$/, '')}/v1/search?${params.toString()}`;
    const now = Date.now();
    const cached = this.cache.get(url);
    if (cached && now - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }

    this.abort(slot);
    const ctrl = new AbortController();
    this.controllers.set(slot, ctrl);
    const timer = setTimeout(() => ctrl.abort('timeout'), this.timeoutMs);

    try {
      const res = await fetch(url, { method: 'GET', signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as SearchResponse;
      if (ctrl.signal.aborted) throw ctrl.signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (this.cache.size >= CACHE_MAX) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(url, { at: Date.now(), data });
      return data;
    } finally {
      clearTimeout(timer);
      if (this.controllers.get(slot) === ctrl) {
        this.controllers.delete(slot);
      }
    }
  }

  abort(slot: string): void {
    const prev = this.controllers.get(slot);
    if (prev) {
      prev.abort('superseded');
      this.controllers.delete(slot);
    }
  }

  trackEvent(ev: { type: 'search' | 'click' | 'zero_result' | 'reformulation'; q: string; found?: number; product_id?: string; position?: number }): void {
    if (!ev.q.trim()) return;
    const url = `${this.baseUrl.replace(/\/+$/, '')}/v1/events`;
    const body = JSON.stringify({ key: this.publicKey, token: this.ephemeralToken, ...ev });
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }));
        return;
      }
      void fetch(url, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body }).catch(() => undefined);
    } catch {
      // telemetry never throws
    }
  }
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms = 90): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
