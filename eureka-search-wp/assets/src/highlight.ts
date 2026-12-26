import type { FilterState, SortKey } from './types';

export function foldGreek(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ς/g, 'σ');
}

const GR_DIGRAPHS: Array<[string, string]> = [
  ['ου', 'u'], ['αι', 'e'], ['ει', 'i'], ['οι', 'i'], ['υι', 'i'],
  ['μπ', 'b'], ['ντ', 'd'], ['γκ', 'g'], ['γγ', 'g'],
];
const GR_LETTERS: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm',
  ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', τ: 't', υ: 'i', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};
const GR_VOICELESS = 'κξπστφχψ';

function greeklishCanon(foldedToken: string): string {
  let s = foldedToken;
  if (/[α-ω]/.test(s)) {
    let out = '';
    for (let i = 0; i < s.length; ) {
      const two = s.slice(i, i + 2);
      if (two === 'αυ' || two === 'ευ') {
        out += (two === 'αυ' ? 'a' : 'e') + (GR_VOICELESS.includes(s[i + 2] ?? '') ? 'f' : 'v');
        i += 2;
        continue;
      }
      const dg = GR_DIGRAPHS.find(([g]) => g === two);
      if (dg) {
        out += dg[1];
        i += 2;
        continue;
      }
      out += GR_LETTERS[s[i]!] ?? s[i]!;
      i++;
    }
    s = out;
  }
  s = s
    .replace(/([^aeiouytcps\d])h$/, '$1i')
    .replace(/([ae])[uv](?=[ptkxsfc]|ch|ps)/g, '$1f')
    .replace(/([ae])u(?=[bdgzlmnrvaeiouyh])/g, '$1v')
    .replace(/ou/g, 'u')
    .replace(/ai/g, 'e')
    .replace(/[eou]i/g, 'i')
    .replace(/y/g, 'i')
    .replace(/ph/g, 'f')
    .replace(/ks/g, 'x')
    .replace(/m[pb]/g, 'b')
    .replace(/n[td]/g, 'd')
    .replace(/g[kg]/g, 'g')
    .replace(/([bcdfghjklmnpqrstvwxz])\1/g, '$1');
  return s.length >= 5 ? s.replace(/[aeiou]$/, '') : s;
}

/** Accent/case/Greeklish-insensitive highlight returning safe DOM nodes (never innerHTML). */
export function highlightTitle(title: string, query: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const tokens = foldGreek(query)
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length);

  if (!tokens.length || !title) {
    frag.appendChild(document.createTextNode(title));
    return frag;
  }

  // Map folded character positions back to original UTF-16 slices in `title`.
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of title) {
    const len = ch.length;
    const f = foldGreek(ch);
    if (f) {
      for (let j = 0; j < f.length; j++) {
        folded += f[j];
        starts.push(i);
        ends.push(i + len);
      }
    } else if (ends.length > 0) {
      // Attach trailing combining mark to the previous folded char's slice.
      ends[ends.length - 1] = i + len;
    }
    i += len;
  }

  const ranges: Array<[number, number]> = [];
  const unmatchedLatin: string[] = [];
  for (const tok of tokens) {
    let from = 0;
    let found = false;
    while (from < folded.length) {
      const idx = folded.indexOf(tok, from);
      if (idx === -1) break;
      ranges.push([starts[idx]!, ends[idx + tok.length - 1]!]);
      from = idx + tok.length;
      found = true;
    }
    if (!found && tok.length >= 3 && /^[a-z]+$/.test(tok)) {
      unmatchedLatin.push(greeklishCanon(tok));
    }
  }

  // Fallback: match Latin/Greeklish query words against Greek words in the title.
  if (unmatchedLatin.length && /[\u0370-\u03ff\u1f00-\u1fff]/.test(title)) {
    const wordRe = /[\p{L}\p{M}]+/gu;
    let m: RegExpExecArray | null;
    while ((m = wordRe.exec(title)) !== null) {
      const wf = foldGreek(m[0]);
      if (!/[α-ω]/.test(wf)) continue;
      const wk = greeklishCanon(wf);
      if (unmatchedLatin.some((qk) => qk.length >= 3 && wk.startsWith(qk))) {
        ranges.push([m.index, m.index + m[0].length]);
      }
    }
  }

  if (!ranges.length) {
    frag.appendChild(document.createTextNode(title));
    return frag;
  }

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) {
      if (r[1] > last[1]) last[1] = r[1];
    } else {
      merged.push([r[0], r[1]]);
    }
  }

  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) frag.appendChild(document.createTextNode(title.slice(cursor, start)));
    const mark = document.createElement('mark');
    mark.className = 'es-hl';
    mark.textContent = title.slice(start, end);
    frag.appendChild(mark);
    cursor = end;
  }
  if (cursor < title.length) frag.appendChild(document.createTextNode(title.slice(cursor)));
  return frag;
}

