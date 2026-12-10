# Implementation Log

Tracks work against [greek-woocommerce-search-implementation-plan.md](greek-woocommerce-search-implementation-plan.md). Newest entry last.

## 2026-12-09 — Week 1 start: Search Gateway

### Done
- **Scaffold** `gateway/`: TypeScript (ESM, strict), Fastify, Vitest, tsx. Scripts: `dev`, `build`, `start`, `test`, `typecheck`.
- **Text pipeline** `gateway/src/text/`:
  - `fold.ts` — NFC/lowercase/tonos+dialytika strip/`ς→σ`, word tokenizer (keeps `- / + .` inside words), stopwords (never `χωρις`).
  - `stemmer.ts` — **Ntais Greek stemmer**, mechanically ported from Apache Lucene `GreekStemmer` (Apache-2.0) by `gateway/ref/port.py` from `gateway/ref/GreekStemmer.java`. Rules not hand-edited. Applied to Greek-script tokens only.
  - `greeklish.ts` — canonical phonetic key. Same function at index and query time, Greek and Latin input.
  - `keyboard.ts` — Greek <-> US QWERTY, `;` tonos dead key, `layoutCandidate()`.
  - `compound.ts` — identifier normalization, barcode/SKU detection, letter/digit/unit split, `Ω3 -> omega`, adjacent `40 ml -> 40ml`.
  - `pipeline.ts` — `analyze(text, 'index'|'query')` -> folded / stemmed / greeklish / compounds / negation phrases (`χωρισ_*`, `choris_*`).
- **Tests** `gateway/test/text.test.ts`: 31 passing (plan examples: `αντηλιακή/ά`, `antiliaki/antiliakh/adiliaki`, `kr;ema`, `calidi`, `ιπηονε`, `ψαθδαλιε`, `SPF50+`, `40ml`, `USB-C`, `Ω3`, `χωρίς`).

### Decisions / deviations from plan
- **Multi-channel search, not one `query_by`.** Typesense takes a single `q` per search, so folded / stemmed / greeklish / compound channels each need their own `q`. Plan: one `multi_search` round-trip with one search per channel, merged in gateway (RRF). Still one HTTP call.
- **Greeklish canon is applied to Latin tokens too** (index and query), so `iphone ~ ifone`. Matching only; display fields untouched. Folded channel keeps exact Latin identity at highest weight.
- **Greeklish limits:** Latin `h` becomes `i` only when word-final after a consonant not in `t c p s` (`antiliakh`). Latin `q` has no Greek-layout equivalent that survives tokenization (dropped).
- `anthliaki` does not canonicalize to `adiliaki` (missing η vowel); left to Typesense 1-typo tolerance.

### Done (continued, same day)
- **Typesense layer** `gateway/src/typesense/`: `schema.ts` (product + taxonomy schemas per plan 4.1; `id` implicit), `client.ts` (fetch-based: collections, aliases, JSONL import with per-line failure check, PATCH, DELETE, `multi_search`, snapshot), `reindex.ts` (`ensureTenant`, `startReindex` / `finishReindex` with count verify + atomic alias swap + old drop, `abortReindex`).
- **Document builder** `gateway/src/document.ts`: `buildProductDoc` (all channels at index time, identifiers, negation phrases, discount, variants), `buildStockPatch`.
- **Search** `gateway/src/search.ts`: guardrails (120 chars / 12 tokens), `filter_by` field whitelist, identifier/barcode fast path (`num_typos: 0`), per-channel requests in one `multi_search` (exact, stemmed, compounds, greeklish, negation) merged with RRF, taxonomy lookup in same round-trip, QWERTY layout fallback (`corrected_from`), relaxed pass (`relaxed: true`), explain data (analysis, per-stage ms, per-channel request + hits).
- **API** `gateway/src/app.ts`: `GET /healthz`, `GET /v1/search` (public token `key`, Origin check + CORS, per-IP and per-tenant token buckets, 30 s cache header), `GET /v1/explain`, `GET /v1/analyze`, `POST /v1/ingest`, `PATCH|DELETE /v1/products/:id`, `POST /v1/taxonomies`, `POST /v1/reindex/{start,finish,abort}` (ingest key, Bearer). Request URLs redacted from logs (no query text stored).
- **Tenants** `tenants.ts`: file registry (`tenants.json`), constant-time key compare, disabled tenant = instant 401.
- **Stack**: `docker-compose.yml` (typesense not published, gateway, nginx), `gateway/Dockerfile`, `nginx/nginx.conf` (10 r/s per IP on search, 30 s edge cache keyed by Origin+URI, access log off), `.env.example`, `gateway/tenants.example.json`.
- **Tests**: 95 passing + 3 documented expected-fail (`gateway/test/`): text pipeline, convergence groups, search orchestration against a fake `multi_search`, API auth/origin/rate-limit/ingest.
- `npm run build` OK; built server boots and fails only at Typesense connect (none running).

