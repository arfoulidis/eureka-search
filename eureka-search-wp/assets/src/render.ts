import { formatPrice, highlightTitle } from './highlight';
import type { EurekaConfig, SearchHit, SearchResponse } from './types';

export type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | undefined> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  }
  return node;
}

export function svgIcon(pathD: string, cls = 'es-ico'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

export const MIC_PATH = 'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8';
export const CLOSE_PATH = 'M18 6 6 18M6 6l12 12';
export const SEARCH_PATH = 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.35-4.35';

/** Allow only relative paths (`/foo`) or http(s) URLs; block javascript:, data:, protocol-relative //. */
export function isSafeUrl(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed || /[\r\n\t\0]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function renderProductCard(hit: SearchHit, query: string, cfg: EurekaConfig, compact = false): HTMLAnchorElement {
  const img = hit.image_url
    ? el('img', { src: hit.image_url, alt: hit.display_title, loading: 'lazy', decoding: 'async' })
    : el('span', { class: 'es-card-noimg', 'aria-hidden': 'true' });

  const media = el(
    'div',
    { class: 'es-card-media' },
    img,
    hit.on_sale && hit.discount_percent ? el('span', { class: 'es-badge-sale' }, `-${hit.discount_percent}%`) : null,
  );

  const priceRow = el(
    'div',
    { class: 'es-card-prices' },
    el('span', { class: 'es-price' }, formatPrice(hit.price, cfg.currencySymbol, cfg.currencyPos)),
    hit.on_sale && hit.regular_price && hit.regular_price > hit.price
      ? el('del', { class: 'es-price-reg' }, formatPrice(hit.regular_price, cfg.currencySymbol, cfg.currencyPos))
      : null,
  );

  const stock = el(
    'span',
    { class: `es-stock ${hit.in_stock ? 'is-in' : 'is-out'}` },
    hit.in_stock ? cfg.i18n.inStock : cfg.i18n.outOfStock,
  );

  const body = el(
    'div',
    { class: 'es-card-body' },
    hit.display_brand ? el('span', { class: 'es-card-brand' }, hit.display_brand) : null,
    el('span', { class: 'es-card-title' }, highlightTitle(hit.display_title, query)),
    priceRow,
    stock,
  );

  return el('a', { class: compact ? 'es-card es-card-compact' : 'es-card', href: isSafeUrl(hit.url) ? hit.url : '#' }, media, body);
}

export function renderBanner(res: SearchResponse, cfg: EurekaConfig): HTMLElement | null {
  if (res.redirect) {
    if (!isSafeUrl(res.redirect.url)) return null;
    return el(
      'div',
      { class: 'es-banner es-banner-redirect' },
      el('span', null, res.redirect.label || res.redirect.url),
      el('a', { class: 'es-btn-primary', href: res.redirect.url }, cfg.i18n.redirectCta),
    );
  }
  if (res.corrected_from && res.q && res.corrected_from.trim().toLowerCase() !== res.q.trim().toLowerCase()) {
    return el('div', { class: 'es-banner' }, cfg.i18n.didYouMean.replace('%s', res.q));
  }
  if (res.relaxed) {
    return el('div', { class: 'es-banner' }, cfg.i18n.relaxedNotice);
  }
  return null;
}

/** Light-dismiss pointer fallback when <dialog closedby="any"> is unsupported (Safari). */
export function wireDialogLightDismiss(dialog: HTMLDialogElement): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e)) dialog.close();
  });
}

let announcer: HTMLElement | null = null;
let announceTimer: ReturnType<typeof setTimeout> | undefined;

export function announcePolite(msg: string): void {
  if (!announcer) {
    announcer = el('div', { class: 'es-sr-only', 'aria-live': 'polite', 'aria-atomic': 'true' });
    document.body.appendChild(announcer);
  }
  if (announceTimer !== undefined) clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    if (!announcer) return;
    announcer.textContent = '';
    announcer.textContent = msg;
  }, 150);
}
