import type { SearchResponse, SortKey } from './types';

export interface SearchOptions {
  q: string;
  page?: number;
  perPage?: number;
  filterBy?: string;
  sort?: SortKey;
  lang?: string;
  taxonomies?: boolean;
  facets?: boolean;
  fallback?: boolean;
}

interface CacheEntry {
  at: number;
  data: SearchResponse;
}

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 40;
const RECENT_KEY = 'es_recent_searches';
const RECENT_MAX = 5;

export class SearchClient {
  private controllers = new Map<string, AbortController>();
  private cache = new Map<string, CacheEntry>();
  private readonly ephemeralToken = Math.random().toString(36).slice(2, 12);

  constructor(
    private readonly baseUrl: string,
    private readonly publicKey: string,
    private readonly timeoutMs = 1500,
    private readonly lang?: string,
  ) {}

  async search(slot: string, opts: SearchOptions): Promise<SearchResponse> {
    const params = new URLSearchParams();
    params.set('q', opts.q);
    params.set('key', this.publicKey);
    const lang = opts.lang ?? this.lang;
    if (lang) params.set('lang', lang);
    if (opts.page && opts.page > 1) params.set('page', String(opts.page));
    if (opts.perPage !== undefined) params.set('per_page', String(opts.perPage));
    if (opts.filterBy) params.set('filter_by', opts.filterBy);
    if (opts.sort && opts.sort !== 'relevance') params.set('sort', opts.sort);
    if (opts.taxonomies) params.set('taxonomies', '1');
    if (opts.facets) params.set('facets', '1');
    if (opts.fallback) params.set('fallback', '1');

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

  trackEvent(ev: {
    type: 'search' | 'click' | 'zero_result' | 'reformulation';
    q: string;
    found?: number;
    native_found?: number;
    product_id?: string;
    position?: number;
  }): void {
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

/** Add a simple WooCommerce product via `?wc-ajax=add_to_cart` and refresh theme mini-cart fragments. */
export async function wcAddToCart(ajaxUrl: string, productId: string): Promise<boolean> {
  const endpoint = ajaxUrl.replace('%%endpoint%%', 'add_to_cart');
  const body = new URLSearchParams({ product_id: productId, quantity: '1' });
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: body.toString(),
  });
  if (!res.ok) return false;
  const data = (await res.json().catch(() => ({}))) as { error?: boolean; product_url?: string };
  if (data.error) return false;
  const jq = (window as unknown as { jQuery?: (el: Document | HTMLElement) => { trigger?: (ev: string) => void } }).jQuery;
  if (typeof jq === 'function') {
    try {
      jq(document.body).trigger?.('wc_fragment_refresh');
    } catch {
      // ignore
    }
  }
  return true;
}

export function getRecentSearches(): string[] {
  try {
    const raw = window.localStorage?.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(q: string): void {
  const clean = q.trim().slice(0, 80);
  if (clean.length < 2) return;
  try {
    const prev = getRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase());
    window.localStorage?.setItem(RECENT_KEY, JSON.stringify([clean, ...prev].slice(0, RECENT_MAX)));
  } catch {
    // ignore storage disabled / quota errors
  }
}

export function removeRecentSearch(q: string): void {
  try {
    const next = getRecentSearches().filter((x) => x !== q);
    if (next.length) window.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
    else window.localStorage?.removeItem(RECENT_KEY);
  } catch {
    // ignore
  }
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms = 90): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
