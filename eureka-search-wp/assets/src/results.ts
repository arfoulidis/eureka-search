import { SearchClient } from './client';
import { buildFilterBy, parseUrlState, serializeUrlState } from './highlight';
import { announcePolite, CLOSE_PATH, el, MIC_PATH, renderBanner, renderProductCard, SEARCH_PATH, svgIcon, wireDialogLightDismiss } from './render';
import type { EurekaConfig, FacetGroup, FilterState, SearchResponse, SortKey } from './types';
import { createVoiceController, isVoiceSupported } from './voice';

const PER_PAGE = 24;
const MAX_QUERY_DEPTH = 250;

export function initResults(cfg: EurekaConfig, client: SearchClient): void {
  const mount = document.querySelector<HTMLElement>(cfg.resultsMount || '#eureka-search-results');
  if (!mount) return;

  let state: FilterState = parseUrlState(window.location.search, mount.dataset.query ?? '');
  let hasLoadedOnce = false;
  let shellMounted = false;

  const fallbackRedirect = () => {
    const u = new URL(window.location.href);
    if (u.searchParams.has('eureka_fallback')) return;
    u.searchParams.set('eureka_fallback', '1');
    window.location.replace(u.toString());
  };

  const toggleArr = (arr: string[], val: string): string[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const updateState = (patch: Partial<FilterState>, pushHistory = true) => {
    state = { ...state, ...patch };
    if (pushHistory) {
      window.history.pushState(null, '', serializeUrlState(state));
    }
    void load();
  };

  const facetLabel = (field: string): string => {
    if (field === 'facet_categories') return cfg.i18n.categories;
    if (field === 'facet_brand') return cfg.i18n.brands;
    const raw = field.replace(/^facet_attributes\./, '').replace(/[_-]+/g, ' ');
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  };

  const buildFacetSections = (facets: FacetGroup[]): HTMLElement[] => {
    const sections: HTMLElement[] = [];

    const inStockFacet = facets.find((f) => f.field === 'in_stock');
    const onSaleFacet = facets.find((f) => f.field === 'on_sale');
    const inStockCnt = inStockFacet?.counts.find((c) => c.value === 'true')?.count;
    const onSaleCnt = onSaleFacet?.counts.find((c) => c.value === 'true')?.count;
    const showInStock = Boolean(inStockFacet && (state.inStock || (inStockCnt ?? 0) > 0));
    const showOnSale = Boolean(onSaleFacet && (state.onSale || (onSaleCnt ?? 0) > 0));
    if (showInStock || showOnSale) {
      const box = el('div', { class: 'es-facet-group' });
      if (showInStock) {
        const cb = el('input', { type: 'checkbox', checked: state.inStock, 'data-facet-id': 'in_stock' });
        cb.addEventListener('change', () => updateState({ inStock: cb.checked, page: 1 }));
        box.appendChild(el('label', { class: 'es-check' }, cb, el('span', null, cfg.i18n.inStock), inStockCnt !== undefined ? el('span', { class: 'es-count' }, String(inStockCnt)) : null));
      }
      if (showOnSale) {
        const cb = el('input', { type: 'checkbox', checked: state.onSale, 'data-facet-id': 'on_sale' });
        cb.addEventListener('change', () => updateState({ onSale: cb.checked, page: 1 }));
        box.appendChild(el('label', { class: 'es-check' }, cb, el('span', null, cfg.i18n.onSale), onSaleCnt !== undefined ? el('span', { class: 'es-count' }, String(onSaleCnt)) : null));
      }
      sections.push(box);
    }

    const priceFacet = facets.find((f) => f.field === 'price' && f.stats);
    if (priceFacet?.stats) {
      const sMin = Math.floor(priceFacet.stats.min ?? 0);
      const sMax = Math.ceil(priceFacet.stats.max ?? 1000);
      const minIn = el('input', { type: 'number', class: 'es-price-in', placeholder: String(sMin), 'aria-label': cfg.i18n.minPrice, value: state.minPrice ?? '' });
      const maxIn = el('input', { type: 'number', class: 'es-price-in', placeholder: String(sMax), 'aria-label': cfg.i18n.maxPrice, value: state.maxPrice ?? '' });
      const range = el('input', { type: 'range', class: 'es-price-range', min: String(sMin), max: String(Math.max(sMin, sMax)), value: String(state.maxPrice ?? sMax), 'aria-label': cfg.i18n.maxPrice });
      range.addEventListener('input', () => { maxIn.value = range.value; });
      range.addEventListener('change', () => updateState({ maxPrice: Number(range.value), page: 1 }));

      const applyPrice = () => {
        const minPrice = minIn.value !== '' ? Number(minIn.value) : undefined;
        const maxPrice = maxIn.value !== '' ? Number(maxIn.value) : undefined;
        updateState({ minPrice, maxPrice, page: 1 });
      };
      const applyBtn = el('button', { type: 'button', class: 'es-btn-sec' }, cfg.i18n.apply);
      applyBtn.addEventListener('click', applyPrice);

      sections.push(
        el(
          'fieldset',
          { class: 'es-facet-group' },
          el('legend', null, `${cfg.i18n.price} (${cfg.currencySymbol})`),
          el('div', { class: 'es-price-row' }, minIn, el('span', null, '–'), maxIn, applyBtn),
          range,
        ),
      );
    }

    for (const fg of facets) {
      if (fg.field === 'in_stock' || fg.field === 'on_sale' || fg.field === 'price' || !fg.counts.length) continue;
      const fs = el('fieldset', { class: 'es-facet-group' }, el('legend', null, facetLabel(fg.field)));
      const attrKey = fg.field.startsWith('facet_attributes.') ? fg.field.slice('facet_attributes.'.length) : null;

      for (const c of fg.counts.slice(0, 12)) {
        const selected = fg.field === 'facet_categories'
          ? state.categories.includes(c.value)
          : fg.field === 'facet_brand'
            ? state.brands.includes(c.value)
            : Boolean(attrKey && state.attributes[attrKey]?.includes(c.value));

        const cb = el('input', { type: 'checkbox', checked: selected, 'data-facet-id': `${fg.field}:${c.value}` });
        cb.addEventListener('change', () => {
          if (fg.field === 'facet_categories') {
            updateState({ categories: toggleArr(state.categories, c.value), page: 1 });
          } else if (fg.field === 'facet_brand') {
            updateState({ brands: toggleArr(state.brands, c.value), page: 1 });
          } else if (attrKey) {
            const next = toggleArr(state.attributes[attrKey] ?? [], c.value);
            const attrs = { ...state.attributes };
            if (next.length) attrs[attrKey] = next;
            else delete attrs[attrKey];
            updateState({ attributes: attrs, page: 1 });
          }
        });
        fs.appendChild(el('label', { class: 'es-check' }, cb, el('span', null, c.value), el('span', { class: 'es-count' }, String(c.count))));
      }
      sections.push(fs);
    }

    return sections;
  };

  const renderChips = (): HTMLElement | null => {
    const chips: HTMLElement[] = [];
    const addChip = (label: string, onRemove: () => void) => {
      const btn = el('button', { type: 'button', class: 'es-chip' }, `${label} ×`);
      btn.addEventListener('click', onRemove);
      chips.push(btn);
    };

    for (const c of state.categories) addChip(c, () => updateState({ categories: state.categories.filter((x) => x !== c), page: 1 }));
    for (const b of state.brands) addChip(b, () => updateState({ brands: state.brands.filter((x) => x !== b), page: 1 }));
    for (const [k, vals] of Object.entries(state.attributes)) {
      for (const v of vals) {
        addChip(`${k}: ${v}`, () => {
          const next = (state.attributes[k] ?? []).filter((x) => x !== v);
          const attrs = { ...state.attributes };
          if (next.length) attrs[k] = next;
          else delete attrs[k];
          updateState({ attributes: attrs, page: 1 });
        });
      }
    }
    if (state.inStock) addChip(cfg.i18n.inStock, () => updateState({ inStock: false, page: 1 }));
    if (state.onSale) addChip(cfg.i18n.onSale, () => updateState({ onSale: false, page: 1 }));
    if (state.minPrice !== undefined || state.maxPrice !== undefined) {
      addChip(`${cfg.i18n.price}: ${state.minPrice ?? 0}–${state.maxPrice ?? '∞'}`, () => updateState({ minPrice: undefined, maxPrice: undefined, page: 1 }));
    }
    if (!chips.length) return null;

    const clear = el('button', { type: 'button', class: 'es-chip-clear' }, cfg.i18n.clearFilters);
    clear.addEventListener('click', () => updateState({ categories: [], brands: [], attributes: {}, inStock: false, onSale: false, minPrice: undefined, maxPrice: undefined, page: 1 }));
    chips.push(clear);
    return el('div', { class: 'es-chips' }, ...chips);
  };

  // Persistent shell elements (never recreated on filter/sort/page changes so drawer stays open and focus is preserved)
  const drawerTitleId = 'es-drawer-title';
  const drawerBody = el('div', { class: 'es-drawer-body' });
  const drawer = el('dialog', { class: 'es-drawer', closedby: 'any', 'aria-labelledby': drawerTitleId },
    el('div', { class: 'es-drawer-head' },
      el('h2', { id: drawerTitleId }, cfg.i18n.filters),
      el('button', { type: 'button', class: 'es-icon-btn', 'aria-label': cfg.i18n.close }, svgIcon(CLOSE_PATH)),
    ),
    drawerBody,
  );
  drawer.querySelector('.es-icon-btn')?.addEventListener('click', () => drawer.close());
  wireDialogLightDismiss(drawer);

  const searchId = 'es-results-q';
  const input = el('input', { id: searchId, type: 'search', class: 'es-results-input', value: state.q, placeholder: cfg.i18n.searchPlaceholder });
  const clearBtn = el('button', { type: 'button', class: 'es-icon-btn es-clear-btn', 'aria-label': cfg.i18n.clear, hidden: !state.q }, svgIcon(CLOSE_PATH));
  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.hidden = true;
    input.focus();
    if (state.q) updateState({ q: '', page: 1 });
  });
  input.addEventListener('input', () => {
    clearBtn.hidden = !input.value;
  });
  const submitBtn = el('button', { type: 'submit', class: 'es-icon-btn es-submit-btn', 'aria-label': cfg.i18n.searchLabel }, svgIcon(SEARCH_PATH));
  const searchForm = el('form', { class: 'es-results-form' },
    el('label', { for: searchId, class: 'es-sr-only' }, cfg.i18n.searchLabel),
    input,
    clearBtn,
    submitBtn,
  );
  if (isVoiceSupported()) {
    const mic = el('button', { type: 'button', class: 'es-icon-btn es-mic-btn', 'aria-label': cfg.i18n.voiceStart, 'aria-pressed': 'false' }, svgIcon(MIC_PATH));
    const voice = createVoiceController(
      (text, isFinal) => {
        input.value = text;
        clearBtn.hidden = !text;
        if (isFinal && text) updateState({ q: text, page: 1 });
      },
      (active) => {
        mic.setAttribute('aria-pressed', active ? 'true' : 'false');
        mic.classList.toggle('is-listening', active);
      },
      cfg.locale.replace('_', '-') || 'el-GR',
    );
    mic.addEventListener('click', () => voice.toggle());
    searchForm.insertBefore(mic, submitBtn);
  }
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    updateState({ q: input.value.trim(), page: 1 });
  });

  const sortSelect = el('select', { class: 'es-sort', 'aria-label': cfg.i18n.sortLabel },
    el('option', { value: 'relevance' }, cfg.i18n.sortRelevance),
    el('option', { value: 'price_asc' }, cfg.i18n.sortPriceAsc),
    el('option', { value: 'price_desc' }, cfg.i18n.sortPriceDesc),
    el('option', { value: 'newest' }, cfg.i18n.sortNewest),
  );
  sortSelect.addEventListener('change', () => updateState({ sort: sortSelect.value as SortKey, page: 1 }));

  const filterBtn = el('button', { type: 'button', class: 'es-btn-sec es-filters-btn' }, cfg.i18n.filters);
  filterBtn.addEventListener('click', () => drawer.showModal());

  const countEl = el('p', { class: 'es-results-count' });
  const toolbar = el('div', { class: 'es-toolbar' },
    searchForm,
    el('div', { class: 'es-toolbar-meta' }, countEl, filterBtn, sortSelect),
  );

  const chipsHost = el('div', { class: 'es-chips-host' });
  const aside = el('aside', { class: 'es-facets' });
  const mainCol = el('div', { class: 'es-results-main' });
  const layout = el('div', { class: 'es-results-layout' }, aside, mainCol);

  const ensureShell = () => {
    if (shellMounted) return;
    shellMounted = true;
    mount.replaceChildren(toolbar, chipsHost, layout, drawer);
  };

  const replaceFacetsPreservingFocus = (container: HTMLElement, facets: FacetGroup[]) => {
    const active = document.activeElement;
    const focusedKey = active instanceof HTMLElement && container.contains(active) ? active.getAttribute('data-facet-id') : null;
    container.replaceChildren(...buildFacetSections(facets));
    if (focusedKey) {
      const next = Array.from(container.querySelectorAll<HTMLElement>('[data-facet-id]')).find(
        (n) => n.getAttribute('data-facet-id') === focusedKey,
      );
      next?.focus();
    }
  };

  const renderView = (res: SearchResponse) => {
    ensureShell();
    const facets = res.facets ?? [];

    if (document.activeElement !== input) {
      input.value = state.q;
      clearBtn.hidden = !state.q;
    }
    sortSelect.value = state.sort;

    const countText = cfg.i18n.resultsCount.replace('%d', String(res.found));
    countEl.textContent = countText;

    const chips = renderChips();
    chipsHost.replaceChildren(...(chips ? [chips] : []));

    replaceFacetsPreservingFocus(aside, facets);
    replaceFacetsPreservingFocus(drawerBody, facets);

    const mainChildren: HTMLElement[] = [];
    const banner = renderBanner(res, cfg);
    if (banner) mainChildren.push(banner);

    if (res.hits.length) {
      const grid = el('div', { class: 'es-grid' });
      res.hits.forEach((h, idx) => {
        const card = renderProductCard(h, res.q || state.q, cfg, false);
        card.addEventListener('click', () => {
          if (cfg.analyticsEnabled !== false && state.q) {
            client.trackEvent({ type: 'click', q: res.q || state.q, product_id: h.id, position: (state.page - 1) * PER_PAGE + idx + 1 });
          }
        });
        grid.appendChild(card);
      });
      mainChildren.push(grid);
    } else if (!res.redirect) {
      mainChildren.push(el('p', { class: 'es-empty' }, cfg.i18n.noResults));
    }

    const rawPages = Math.ceil(res.found / PER_PAGE);
    const totalPages = state.q.trim() ? Math.min(rawPages, Math.floor(MAX_QUERY_DEPTH / PER_PAGE)) : rawPages;
    if (totalPages > 1) {
      const nav = el('nav', { class: 'es-pagination', 'aria-label': 'Pagination' });
      if (state.page > 1) {
        const prev = el('button', { type: 'button', class: 'es-page-btn' }, cfg.i18n.previous);
        prev.addEventListener('click', () => updateState({ page: state.page - 1 }));
        nav.appendChild(prev);
      }
      const start = Math.max(1, state.page - 2);
      const end = Math.min(totalPages, state.page + 2);
      for (let p = start; p <= end; p++) {
        const btn = el('button', { type: 'button', class: `es-page-btn ${p === state.page ? 'is-current' : ''}`, 'aria-current': p === state.page ? 'page' : false }, String(p));
        if (p !== state.page) btn.addEventListener('click', () => updateState({ page: p }));
        nav.appendChild(btn);
      }
      if (state.page < totalPages) {
        const next = el('button', { type: 'button', class: 'es-page-btn' }, cfg.i18n.next);
        next.addEventListener('click', () => updateState({ page: state.page + 1 }));
        nav.appendChild(next);
      }
      mainChildren.push(nav);
    }

    mainCol.replaceChildren(...mainChildren);
    announcePolite(countText);
  };

  const renderErrorBanner = () => {
    ensureShell();
    const existing = mainCol.querySelector('.es-banner-error');
    existing?.remove();
    const retryBtn = el('button', { type: 'button', class: 'es-btn-sec' }, cfg.i18n.retry || 'Retry');
    retryBtn.addEventListener('click', () => void load());
    const banner = el(
      'div',
      { class: 'es-banner es-banner-error', role: 'alert' },
      el('span', null, cfg.i18n.searchError || 'Temporary search error.'),
      retryBtn,
    );
    mainCol.prepend(banner);
  };

  const load = async () => {
    try {
      const filterBy = buildFilterBy(state);
      const res = await client.search('results', {
        q: state.q,
        page: state.page,
        perPage: PER_PAGE,
        sort: state.sort,
        filterBy: filterBy || undefined,
        facets: true,
      });
      hasLoadedOnce = true;
      if (state.q && cfg.analyticsEnabled !== false) {
        client.trackEvent({ type: 'search', q: res.q || state.q, found: res.found });
      }
      renderView(res);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || err === 'superseded') return;
      if (!hasLoadedOnce) {
        fallbackRedirect();
      } else {
        renderErrorBanner();
      }
    }
  };

  window.addEventListener('popstate', () => {
    if (!mount.isConnected) return;
    state = parseUrlState(window.location.search, mount.dataset.query ?? '');
    void load();
  });

  void load();
}
