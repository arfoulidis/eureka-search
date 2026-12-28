import { debounce, getRecentSearches, removeRecentSearch, saveRecentSearch, SearchClient } from './client';
import { el, isSafeUrl, MIC_PATH, BACK_PATH, renderBanner, renderProductCard, svgIcon, announcePolite } from './render';
import type { EurekaConfig, SearchResponse, TaxonomyHit } from './types';
import { createVoiceController, isVoiceSupported } from './voice';

const MOBILE_MQ = '(max-width: 767px)';
const TRACK_IDLE_MS = 1000;

export function initOverlay(cfg: EurekaConfig, client: SearchClient): void {
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(cfg.selector));
  if (!inputs.length) return;

  let modal: HTMLDialogElement | null = null;
  let modalInput: HTMLInputElement | null = null;
  let modalBody: HTMLElement | null = null;
  let modalVoiceCtrl: ReturnType<typeof createVoiceController> | null = null;
  let activeTriggerInput: HTMLInputElement | null = null;
  let suppressMobileFocusUntil = 0;
  let modalSeq = 0;
  let modalHistorySeq = 0;
  let modalGatewayFailed = false;

  // Delay overlay search telemetry until user pauses typing, clicks, or submits (avoids prefix spam).
  let trackTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingTrack: { q: string; found: number } | null = null;
  let lastTrackedQ = '';

  const flushSearchTrack = () => {
    if (trackTimer !== undefined) {
      clearTimeout(trackTimer);
      trackTimer = undefined;
    }
    if (!pendingTrack || cfg.analyticsEnabled === false) return;
    const { q, found } = pendingTrack;
    pendingTrack = null;
    if (!q || q === lastTrackedQ) return;
    lastTrackedQ = q;
    client.trackEvent({ type: 'search', q, found });
  };

  const scheduleSearchTrack = (q: string, found: number) => {
    if (trackTimer !== undefined) clearTimeout(trackTimer);
    if (!q || cfg.analyticsEnabled === false) {
      pendingTrack = null;
      return;
    }
    pendingTrack = { q, found };
    trackTimer = setTimeout(flushSearchTrack, TRACK_IDLE_MS);
  };

  const searchUrlFor = (q: string) => {
    const u = new URL(cfg.searchUrl || '/', window.location.origin);
    u.searchParams.set('s', q);
    return u.toString();
  };

  const renderPanelContent = (
    container: HTMLElement,
    query: string,
    res: SearchResponse | null,
    onPickQuery: (q: string) => void,
    setItems: (items: HTMLElement[]) => void,
  ) => {
    container.replaceChildren();
    const navItems: HTMLElement[] = [];

    if (!res) {
      container.appendChild(el('p', { class: 'es-empty' }, cfg.i18n.loading));
      setItems(navItems);
      return;
    }

    const banner = renderBanner(res, cfg);
    if (banner) container.appendChild(banner);
    if (res.redirect) {
      const cta = banner?.querySelector('a');
      if (cta instanceof HTMLElement) navItems.push(cta);
      setItems(navItems);
      return;
    }

    const recent = !query ? getRecentSearches() : [];
    const popular = res.popular_queries?.length ? res.popular_queries : cfg.popularQueries;
    const suggestions = res.suggestions ?? [];
    const cats = res.categories ?? [];
    const brands = res.brands ?? [];
    const hits = res.hits ?? [];
    const fallbackHits = res.fallback_hits ?? [];

    if (!query && !recent.length && !popular.length && !cats.length && !brands.length) {
      setItems(navItems);
      return;
    }

    if (query && !hits.length && !cats.length && !brands.length) {
      container.appendChild(el('p', { class: 'es-empty' }, cfg.i18n.noResults));
      if (popular.length) {
        const list = el('div', { class: 'es-sug-list' });
        for (const pq of popular.slice(0, 5)) {
          const btn = el('button', { type: 'button', class: 'es-sug' }, pq);
          btn.addEventListener('click', () => onPickQuery(pq));
          navItems.push(btn);
          list.appendChild(btn);
        }
        container.appendChild(el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, cfg.i18n.popular), list));
      }
      if (fallbackHits.length) {
        const list = el('div', { class: 'es-ov-products' });
        for (const fh of fallbackHits.slice(0, 4)) {
          const card = renderProductCard(fh, '', cfg, true);
          navItems.push(card);
          list.appendChild(card);
        }
        container.appendChild(
          el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, cfg.i18n.zeroFallbackHeading || cfg.i18n.products), list),
        );
      }
      announcePolite(cfg.i18n.noResults);
      setItems(navItems);
      return;
    }

    const cols = el('div', { class: 'es-ov-cols' });
    const left = el('div', { class: 'es-ov-left' });
    let hasLeft = false;

    if (!query && recent.length) {
      hasLeft = true;
      const list = el('div', { class: 'es-sug-list' });
      for (const rq of recent) {
        const wrap = el('span', { class: 'es-recent-chip' });
        const btn = el('button', { type: 'button', class: 'es-sug' }, rq);
        btn.addEventListener('click', () => onPickQuery(rq));
        const rm = el('button', { type: 'button', class: 'es-recent-rm', 'aria-label': `${cfg.i18n.clear}: ${rq}` }, '×');
        rm.addEventListener('click', (e) => {
          e.stopPropagation();
          removeRecentSearch(rq);
          wrap.remove();
        });
        navItems.push(btn);
        wrap.append(btn, rm);
        list.appendChild(wrap);
      }
      left.appendChild(el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, cfg.i18n.recent || 'Recent'), list));
    }

    if (!query && popular.length) {
      hasLeft = true;
      const list = el('div', { class: 'es-sug-list' });
      for (const pq of popular.slice(0, 6)) {
        const btn = el('button', { type: 'button', class: 'es-sug' }, pq);
        btn.addEventListener('click', () => onPickQuery(pq));
        navItems.push(btn);
        list.appendChild(btn);
      }
      left.appendChild(el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, cfg.i18n.popular), list));
    }

    if (query && suggestions.length) {
      hasLeft = true;
      const list = el('div', { class: 'es-sug-list' });
      for (const sq of suggestions) {
        const btn = el('button', { type: 'button', class: 'es-sug' }, sq);
        btn.addEventListener('click', () => onPickQuery(sq));
        navItems.push(btn);
        list.appendChild(btn);
      }
      left.appendChild(el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, cfg.i18n.suggestions || cfg.i18n.popular), list));
    }

    const addTaxoGroup = (title: string, items: TaxonomyHit[]) => {
      if (!items.length) return;
      hasLeft = true;
      const ul = el('ul', { class: 'es-tax-list' });
      for (const t of items) {
        const a = el(
          'a',
          { class: 'es-tax-link', href: isSafeUrl(t.url) ? t.url : '#' },
          el('span', null, t.display_name),
          el('span', { class: 'es-count' }, String(t.product_count)),
        );
        navItems.push(a);
        ul.appendChild(el('li', null, a));
      }
      left.appendChild(el('div', { class: 'es-ov-group' }, el('h3', { class: 'es-ov-heading' }, title), ul));
    };

    addTaxoGroup(cfg.i18n.categories, cats);
    addTaxoGroup(cfg.i18n.brands, brands);

    if (hasLeft) cols.appendChild(left);

    if (hits.length) {
      const right = el('div', { class: 'es-ov-right' });
      right.appendChild(el('h3', { class: 'es-ov-heading' }, cfg.i18n.products));
      const list = el('div', { class: 'es-ov-products' });
      hits.forEach((h, idx) => {
        const card = renderProductCard(h, res.q || query, cfg, true);
        card.addEventListener('click', () => {
          flushSearchTrack();
          if (query) saveRecentSearch(res.q || query);
          if (cfg.analyticsEnabled !== false && query) {
            client.trackEvent({ type: 'click', q: res.q || query, product_id: h.product_id ?? h.id, position: idx + 1 });
          }
        });
        navItems.push(card);
        list.appendChild(card);
      });
      right.appendChild(list);
      if (res.found > hits.length && query) {
        const viewAll = el(
          'a',
          { class: 'es-view-all', href: searchUrlFor(query) },
          cfg.i18n.viewAll.replace('%d', String(res.found)),
        );
        viewAll.addEventListener('click', () => saveRecentSearch(query));
        navItems.push(viewAll);
        right.appendChild(viewAll);
      }
      cols.appendChild(right);
      announcePolite(cfg.i18n.resultsCount.replace('%d', String(res.found)));
    }

    container.appendChild(cols);
    setItems(navItems);
  };

  const ensureModal = () => {
    if (modal) return modal;
    const titleId = 'es-modal-title';
    const inputId = 'es-modal-input';
    const input = el('input', {
      id: inputId,
      type: 'search',
      name: 's',
      class: 'es-modal-input',
      placeholder: cfg.i18n.searchPlaceholder,
      autocomplete: 'off',
      autofocus: true,
    });
    const backBtn = el(
      'button',
      { type: 'button', class: 'es-icon-btn es-modal-back', 'aria-label': cfg.i18n.close },
      svgIcon(BACK_PATH),
    );
    const closeModal = () => {
      suppressMobileFocusUntil = Date.now() + 400;
      modal?.close();
    };
    backBtn.addEventListener('click', closeModal);

    const form = el('form', { class: 'es-modal-form', action: cfg.searchUrl || '/', method: 'get' },
      el('label', { for: inputId, class: 'es-sr-only' }, cfg.i18n.searchLabel),
      input,
    );

    if (isVoiceSupported()) {
      const mic = el('button', { type: 'button', class: 'es-icon-btn es-mic-btn', 'aria-label': cfg.i18n.voiceStart, 'aria-pressed': 'false' }, svgIcon(MIC_PATH));
      modalVoiceCtrl = createVoiceController(
        (text, isFinal) => {
          input.value = text;
          runModalSearch(text);
          if (isFinal) mic.focus();
        },
        (active) => {
          mic.setAttribute('aria-pressed', active ? 'true' : 'false');
          mic.setAttribute('aria-label', active ? cfg.i18n.voiceStop : cfg.i18n.voiceStart);
          mic.classList.toggle('is-listening', active);
        },
        cfg.locale.replace('_', '-') || 'el-GR',
      );
      mic.addEventListener('click', () => modalVoiceCtrl?.toggle());
      form.appendChild(mic);
    }

    const header = el('div', { class: 'es-modal-head' },
      el('h1', { id: titleId, class: 'es-sr-only' }, cfg.i18n.searchLabel),
      backBtn,
      form,
    );
    const body = el('div', { class: 'es-modal-body' });

    const dlg = el('dialog', { class: 'es-modal', closedby: 'closerequest', 'aria-labelledby': titleId }, header, body);
    dlg.addEventListener('cancel', () => {
      suppressMobileFocusUntil = Date.now() + 400;
    });
    dlg.addEventListener('close', () => {
      suppressMobileFocusUntil = Date.now() + 400;
      modalVoiceCtrl?.stop();
      if (activeTriggerInput) {
        activeTriggerInput.value = input.value;
        activeTriggerInput.blur();
      }
      const seq = modalHistorySeq;
      modalHistorySeq = 0;
      if (seq !== 0 && window.history.state?.esModal === seq) {
        window.history.back();
      }
    });
    window.addEventListener('popstate', () => {
      if (dlg.open && modalHistorySeq !== 0 && window.history.state?.esModal !== modalHistorySeq) {
        modalHistorySeq = 0;
        suppressMobileFocusUntil = Date.now() + 400;
        dlg.close();
      }
    });

    const runModalSearch = debounce(async (q: string) => {
      const trimmed = q.trim();
      try {
        const res = await client.search('overlay', { q: trimmed, perPage: trimmed ? 6 : 0, taxonomies: true, fallback: Boolean(trimmed) });
        modalGatewayFailed = false;
        scheduleSearchTrack(trimmed ? (res.q || trimmed) : '', res.found);
        renderPanelContent(body, trimmed, res, (picked) => {
          input.value = picked;
          runModalSearch(picked);
        }, () => {});
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || err === 'superseded') return;
        modalGatewayFailed = true;
      }
    }, 90);

    input.addEventListener('input', () => runModalSearch(input.value));
    form.addEventListener('submit', () => {
      flushSearchTrack();
      if (input.value.trim()) saveRecentSearch(input.value.trim());
      if (activeTriggerInput) activeTriggerInput.value = input.value;
      if (modalGatewayFailed && !form.querySelector('input[name="eureka_fallback"]')) {
        form.appendChild(el('input', { type: 'hidden', name: 'eureka_fallback', value: '1' }));
      }
    });

    document.body.appendChild(dlg);
    modal = dlg;
    modalInput = input;
    modalBody = body;
    return dlg;
  };

  const openModalFor = async (trigger: HTMLInputElement) => {
    activeTriggerInput = trigger;
    const dlg = ensureModal();
    if (!dlg.open) {
      // Blur trigger before showModal() so closing the dialog never restores focus back onto it.
      trigger.blur();
      dlg.showModal();
      try {
        const seq = ++modalSeq;
        window.history.pushState({ ...(window.history.state || {}), esModal: seq }, '');
        modalHistorySeq = seq;
      } catch {
        modalHistorySeq = 0;
      }
    }
    if (modalInput) {
      modalInput.value = trigger.value;
      modalInput.focus();
    }
    const q = trigger.value.trim();
    try {
      const res = await client.search('overlay', { q, perPage: q ? 6 : 0, taxonomies: true, fallback: Boolean(q) });
      if (modalBody) {
        renderPanelContent(modalBody, q, res, (picked) => {
          if (modalInput) {
            modalInput.value = picked;
            modalInput.dispatchEvent(new Event('input'));
          }
        }, () => {});
      }
    } catch {
      // silent in empty focus
    }
  };

  for (const input of inputs) {
    if (input.dataset.esBound === '1') continue;
    input.dataset.esBound = '1';
    input.setAttribute('autocomplete', 'off');

    const form = input.closest('form');
    const host = form ?? input.parentElement;
    if (!host) continue;
    host.classList.add('es-form-anchor');
    if (form?.parentElement) {
      form.parentElement.classList.add('es-host-wrap');
    }
    if (form?.classList.contains('woodmart-ajax-search')) {
      form.classList.remove('woodmart-ajax-search');
    }
    // Neutralize pre-bound theme autocomplete handlers (e.g. WoodMart devbridgeAutocomplete)
    const jq = (window as unknown as { jQuery?: (el: Element) => { autocomplete?: (cmd: string) => void; off?: (ev: string) => void } }).jQuery;
    if (typeof jq === 'function') {
      try {
        const $in = jq(input);
        $in.autocomplete?.('dispose');
        $in.off?.('.autocomplete');
      } catch {
        // ignore if theme uses a different plugin
      }
    }

    let gatewayFailed = false;
    let navItems: HTMLElement[] = [];
    let activeIdx = -1;
    let open = false;

    const panel = el('div', { class: 'es-overlay', role: 'region', 'aria-label': cfg.i18n.products, hidden: true });
    host.appendChild(panel);

    const setActive = (next: number) => {
      if (!navItems.length) {
        activeIdx = -1;
        return;
      }
      if (activeIdx >= 0 && navItems[activeIdx]) navItems[activeIdx]!.classList.remove('is-active');
      activeIdx = next < 0 ? navItems.length - 1 : next >= navItems.length ? 0 : next;
      const cur = navItems[activeIdx]!;
      cur.classList.add('is-active');
      cur.scrollIntoView?.({ block: 'nearest' });
    };

    const clampOverlay = () => {
      if (!open) return;
      panel.style.insetInlineStart = '0px';
      const rect = panel.getBoundingClientRect();
      const vw = document.documentElement.clientWidth || window.innerWidth;
      if (!vw || !rect.width) return;
      const pad = 12;
      if (rect.right > vw - pad) {
        const shift = Math.max(-rect.left + pad, vw - pad - rect.right);
        panel.style.insetInlineStart = `${Math.round(shift)}px`;
      } else if (rect.left < pad) {
        panel.style.insetInlineStart = `${Math.round(pad - rect.left)}px`;
      }
    };

    const showPanel = () => {
      if (!open) {
        open = true;
        panel.hidden = false;
        input.setAttribute('aria-expanded', 'true');
      }
      clampOverlay();
    };

    const hidePanel = () => {
      if (!open) return;
      open = false;
      panel.hidden = true;
      activeIdx = -1;
      input.setAttribute('aria-expanded', 'false');
    };

    input.setAttribute('aria-expanded', 'false');

    // Voice button on desktop input when SpeechRecognition is supported
    if (isVoiceSupported() && input.parentElement) {
      const mic = el('button', { type: 'button', class: 'es-icon-btn es-mic-inline', 'aria-label': cfg.i18n.voiceStart, 'aria-pressed': 'false' }, svgIcon(MIC_PATH));
      const voice = createVoiceController(
        (text, isFinal) => {
          input.value = text;
          runQuery(text);
          if (isFinal) input.focus();
        },
        (active) => {
          mic.setAttribute('aria-pressed', active ? 'true' : 'false');
          mic.setAttribute('aria-label', active ? cfg.i18n.voiceStop : cfg.i18n.voiceStart);
          mic.classList.toggle('is-listening', active);
        },
        cfg.locale.replace('_', '-') || 'el-GR',
      );
      mic.addEventListener('click', (e) => {
        e.preventDefault();
        voice.toggle();
      });
      input.insertAdjacentElement('afterend', mic);
    }

    const executeQuery = async (q: string) => {
      const trimmed = q.trim();
      try {
        const res = await client.search('overlay', { q: trimmed, perPage: trimmed ? 6 : 0, taxonomies: true, fallback: Boolean(trimmed) });
        gatewayFailed = false;
        activeIdx = -1;
        scheduleSearchTrack(trimmed ? (res.q || trimmed) : '', res.found);
        renderPanelContent(
          panel,
          trimmed,
          res,
          (picked) => {
            input.value = picked;
            executeQuery(picked);
            input.focus();
          },
          (items) => {
            navItems = items;
          },
        );
        if (panel.childElementCount > 0) showPanel();
        else hidePanel();
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || err === 'superseded') return;
        gatewayFailed = true;
        hidePanel();
      }
    };

    const runQuery = debounce((q: string) => {
      void executeQuery(q);
    }, 90);

    input.addEventListener('focus', () => {
      if (window.matchMedia?.(MOBILE_MQ).matches) {
        if (Date.now() < suppressMobileFocusUntil) {
          input.blur();
          return;
        }
        void openModalFor(input);
        return;
      }
      void executeQuery(input.value);
    });

    input.addEventListener('input', () => {
      if (window.matchMedia?.(MOBILE_MQ).matches) return;
      runQuery(input.value);
    });

    input.addEventListener('keydown', (e) => {
      if (!open) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(activeIdx - 1);
      } else if (e.key === 'Enter' && activeIdx >= 0 && navItems[activeIdx]) {
        e.preventDefault();
        navItems[activeIdx]!.click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        hidePanel();
      }
    });

    document.addEventListener('pointerdown', (e) => {
      if (open && !host.contains(e.target as Node)) hidePanel();
    });

    window.addEventListener('resize', clampOverlay, { passive: true });

    if (form) {
      form.addEventListener('submit', () => {
        flushSearchTrack();
        if (input.value.trim()) saveRecentSearch(input.value.trim());
        if (gatewayFailed && !form.querySelector('input[name="eureka_fallback"]')) {
          form.appendChild(el('input', { type: 'hidden', name: 'eureka_fallback', value: '1' }));
        }
      });
    }
  }
}
