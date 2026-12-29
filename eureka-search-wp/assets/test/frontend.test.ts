import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debounce, SearchClient } from '../src/client';
import { buildFilterBy, highlightTitle, parseUrlState, serializeUrlState } from '../src/highlight';
import { initOverlay } from '../src/overlay';
import { initResults } from '../src/results';
import { boot } from '../src/index';
import type { EurekaConfig, FilterState, SearchResponse } from '../src/types';

function makeConfig(overrides: Partial<EurekaConfig> = {}): EurekaConfig {
  return {
    gatewayUrl: 'https://search.example.gr',
    publicKey: 'pub_test',
    searchUrl: 'https://shop.example.gr/',
    selector: 'input[name="s"]',
    currencySymbol: '€',
    currencyPos: 'right_space',
    locale: 'el',
    popularQueries: ['αντηλιακό', 'κολάν'],
    resultsMount: '#eureka-search-results',
    isResultsPage: false,
    analyticsEnabled: false,
    timeoutMs: 1500,
    i18n: {
      searchPlaceholder: 'Αναζήτηση…',
      searchLabel: 'Αναζήτηση',
      popular: 'Δημοφιλείς',
      categories: 'Κατηγορίες',
      brands: 'Μάρκες',
      products: 'Προϊόντα',
      viewAll: 'Προβολή όλων (%d)',
      noResults: 'Δεν βρέθηκαν προϊόντα.',
      inStock: 'Διαθέσιμο',
      outOfStock: 'Εξαντλημένο',
      onSale: 'Σε προσφορά',
      voiceStart: 'Φωνητική αναζήτηση',
      voiceStop: 'Διακοπή',
      clear: 'Καθαρισμός',
      close: 'Κλείσιμο',
      filters: 'Φίλτρα',
      clearFilters: 'Καθαρισμός φίλτρων',
      apply: 'Εφαρμογή',
      sortLabel: 'Ταξινόμηση',
      sortRelevance: 'Σχετικότητα',
      sortPriceAsc: 'Τιμή αύξουσα',
      sortPriceDesc: 'Τιμή φθίνουσα',
      sortNewest: 'Νεότερα',
      price: 'Τιμή',
      minPrice: 'Ελάχιστη',
      maxPrice: 'Μέγιστη',
      resultsCount: '%d προϊόντα',
      didYouMean: 'Μήπως εννοείτε: %s',
      relaxedNotice: 'Κοντινά αποτελέσματα',
      previous: 'Προηγούμενη',
      next: 'Επόμενη',
      loading: 'Αναζήτηση…',
      redirectCta: 'Μετάβαση',
    },
    ...overrides,
  };
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      };
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  delete (navigator as unknown as Record<string, unknown>).sendBeacon;
});