### More decisions / deviations
- `χωρίς X`: X removed from positive channels; docs holding `χωρισ_X` boosted via a dedicated `negation` channel (plan: boost negation, do not reward mention).
- Barcode miss falls through to normal search (plan: return immediately). Hit still returns immediately.
- `did_you_mean` = layout candidate only. No spell-suggest source yet.
- Merge window: 60 hits per channel, so deep paging stops at 60 results. Faceted results page (Week 3) must use a single-channel path or raise depth.
- Tenants in a JSON file, not SQLite/Postgres. DB arrives with analytics/synonyms (Week 4).
- Query C (popular queries / analytics suggestions) not implemented: needs Week 4 analytics.
- Query-time synonyms and redirects not implemented yet.

### Known gaps
- Ntais stemmer (faithful Lucene port) does not unify `-μα`/`-ματα` nouns (`φόρεμα`/`φορέματα`) or `-ική`/`-ικά` adjectives (`ενυδατική`/`ενυδατικά`). Covered by `it.fails` tests. Mitigations to evaluate on real data: index multiple stem variants, rely on prefix + folded channel.
- Greeklish: `anthliaki` not unified with `adiliaki`. Latin `av/au` + voiceless rules are heuristics.

### Not verified
- **No `docker` on this machine.** Compose stack, Typesense healthcheck (`curl` in image), and nginx config never run.
- **No Typesense integration.** Request params (`query_by_weights`, per-field `num_typos`, `_text_match(buckets: 10)`, nested `variants` filter, `drop_tokens_threshold` on array fields) are unchecked against a live server. Only fake `multi_search` tests.
- Golden-query suite (60-80 queries, plan 8.1) not built: needs a sample product export + running Typesense.
- Performance targets (p95 <= 25 ms, reindex 6,500 <= 30 s) unmeasured.

### Next
1. Run stack where Docker is available; smoke-test schema creation and one real query per channel; fix param mismatches.
2. Golden dataset runner (CLI) against staging collection.
3. Query-time synonyms + redirects.
4. Remaining Week 1 plan item: `/v1/explain` verified against live Typesense.
5. Week 2: WooCommerce plugin (`ProductExtractor`, `DirtyQueue`, `GatewayClient`, WP-CLI).

---

## 2026-12-09 — Week 1 complete: Live Docker/Typesense verification, rules, Golden Dataset & benchmark

### Live Docker & Typesense integration fixes
- **Typesense healthcheck & version:** Official `typesense/typesense` image lacks `curl`/`wget`; `docker-compose.yml` updated to a bash `/dev/tcp/localhost/8108` probe. Upgraded `typesense/typesense` from `27.1` to `29.0` for `variants.{...}` nested co-occurrence filter syntax.
- **Schema (`gateway/src/typesense/schema.ts`):** Added `variants.*` (`type: "auto"`) and `facet_attributes.*` (`type: "auto", facet: true`) wildcard sub-fields so nested filters (`variants.{color:=Μαύρο && size:=M && in_stock:=true}`) and dynamic store attributes work in Typesense 29.0.
- **Nginx (`nginx/nginx.conf`):** Added `resolver 127.0.0.11 valid=10s` and variable `proxy_pass $gateway` so Nginx re-resolves the `gateway` container IP after rebuilds instead of returning 502 on stale upstream IPs.
- **Search & text pipeline fixes (`gateway/src/search.ts`, `gateway/src/text/`):**
  - Included `id` in `DISPLAY_FIELDS` (`include_fields`) after live testing showed Typesense omits `id` otherwise, which had collapsed all RRF hits to a single `"undefined"` key.
  - Updated `looksLikeIdentifier` to recognize hyphenated SKUs without digits (e.g. `KOL-BLK-M`).
  - Added `greeklishKey()` (Greek stem + drop trailing vowel for length >= 5) so inflected Greek tokens and Latin Greeklish spellings converge (`αντηλιακό` / `antiliaki` / `antiliako` -> `adiliak`).
  - Fixed explicit sorting (`price_asc`, `price_desc`, `newest`) to re-sort the merged RRF union rather than letting RRF score override sort order.
  - Restricted QWERTY `layout_candidate` fallback to zero-result queries (`merged.length === 0`) to prevent spurious fallback corrections.
  - Empty `q` now runs browse mode (`q: '*'`, sorted by `in_stock:desc,popularity_score:desc` or explicit sort); punctuation-only queries return clean 0 hits without hitting Typesense.
  - Query-side compound splitting emits pieces only (`omega3` <-> `Ωμέγα 3`, `spf50+` <-> `spf 50`); relaxed pass drops 1–2 letter non-numeric fragments (`usb-c` no longer leaks `c` across the catalog) and removed bogus `did_you_mean` guesses.
  - **`χωρίς` negation ranking:** `negation` channel weight raised to `3.0` with `boostOnly: hasCore`. When positive channels have hits, negation boosts matching docs without injecting unrelated categories; pure negation queries (`χωρίς άρωμα`) still return hits.