export function formatPrice(price: number, symbol: string, pos: string): string {
  const num = Number(price).toFixed(2);
  switch (pos) {
    case 'left':
      return `${symbol}${num}`;
    case 'left_space':
      return `${symbol} ${num}`;
    case 'right':
      return `${num}${symbol}`;
    case 'right_space':
    default:
      return `${num} ${symbol}`;
  }
}

const quote = (v: string) => '`' + v.replace(/`/g, '') + '`';

export function buildFilterBy(state: FilterState): string {
  const parts: string[] = [];
  if (state.categories.length) {
    parts.push(`facet_categories:[${state.categories.map(quote).join(',')}]`);
  }
  if (state.brands.length) {
    parts.push(`facet_brand:[${state.brands.map(quote).join(',')}]`);
  }
  if (state.inStock) parts.push('in_stock:=true');
  if (state.onSale) parts.push('on_sale:=true');
  if (state.minPrice !== undefined && Number.isFinite(state.minPrice)) {
    parts.push(`price:>=${state.minPrice}`);
  }
  if (state.maxPrice !== undefined && Number.isFinite(state.maxPrice)) {
    parts.push(`price:<=${state.maxPrice}`);
  }
  for (const [key, vals] of Object.entries(state.attributes)) {
    if (vals.length && /^[\p{L}\p{N}_-]+$/u.test(key)) {
      parts.push(`facet_attributes.${key}:[${vals.map(quote).join(',')}]`);
    }
  }
  return parts.join(' && ');
}

const SORTS = new Set<SortKey>(['relevance', 'price_asc', 'price_desc', 'newest']);

export function parseUrlState(search: string, fallbackQuery = ''): FilterState {
  const p = new URLSearchParams(search);
  const attributes: Record<string, string[]> = {};
  for (const [k, v] of p.entries()) {
    if (k.startsWith('attr_') && v) {
      const name = k.slice(5);
      (attributes[name] ??= []).push(v);
    }
  }
  const sortRaw = p.get('sort') as SortKey | null;
  const minRaw = p.get('min_price');
  const maxRaw = p.get('max_price');
  const minPrice = minRaw !== null && minRaw !== '' && Number.isFinite(Number(minRaw)) ? Number(minRaw) : undefined;
  const maxPrice = maxRaw !== null && maxRaw !== '' && Number.isFinite(Number(maxRaw)) ? Number(maxRaw) : undefined;
  const pageRaw = Number(p.get('page') ?? '1');

  return {
    q: p.get('s') ?? fallbackQuery,
    categories: p.getAll('cat').filter(Boolean),
    brands: p.getAll('brand').filter(Boolean),
    attributes,
    inStock: p.get('in_stock') === '1',
    onSale: p.get('on_sale') === '1',
    minPrice,
    maxPrice,
    sort: sortRaw && SORTS.has(sortRaw) ? sortRaw : 'relevance',
    page: Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1,
  };
}

export function serializeUrlState(state: FilterState): string {
  const p = new URLSearchParams();
  p.set('s', state.q);
  for (const c of state.categories) p.append('cat', c);
  for (const b of state.brands) p.append('brand', b);
  for (const [k, vals] of Object.entries(state.attributes)) {
    for (const v of vals) p.append(`attr_${k}`, v);
  }
  if (state.inStock) p.set('in_stock', '1');
  if (state.onSale) p.set('on_sale', '1');
  if (state.minPrice !== undefined && Number.isFinite(state.minPrice)) p.set('min_price', String(state.minPrice));
  if (state.maxPrice !== undefined && Number.isFinite(state.maxPrice)) p.set('max_price', String(state.maxPrice));
  if (state.sort !== 'relevance') p.set('sort', state.sort);
  if (state.page > 1) p.set('page', String(state.page));
  return `?${p.toString()}`;
}