describe('highlightTitle & URL/filter helpers', () => {
  it('highlights Greek tonos & final-sigma matches preserving original text', () => {
    const host = document.createElement('div');
    host.appendChild(highlightTitle('Frezyderm Αντηλιακή Κρέμα Καφές', 'αντηλιακη καφες'));
    const marks = Array.from(host.querySelectorAll('mark')).map((m) => m.textContent);
    expect(marks).toEqual(['Αντηλιακή', 'Καφές']);
    expect(host.textContent).toBe('Frezyderm Αντηλιακή Κρέμα Καφές');
  });

  it('highlights Greek words from Greeklish queries (katsavidi 88411)', () => {
    const host = document.createElement('div');
    host.appendChild(highlightTitle('FORCE 88411 Επαγωγικό δοκιμαστικό κατσαβίδι', 'katsavidi 88411'));
    const marks = Array.from(host.querySelectorAll('mark')).map((m) => m.textContent);
    expect(marks).toEqual(['88411', 'κατσαβίδι']);
    expect(host.textContent).toBe('FORCE 88411 Επαγωγικό δοκιμαστικό κατσαβίδι');
  });

  it('escapes HTML payloads safely (zero innerHTML / XSS)', () => {
    const host = document.createElement('div');
    host.appendChild(highlightTitle('<img src=x onerror=alert(1)> Κρέμα', 'img'));
    expect(host.querySelectorAll('img')).toHaveLength(0);
    expect(host.querySelector('mark')?.textContent).toBe('img');
    expect(host.textContent).toBe('<img src=x onerror=alert(1)> Κρέμα');
  });

  it('round-trips FilterState through URL and builds valid filter_by', () => {
    const state: FilterState = {
      q: 'αντηλιακή',
      categories: ['Αντηλιακά', 'Πρόσωπο'],
      brands: ['Frezyderm'],
      attributes: { spf: ['50+'] },
      inStock: true,
      onSale: true,
      minPrice: 10,
      maxPrice: 25,
      sort: 'price_asc',
      page: 2,
    };
    const qs = serializeUrlState(state);
    expect(parseUrlState(qs)).toEqual(state);
    expect(buildFilterBy(state)).toBe(
      'facet_categories:[`Αντηλιακά`,`Πρόσωπο`] && facet_brand:[`Frezyderm`] && in_stock:=true && on_sale:=true && price:>=10 && price:<=25 && facet_attributes.spf:[`50+`]',
    );

    // Explicit relevance must remain in the URL when store defaultSort is non-relevance
    const relUrl = serializeUrlState({ ...state, sort: 'relevance' }, 'popular');
    expect(relUrl).toContain('sort=relevance');
    expect(parseUrlState(relUrl, '', 'popular').sort).toBe('relevance');
    expect(serializeUrlState({ ...state, sort: 'popular' }, 'popular')).not.toContain('sort=');
  });
});

describe('SearchClient', () => {
  it('debounces rapid calls and aborts superseded in-flight requests', async () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 90);
    d('a');
    d('ab');
    d('abc');
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(90);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('abc');
    vi.useRealTimers();

    const signals: AbortSignal[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      const sig = init?.signal as AbortSignal;
      signals.push(sig);
      return new Promise((resolve, reject) => {
        sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        setTimeout(() => resolve(jsonRes({ q: 'ok', found: 1, page: 1, hits: [], took_ms: 1 })), 50);
      });
    });

    const client = new SearchClient('https://search.example.gr', 'pub_test', 1500);
    const p1 = client.search('overlay', { q: 'αντ' }).catch((e) => e);
    const p2 = client.search('overlay', { q: 'αντηλιακη' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(signals[0]?.aborted).toBe(true);
    expect(r1).toBeInstanceOf(DOMException);
    expect(r2.q).toBe('ok');
  });

  it('aborts on timeoutMs', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      const sig = init?.signal as AbortSignal;
      return new Promise((_resolve, reject) => {
        sig.addEventListener('abort', () => reject(new DOMException('Timeout', 'AbortError')));
      });
    });
    const client = new SearchClient('https://search.example.gr', 'pub_test', 20);
    await expect(client.search('results', { q: 'test' })).rejects.toThrow();
  });
});