### Query-time rules (`gateway/src/rules.ts`, `tenants.ts`, `search.ts`, `app.ts`)
- Implemented `one_way` and `two_way` query-time synonyms (`expandSynonyms`, space-delimited phrase matching, capped at 3 expansions) injected as `synonym` (`weight: 0.65`) and `synonym_stemmed` (`weight: 0.5`) channels inside the same `multi_search` HTTP round-trip.
- Implemented `matchRedirect` (`redirects` config per tenant) short-circuiting search and returning `redirect: { url, label }`.
- Wired tenant `synonyms` and `redirects` into `tenants.json` / `tenants.example.json` and exposed `matched_synonyms` and `matched_redirect` in `/v1/explain`.

### Verification & benchmarks
- **Unit & API tests (`npm test`):** 4 test files, **113 passed | 3 expected fail** (`text.test.ts`, `convergence.test.ts`, `rules.test.ts`, `search.test.ts`); `npm run typecheck` and `npm run build` exit 0. (The 3 `it.fails` remain documented Lucene Ntais stemmer gaps: `-μα/-ματα` and `-ική/-ικά`.)
- **Golden Query Dataset (`npm run golden`, `gateway/golden/`, `gateway/scripts/golden.ts`):**
  Seeded 38 Greek/English products + 6 taxonomies via atomic reindex; ran **86 queries across 11 categories** via `/v1/explain`:
  - `exact_identifier`: 10/10 (100%, bar 100%)
  - `brand_line`: 10/10 (100%, bar 95%)
  - `greek_morphology`: 10/10 (100%, bar 95%)
  - `greeklish`: 12/12 (100%, bar 95%)
  - `typos`: 10/10 (100%, bar 90%)
  - `variation_cooccurrence`: 10/10 (100%, bar 100%)
  - `negation`: 5/5 (100%, bar 100%)
  - `keyboard_layout`: 5/5 (100%, bar 90%)
  - `hidden_excluded`: 5/5 (100%, bar 100%)
  - `zero_result`: 5/5 (100%, bar 100%)
  - `rules` (synonyms + redirect): 4/4 (100%, bar 100%)
  - Latency on 38 docs: gateway `took_ms` p50=1ms, p95=3ms (HTTP wall p50=2.29ms, p95=3.8ms).
- **Live endpoints via Nginx (`localhost:8080`):** Verified `/healthz` (`200`), public `/v1/search` auth (`401` missing/bad key), Origin/CORS (`403` foreign origin, `200` + `Access-Control-Allow-Origin` allowed), `PATCH /v1/products/:id` immediate price/stock update, `DELETE /v1/products/:id` removal, `POST /v1/reindex/abort` cleanup without touching live alias, and `/v1/explain` diagnostics.
- **6,500-product benchmark (`npm run bench`, `gateway/scripts/bench.ts`):**
  - Full atomic reindex (13 batches of 500): **0.91s** (target `<= 30s`).
  - 50 varied queries against 6,500 docs: gateway `took_ms` **p50=6ms, p95=10ms, max=13ms** (target p95 `<= 25ms`); HTTP wall p50=8.26ms, p95=11.79ms.
  - Note: `nginx` caches `GET /v1/search` 200 responses for 30s (`proxy_cache_key "$http_origin|$request_uri"`) and limits bursts; `golden` and `bench` query `/v1/explain` (authenticated). Also `gateway/scripts/golden.ts` sends no `Content-Type: application/json` on empty-body POSTs (`/v1/reindex/start`), as Fastify rejects empty JSON bodies with `400`.

### Next: Week 2 — Thin WooCommerce Sync Plugin
- Build `eureka-search-wp/` (`ProductExtractor`, `DirtyQueue` on Action Scheduler, `GatewayClient`, `Hooks`, `SettingsPage`, WP-CLI `reindex | sync | status | explain`).
- Stress-test against a simulated 5,000+ product ERP bulk update.
