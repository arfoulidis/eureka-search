import { describe, expect, it } from 'vitest';
import { expandSynonyms, matchRedirect, type RedirectRule, type SynonymRule } from '../src/rules.js';
import { Searcher } from '../src/search.js';
import type { SearchHit, SearchResult } from '../src/typesense/client.js';

const hit = (id: string): SearchHit => ({
  document: { id, display_title: id, in_stock: true },
  text_match: 1,
});

describe('expandSynonyms', () => {
  const rules: SynonymRule[] = [
    { type: 'two_way', terms: ['κολάν', 'leggings'] },
    { type: 'one_way', from: 'λα ρος ποζε', to: ['la roche posay'] },
    { type: 'one_way', from: 'spf', to: ['αντηλιακό', 'sunscreen', 'antiliako', 'extra'] },
  ];

  it('expands two-way synonyms inside multi-word queries', () => {
    const out = expandSynonyms('μαύρο leggings', rules);
    expect(out.expansions).toEqual(['μαυρο κολαν']);
    expect(out.matched).toEqual(['leggings -> κολαν']);
  });

  it('expands two-way in reverse direction', () => {
    const out = expandSynonyms('κολάν', rules);
    expect(out.expansions).toEqual(['leggings']);
    expect(out.matched).toEqual(['κολαν -> leggings']);
  });

  it('expands one-way multi-word phrase', () => {
    const out = expandSynonyms('λα ρος ποζε spf50', rules);
    expect(out.expansions).toEqual(['la roche posay spf50']);
    expect(out.matched).toEqual(['λα ροσ ποζε -> la roche posay']);
  });

  it('does not corrupt partial words (spf50 stays untouched by spf rule)', () => {
    const out = expandSynonyms('spf50', rules);
    expect(out.expansions).toEqual([]);
  });

  it('deduplicates and caps expansions at maxExpansions', () => {
    const out = expandSynonyms('spf', rules, 3);
    expect(out.expansions).toHaveLength(3);
    expect(out.expansions).toEqual(['αντηλιακο', 'sunscreen', 'antiliako']);
  });
});

describe('matchRedirect', () => {
  const redirects: RedirectRule[] = [
    { match: ['έξοδα αποστολής', 'μεταφορικά'], url: '/shipping-info', label: 'Έξοδα Αποστολής' },
  ];

  it('matches case/accent/whitespace insensitively', () => {
    expect(matchRedirect('  ΕΞΟΔΑ   ΑΠΟΣΤΟΛΗΣ ', redirects)).toEqual({
      url: '/shipping-info',
      label: 'Έξοδα Αποστολής',
    });
  });

  it('returns undefined when no match', () => {
    expect(matchRedirect('αντηλιακό', redirects)).toBeUndefined();
  });
});

describe('Searcher with rules', () => {
  it('redirect short-circuits Typesense and populates explain', async () => {
    const calls: object[][] = [];
    const searcher = new Searcher({
      multiSearch: async (s) => {
        calls.push(s);
        return { results: [] };
      },
    });
    const out = await searcher.search(
      't',
      {
        q: 'μεταφορικα',
        rules: { redirects: [{ match: ['μεταφορικά'], url: '/shipping', label: 'Shipping' }] },
      },
      true,
    );
    expect(calls).toHaveLength(0);
    expect(out.response.redirect).toEqual({ url: '/shipping', label: 'Shipping' });
    expect(out.explain!.matched_redirect).toEqual({ url: '/shipping', label: 'Shipping' });
  });

  it('sends synonym channels in same multi_search round-trip and logs matched_synonyms', async () => {
    const calls: Array<Record<string, unknown>[]> = [];
    const searcher = new Searcher({
      multiSearch: async (s) => {
        calls.push(s as Record<string, unknown>[]);
        const results: SearchResult[] = (s as Record<string, unknown>[]).map((req) =>
          String(req.q).includes('κολαν') ? { found: 3, hits: [hit('p5'), hit('p6'), hit('p7')] } : { found: 0, hits: [] },
        );
        return { results };
      },
    });
    const out = await searcher.search(
      't',
      {
        q: 'μαύρο leggings',
        rules: { synonyms: [{ type: 'two_way', terms: ['κολάν', 'leggings'] }] },
      },
      true,
    );
    expect(calls).toHaveLength(1);
    const qs = calls[0]!.map((c) => c.q);
    expect(qs).toContain('μαυρο κολαν');
    expect(out.response.hits.map((h) => h.id)).toEqual(['p5', 'p6', 'p7']);
    expect(out.explain!.matched_synonyms).toEqual(['leggings -> κολαν']);
  });
});