describe('Overlay', () => {
  const sampleRes: SearchResponse = {
    q: 'αντηλιακη',
    found: 12,
    page: 1,
    took_ms: 2,
    categories: [{ type: 'category', display_name: 'Αντηλιακά', url: '/c/antiliaka', product_count: 8 }],
    brands: [{ type: 'brand', display_name: 'Frezyderm', url: '/b/frezyderm', product_count: 5 }],
    hits: [
      {
        id: '1',
        display_title: 'Frezyderm Αντηλιακή Κρέμα SPF50+',
        display_brand: 'Frezyderm',
        url: '/p/frezyderm',
        price: 17.5,
        regular_price: 23,
        on_sale: true,
        discount_percent: 24,
        in_stock: true,
      },
    ],
  };

  it('shows empty-focus popular queries + taxonomies, active results, keyboard nav, and ARIA live region', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = new URL(String(url));
      if (u.searchParams.get('q') === '') {
        return jsonRes({
          q: '',
          found: 10,
          page: 1,
          hits: [],
          popular_queries: ['αντηλιακό', 'κολάν'],
          categories: sampleRes.categories,
          brands: sampleRes.brands,
          took_ms: 1,
        });
      }
      return jsonRes(sampleRes);
    });

    document.body.innerHTML = '<form action="/"><input type="search" name="s"></form>';
    const cfg = makeConfig();
    initOverlay(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    const input = document.querySelector<HTMLInputElement>('input[name="s"]')!;
    // Voice button hidden when SpeechRecognition unsupported
    expect(document.querySelector('.es-mic-inline')).toBeNull();

    input.dispatchEvent(new Event('focus'));
    await vi.runAllTimersAsync();
    const overlay = document.querySelector<HTMLElement>('.es-overlay')!;
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain('αντηλιακό');
    expect(overlay.textContent).toContain('Αντηλιακά');

    input.value = 'αντηλιακη';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(overlay.querySelectorAll('.es-card')).toHaveLength(1);
    expect(overlay.querySelector('.es-view-all')?.textContent).toContain('12');

    // Keyboard nav ArrowDown / ArrowUp / Escape
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(overlay.querySelectorAll('.is-active')).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay.hidden).toBe(true);

    // Polite live region populated
    await vi.advanceTimersByTimeAsync(200);
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toContain('12');
  });

  it('renders voice button only when SpeechRecognition exists and opens native modal on mobile', () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = function FakeSpeech() {};
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ q: '', found: 0, page: 1, hits: [], took_ms: 1 }));

    document.body.innerHTML = '<form action="/"><input type="search" name="s"></form>';
    const cfg = makeConfig();
    initOverlay(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    expect(document.querySelector('.es-mic-inline')).not.toBeNull();
    const input = document.querySelector<HTMLInputElement>('input[name="s"]')!;
    input.dispatchEvent(new Event('focus'));
    const dlg = document.querySelector<HTMLDialogElement>('dialog.es-modal');
    expect(dlg).not.toBeNull();
    expect(dlg?.hasAttribute('open')).toBe(true);
    expect(dlg?.getAttribute('closedby')).toBe('closerequest');
    expect(dlg?.hasAttribute('role')).toBe(false);
    expect(dlg?.hasAttribute('aria-modal')).toBe(false);

    // Clicking Back button closes modal and suppresses immediate focus-restore re-open loop
    const backBtn = dlg!.querySelector<HTMLButtonElement>('.es-modal-back')!;
    expect(dlg!.querySelector('.es-modal-close')).toBeNull();
    backBtn.click();
    expect(dlg?.hasAttribute('open')).toBe(false);
    input.dispatchEvent(new Event('focus'));
    expect(dlg?.hasAttribute('open')).toBe(false);
  });

  it('neutralizes WoodMart ajax search class and skips identical didYouMean banner', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonRes({
        q: 'thermosifonas',
        corrected_from: 'thermosifonas',
        found: 1,
        page: 1,
        hits: [{ id: '1', display_title: 'Θερμοσίφωνας', url: '/p/1', price: 100, on_sale: false, in_stock: true }],
        took_ms: 2,
      }),
    );

    document.body.innerHTML =
      '<div class="wd-search-form"><form class="searchform woodmart-ajax-search" action="/"><input type="text" name="s"></form><div class="wd-search-results-wrapper"></div></div>';
    const cfg = makeConfig();
    initOverlay(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    const form = document.querySelector('form')!;
    expect(form.classList.contains('woodmart-ajax-search')).toBe(false);
    expect(form.parentElement?.classList.contains('es-host-wrap')).toBe(true);

    const input = document.querySelector<HTMLInputElement>('input[name="s"]')!;
    input.value = 'thermosifonas';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(100);

    const overlay = document.querySelector<HTMLElement>('.es-overlay')!;
    expect(overlay.querySelector('.es-banner')).toBeNull();
  });

  it('blocks javascript: redirect URLs and renders layout-corrected didYouMean banner', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        q: 'evil',
        found: 0,
        page: 1,
        hits: [],
        redirect: { url: 'javascript:alert(1)', label: 'Click' },
        took_ms: 1,
      }),
    );
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        q: 'iphone',
        corrected_from: 'ιπηονε',
        found: 1,
        page: 1,
        hits: [{ id: '1', display_title: 'iPhone 16', url: '/p/1', price: 999, on_sale: false, in_stock: true }],
        took_ms: 2,
      }),
    );

    document.body.innerHTML = '<form action="/"><input type="search" name="s"></form>';
    const cfg = makeConfig();
    initOverlay(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    const input = document.querySelector<HTMLInputElement>('input[name="s"]')!;
    const overlay = document.querySelector<HTMLElement>('.es-overlay')!;

    input.value = 'evil';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(100);
    expect(overlay.querySelector('a[href^="javascript:"]')).toBeNull();

    input.value = 'ιπηονε';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(100);
    expect(overlay.querySelector('.es-banner')?.textContent).toContain('iphone');
  });

  it('delays overlay search telemetry until typing pauses instead of logging every prefix', async () => {
    vi.useFakeTimers();
    const blobs: Blob[] = [];
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: vi.fn((_url: string, blob: Blob) => {
        blobs.push(blob);
        return true;
      }),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const q = new URL(String(url)).searchParams.get('q') ?? '';
      return jsonRes({ q, found: 3, page: 1, hits: sampleRes.hits, took_ms: 1 });
    });

    document.body.innerHTML = '<form action="/"><input type="search" name="s"></form>';
    const cfg = makeConfig({ analyticsEnabled: true });
    initOverlay(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));
    const input = document.querySelector<HTMLInputElement>('input[name="s"]')!;

    input.value = 'αντ';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(120);
    input.value = 'αντηλιακη';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(200);
    expect(blobs).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(blobs).toHaveLength(1);
    vi.useRealTimers();
    const text = await new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.readAsText(blobs[0]!);
    });
    expect(JSON.parse(text).q).toBe('αντηλιακη');
  });
});

describe('ResultsPage', () => {
  const facetRes: SearchResponse = {
    q: 'κρέμα',
    found: 2,
    page: 1,
    took_ms: 3,
    hits: [
      { id: '1', display_title: 'Κρέμα A', url: '/p/a', price: 15, on_sale: false, in_stock: true },
      { id: '2', display_title: 'Κρέμα B', url: '/p/b', price: 25, on_sale: true, discount_percent: 10, regular_price: 28, in_stock: true },
    ],
    facets: [
      { field: 'in_stock', counts: [{ value: 'true', count: 2 }] },
      { field: 'on_sale', counts: [{ value: 'true', count: 1 }] },
      { field: 'facet_categories', counts: [{ value: 'Αντηλιακά', count: 2 }] },
      { field: 'facet_brand', counts: [{ value: 'Frezyderm', count: 2 }] },
      { field: 'facet_attributes.spf', counts: [{ value: '50+', count: 1 }] },
      { field: 'price', counts: [], stats: { min: 15, max: 25, total_values: 2 } },
    ],
  };

  it('renders facets, updates filter_by and URL on facet click & sort change', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonRes(facetRes));
    window.history.replaceState(null, '', '/?s=%CE%BA%CF%81%CE%AD%CE%BC%CE%B1');
    document.body.innerHTML = '<div id="eureka-search-results" data-query="κρέμα"></div>';
    const cfg = makeConfig({ isResultsPage: true });
    initResults(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    await vi.waitFor(() => expect(document.querySelectorAll('.es-grid .es-card')).toHaveLength(2));

    // Click brand checkbox
    const checkboxes = Array.from(document.querySelectorAll<HTMLInputElement>('.es-facets input[type="checkbox"]'));
    const brandCb = checkboxes.find((cb) => cb.parentElement?.textContent?.includes('Frezyderm'))!;
    brandCb.checked = true;
    brandCb.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const secondUrl = new URL(String(fetchMock.mock.calls[1]![0]));
    expect(secondUrl.searchParams.get('filter_by')).toBe('facet_brand:[`Frezyderm`]');
    expect(window.location.search).toContain('brand=Frezyderm');

    // Change sort
    const sort = document.querySelector<HTMLSelectElement>('.es-sort')!;
    sort.value = 'price_asc';
    sort.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(new URL(String(fetchMock.mock.calls[2]![0])).searchParams.get('sort')).toBe('price_asc');
  });

  it('triggers eureka_fallback=1 redirect when initial gateway fetch fails', async () => {
    const replaceMock = vi.fn();
    const origLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: 'https://shop.example.gr/?s=test',
        search: '?s=test',
        origin: 'https://shop.example.gr',
        replace: replaceMock,
      },
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    document.body.innerHTML = '<div id="eureka-search-results" data-query="test"></div>';
    const cfg = makeConfig({ isResultsPage: true });
    initResults(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledTimes(1));
    expect(replaceMock.mock.calls[0]![0]).toContain('eureka_fallback=1');
    Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
  });

  it('keeps filter drawer open across checkbox toggles and shows retry alert on subsequent error', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(jsonRes(facetRes));
    fetchMock.mockResolvedValueOnce(jsonRes(facetRes));
    fetchMock.mockRejectedValueOnce(new Error('transient timeout'));
    fetchMock.mockResolvedValueOnce(jsonRes(facetRes));

    window.history.replaceState(null, '', '/?s=%CE%BA%CF%81%CE%AD%CE%BC%CE%B1');
    document.body.innerHTML = '<div id="eureka-search-results" data-query="κρέμα"></div>';
    const cfg = makeConfig({ isResultsPage: true });
    initResults(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    await vi.waitFor(() => expect(document.querySelectorAll('.es-grid .es-card')).toHaveLength(2));

    const drawer = document.querySelector<HTMLDialogElement>('dialog.es-drawer')!;
    const searchInput = document.querySelector<HTMLInputElement>('#es-results-q')!;
    drawer.showModal();
    expect(drawer.hasAttribute('open')).toBe(true);

    // Toggle checkbox inside drawer -> drawer must remain same mounted element and stay open
    const drawerCb = drawer.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    drawerCb.checked = true;
    drawerCb.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(document.querySelector('dialog.es-drawer')).toBe(drawer);
    expect(drawer.hasAttribute('open')).toBe(true);
    expect(document.querySelector('#es-results-q')).toBe(searchInput);

    // Next filter fails -> shows alert banner with retry button instead of failing silently
    const sort = document.querySelector<HTMLSelectElement>('.es-sort')!;
    sort.value = 'newest';
    sort.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.querySelector('.es-banner-error[role="alert"]')).not.toBeNull());

    document.querySelector<HTMLButtonElement>('.es-banner-error button')!.click();
    await vi.waitFor(() => expect(document.querySelector('.es-banner-error')).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('Telemetry & Shadow mode', () => {
  const readBlob = (blob: Blob) =>
    new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.readAsText(blob);
    });

  it('sends search & click telemetry with position and ephemeral token without touching cookies/storage', async () => {
    const beacons: string[] = [];
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: vi.fn((_url: string, blob: Blob) => {
        void readBlob(blob).then((t) => beacons.push(t));
        return true;
      }),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonRes({
        q: 'κρέμα',
        found: 1,
        page: 1,
        took_ms: 2,
        hits: [{ id: '42', display_title: 'Κρέμα', url: '/p/42', price: 12, on_sale: false, in_stock: true }],
        facets: [],
      }),
    );

    document.body.innerHTML = '<div id="eureka-search-results" data-query="κρέμα"></div>';
    window.history.replaceState(null, '', '/?s=%CE%BA%CF%81%CE%AD%CE%BC%CE%B1');
    const cfg = makeConfig({ isResultsPage: true, analyticsEnabled: true });
    initResults(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    await vi.waitFor(() => expect(document.querySelectorAll('.es-grid .es-card')).toHaveLength(1));
    await vi.waitFor(() => expect(beacons).toHaveLength(1));
    const searchEv = JSON.parse(beacons[0]!);
    expect(searchEv).toMatchObject({ key: 'pub_test', type: 'search', q: 'κρέμα', found: 1 });
    expect(typeof searchEv.token).toBe('string');

    const card = document.querySelector<HTMLAnchorElement>('.es-grid .es-card')!;
    card.addEventListener('click', (e) => e.preventDefault());
    card.click();
    await vi.waitFor(() => expect(beacons).toHaveLength(2));
    const clickEv = JSON.parse(beacons[1]!);
    expect(clickEv).toMatchObject({ type: 'click', q: 'κρέμα', product_id: '42', position: 1, token: searchEv.token });
    expect(document.cookie).toBe('');
    expect(window.localStorage?.length ?? 0).toBe(0);
  });

  it('shadow mode runs silent background search + event without binding overlay or results UI', async () => {
    const beacons: string[] = [];
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: vi.fn((_url: string, blob: Blob) => {
        void readBlob(blob).then((t) => beacons.push(t));
        return true;
      }),
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonRes({ q: 'antiliaki', found: 4, page: 1, hits: [], took_ms: 2 }),
    );
    document.body.innerHTML = '<form><input type="search" name="s"></form><div id="eureka-search-results">original</div>';

    boot(makeConfig({ shadowMode: true, initialQuery: 'antiliaki', analyticsEnabled: true }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(beacons).toHaveLength(1));
    expect(JSON.parse(beacons[0]!)).toMatchObject({ type: 'search', q: 'antiliaki', found: 4 });
    expect(document.querySelector('input[name="s"]')?.getAttribute('data-es-bound')).toBeNull();
    expect(document.querySelector('#eureka-search-results')?.textContent).toBe('original');
  });

  it('builds variants.{...} co-occurrence filter when variationAttributes are set and sends native_found + lang', async () => {
    const state: FilterState = {
      q: 'μπλούζα',
      categories: [],
      brands: [],
      attributes: { color: ['Μαύρο'], size: ['M'], material: ['Cotton'] },
      inStock: true,
      onSale: false,
      sort: 'rating_desc',
      page: 1,
    };
    expect(buildFilterBy(state, ['color', 'size'])).toBe(
      'facet_attributes.material:[`Cotton`] && variants.{color:[`Μαύρο`] && size:[`M`] && in_stock:=true}',
    );

    const beacons: string[] = [];
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: vi.fn((_url: string, blob: Blob) => {
        void readBlob(blob).then((t) => beacons.push(t));
        return true;
      }),
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ q: 'cream', found: 7, page: 1, hits: [], took_ms: 1 }));
    boot(makeConfig({ shadowMode: true, lang: 'en_US', nativeFound: 0, initialQuery: 'cream', analyticsEnabled: true }));
    await vi.waitFor(() => expect(beacons).toHaveLength(1));
    expect(new URL(String(fetchMock.mock.calls[0]![0])).searchParams.get('lang')).toBe('en_US');
    expect(JSON.parse(beacons[0]!)).toMatchObject({ type: 'search', q: 'cream', found: 7, native_found: 0 });
  });

  it('renders Add-to-Cart, SKU, rating, facet Show more/labels, and zero-result recovery', async () => {
    const manyBrands = Array.from({ length: 12 }, (_, i) => ({ value: `Brand ${i + 1}`, count: 10 - i }));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const s = String(url);
      if (s.includes('add_to_cart')) return jsonRes({ fragments: {} });
      if (s.includes('q=empty')) {
        return jsonRes({
          q: 'empty',
          found: 0,
          page: 1,
          hits: [],
          fallback_hits: [{ id: '9', display_title: 'Popular Cream', url: '/p/9', price: 14, on_sale: false, in_stock: true }],
          facets: [],
          took_ms: 1,
        });
      }
      return jsonRes({
        q: 'κρέμα',
        found: 2,
        page: 1,
        took_ms: 2,
        hits: [
          { id: '1', product_id: '1', product_type: 'simple', sku: 'SKU-1', rating: 4.8, review_count: 12, display_title: 'Simple Cream', url: '/p/1', price: 15, on_sale: false, in_stock: true },
          { id: '2', product_id: '2', product_type: 'variable', display_title: 'Variable Cream', url: '/p/2', price: 20, on_sale: false, in_stock: true },
        ],
        facets: [
          { field: 'facet_brand', counts: manyBrands },
          { field: 'facet_attributes.color', counts: [{ value: 'Μαύρο', count: 2 }] },
        ],
      });
    });

    window.history.replaceState(null, '', '/?s=%CE%BA%CF%81%CE%AD%CE%BC%CE%B1');
    document.body.innerHTML = '<div id="eureka-search-results" data-query="κρέμα"></div>';
    const cfg = makeConfig({
      isResultsPage: true,
      ajaxUrl: '/?wc-ajax=%%endpoint%%',
      showAddToCart: true,
      showSku: true,
      showRating: true,
      attributeLabels: { color: 'Χρώμα' },
    });
    initResults(cfg, new SearchClient(cfg.gatewayUrl, cfg.publicKey, 1500));

    await vi.waitFor(() => expect(document.querySelectorAll('.es-grid .es-card')).toHaveLength(2));
    expect(document.querySelector('.es-card-sku')?.textContent).toContain('SKU-1');
    expect(document.querySelector('.es-rating')?.textContent).toContain('4.8');
    expect(document.querySelector('.es-facets')?.textContent).toContain('Χρώμα');

    // Facet "Show more" expands from 8 -> 12
    const moreBtn = document.querySelector<HTMLButtonElement>('.es-facets .es-facet-more')!;
    expect(document.querySelectorAll('.es-facets input[data-facet-id^="facet_brand:"]')).toHaveLength(8);
    moreBtn.click();
    expect(document.querySelectorAll('.es-facets input[data-facet-id^="facet_brand:"]')).toHaveLength(12);

    // AJAX Add-to-Cart button on simple product, link on variable product
    const atcBtn = document.querySelector<HTMLButtonElement>('button.es-atc-btn')!;
    expect(document.querySelector('a.es-atc-link')).not.toBeNull();
    atcBtn.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/?wc-ajax=add_to_cart', expect.anything()));

    // Zero-result recovery renders fallback_hits
    const qIn = document.querySelector<HTMLInputElement>('#es-results-q')!;
    qIn.value = 'empty';
    document.querySelector<HTMLFormElement>('.es-results-form')!.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(document.querySelector('.es-zero-recovery')).not.toBeNull());
    expect(document.querySelector('.es-zero-recovery')?.textContent).toContain('Popular Cream');
    window.localStorage?.clear?.();
  });

  it('auto-shows and highlights SKU on search cards when query matches hit.sku even if showSku is off', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonRes({
        q: '12043',
        found: 1,
        page: 1,
        took_ms: 1,
        hits: [{ id: '1', sku: '12043', display_title: 'TACTIX 410953', url: '/p/1', price: 11.9, on_sale: false, in_stock: true }],
        facets: [],
      }),
    );
    window.history.replaceState(null, '', '/?s=12043');
    document.body.innerHTML = '<div id="eureka-search-results" data-query="12043"></div>';
    initResults(makeConfig({ isResultsPage: true, showSku: false }), new SearchClient('https://search.example.gr', 'pub_test', 1500));
    await vi.waitFor(() => expect(document.querySelector('.es-card-sku')).not.toBeNull());
    expect(document.querySelector('.es-card-sku mark')?.textContent).toBe('12043');
  });
});
