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

---

## 2026-12-10 — Week 2 complete: Thin WooCommerce Sync Plugin (`eureka-search-wp`)

### Gateway additions (`gateway/src/`)
- **`app.ts`:** Propagate `TypesenseError` `404` on `PATCH /v1/products/:id` (lets plugin fall back to full upsert); added `POST /v1/products/delete` (batch delete up to 1,000 IDs), `GET /v1/products/ids` (indexed ID list for nightly reconciliation), and `replace: true` option on `POST /v1/taxonomies`.
- **`typesense/client.ts` & `typesense/reindex.ts`:** Added `deleteDocs()`, `exportIds()`, and `replaceTaxonomies()` (versioned taxonomy collection + atomic alias swap + old collection drop).
- **Tests (`gateway/test/search.test.ts`):** Added unit tests covering `PATCH` 404 passthrough, `/v1/products/ids`, `/v1/products/delete`, and `replaceTaxonomies`.

### Plugin implementation (`eureka-search-wp/`)
- **Core (`eureka-search.php`, `composer.json`, `uninstall.php`, `src/Config.php`, `src/State.php`, `src/Plugin.php`):**
  - PSR-4 autoload without requiring Composer at runtime; HPOS (`custom_order_tables`) compatibility declared.
  - `wp-config.php` constants (`EUREKA_SEARCH_URL`, `EUREKA_SEARCH_INGEST_KEY`, `EUREKA_SEARCH_PUBLIC_KEY`) override DB options; sync kill switch (`sync_enabled`) and reindex lock (`State::REINDEXING`, 2h TTL).
  - Action Scheduler hooks: `eureka_search_drain` (60s recurring safety net), `eureka_search_drain_now` (separate deduped async hook triggered on dirty writes), and `eureka_search_reconcile` (nightly 03:30 site time).
- **Extraction & Sync (`src/Sync/`):**
  - `ProductExtractor.php`: Maps `WC_Product` (simple + variable) to gateway `IngestProduct`; resolves brand taxonomies (`product_brand`, `pwb-brand`, `yith_product_brand`, `berocket_brand`, `pa_brand`, `pa_marka`), GTIN/EAN meta (`_global_unique_id`, `_ean`, `_gtin`, etc. + variation GTINs), ancestor categories, tax-applied display prices (cheapest in-stock variation for variable products), nested `variants`, and `exclude-from-search`/`hidden`/`draft`/out-of-stock visibility.
  - `QueueStore.php`: Single deduplicated table `wp_eureka_search_queue` (`INSERT ... ON DUPLICATE KEY UPDATE`, `GREATEST` priority, microsecond `queued_at` for safe `ack()`, deterministic `product_id ASC` tie-breaker).
  - `DirtyQueue.php`: Drains batches within a time budget, skips rows already failed in the same `drain()` call so poison docs don't burn all attempts in one run, isolates per-doc rejections (`count($docs) === 1` or per-doc fallback), drops poison rows after `MAX_ATTEMPTS = 5`, and pauses on gateway outages without burning attempts.
  - `Hooks.php`: Never performs HTTP inside save handlers. Ignores `stock_quantity`/`total_sales` checkout noise; flushes stock/price `PATCH` and visibility/trash `DELETE` at `shutdown` when `<= FAST_LIMIT` (`10`) ops with a 1-minute circuit breaker (`State::FAST_DOWN`); falls back to high-priority `QueueStore` on bulk updates (`> 10`), outage, or `404`.
  - `TaxonomySync.php` & `Indexer.php`: Full-replace category/brand sync, nightly orphan/missing reconciliation (`reconcile()`), and zero-downtime `reindex()` with count verification, atomic alias swap, and `ackBefore()` cleanup.
  - `GatewayClient.php` & `GatewayException.php`: `wp_remote_request` Bearer client with `isNotFound()`.
- **Admin & CLI:**
  - `src/Admin/SettingsPage.php`: `WooCommerce > Eureka Search` settings form, constant lock indicators, kill switches (`sync_enabled`, `search_enabled`), sync status table, and manual Test/Drain/Reconcile actions.
  - `src/CLI/Commands.php`: `wp eureka-search reindex [--batch=<n>] [--dry-run]`, `sync [<id>...] [--drain] [--show]`, `reconcile`, `taxonomies`, `status [--format=json|table]`, and `explain <query> [--filter_by=...] [--json]`.

### Verification (`eureka-search-wp/tests/` & `gateway/`)
- **Local dev environment (`eureka-search-wp/bin/dev-env.sh`):** WordPress + WooCommerce 11.3.2 on SQLite (`sqlite-database-integration` 3.2.1), Typesense 29.0 binary, and Search Gateway.
- **Integration & live E2E (`integration.php` + `live.php`):** **84 passed, 0 failed** (ProductExtractor, QueueStore dedup/priority/ack, Hooks fast-lane/breaker/bulk fallback, DirtyQueue batching/poison isolation/outage, live reindex of 18 products + taxonomies, Greeklish/barcode/variation GTIN/nested `variants.{...}` co-occurrence/negation queries, zero hidden/draft leakage, live fast-lane `PATCH`/`DELETE`, reconciler missing+orphan repair, and `edited_term` taxonomy refresh).
- **5,000-product ERP stress test (`stress-erp.php`):** **14 passed, 0 failed**:
  - Full reindex (5,018 products, batch 250): **2.52s** (1,991 docs/s, peak 152.6 MB; target `<= 30s`).
  - Simulated ERP burst (5,500 stock hooks with 500 duplicates + `flush()`): **1,713.9 ms**, **0** synchronous HTTP calls, deduplicated to **5,000** queue rows and **1** pending Action Scheduler action.
  - Live queue drain (5,000 dirty products -> Gateway + Typesense): **4.93s** (20 batches, 5,000 upserted, 0 remaining, peak 226.6 MB; live doc count matches local).
  - Fast-lane single `PATCH` + query propagation on 5,018-doc index: **20.8 ms** (target `<= 5,000 ms`).
- **WP-CLI:** Verified `status`, `status --format=json`, `reindex --dry-run`, `reindex`, `sync <id> --show`, `sync <id>`, `sync --drain`, `taxonomies`, `reconcile`, and `explain "antiliaki"`.
- **Gateway & PHP checks:** `npm test` **115 passed | 3 expected fail** (118 total across 4 files), `npm run typecheck` exit 0, `npm run build` exit 0, `php -l` clean across all plugin PHP files.

### Next: Week 3 — `kaizershop.gr`-Grade Frontend & WoodMart Integration
- Build lightweight TypeScript instant search overlay (categories, brands, highlighted product cards, badges, keyboard nav, `AbortController`, empty-focus popular queries).
- Add mobile full-screen modal and `el-GR` Web Speech voice search.
- Build Typesense-powered faceted search results view with URL-synced filters/sorting inside WoodMart's layout, plus `FallbackGuard` to WordPress / Relevanssi.

---

## 2026-12-10 — Week 3 complete: Instant Overlay, Faceted Results & Fallback Guard

### Gateway facet & empty-focus additions (`gateway/src/`)
- **`typesense/schema.ts`:** Enabled `facet: true` on `facet_attributes` (`type: "object"`) so Typesense 29.0 exposes dynamic `facet_attributes.<name>` sub-fields for `facet_by=facet_attributes.*`.
- **`search.ts` & `app.ts`:** Added `facets=1` (`facet_categories`, `facet_brand`, `in_stock`, `on_sale`, `price`, `facet_attributes.*`, formatted with `stats`), `validateFilter()` support for Unicode `facet_attributes.<name>` filters, `browse()` support for `per_page=0`, `taxonomies=1` (top categories/brands by `product_count`), and `popular_queries`, plus pagination fetch depth up to 250.
- **`tenants.ts` & `tenants.example.json`:** Added optional `popularQueries?: string[]` per tenant.

### WordPress PHP Frontend Layer (`eureka-search-wp/`)
- **`src/Config.php` & `src/Admin/SettingsPage.php`:** Added `search_enabled`, `results_enabled`, `search_selector`, and `popular_queries` settings.
- **`src/Frontend/FallbackGuard.php`:** Kill switch + `?eureka_fallback=1` bypass gate.
- **`src/Frontend/SearchTemplate.php` & `templates/search-results.php`:** Short-circuits `posts_pre_query` on main search (zero WP/MySQL `LIKE` query), overrides `template_include`, and registers `[eureka_search_results]` with `<noscript>` fallback link.
- **`src/Frontend/AssetLoader.php`:** Enqueues deferred `assets/dist/eureka-search.{js,css}` and localized `window.EurekaSearchConfig` (`publicKey`, `gatewayUrl`, currency formatting, Greek/English `i18n`, `timeoutMs: 1500`) — never exposes `ingestKey`.

### Frontend TS & CSS (`eureka-search-wp/assets/`)
- **Vanilla TS (`assets/src/`):**
  - `client.ts`: `SearchClient` with per-slot `AbortController`, `1500 ms` timeout, 30s in-memory cache (40 entries), and `90 ms` debounce.
  - `highlight.ts`: Greek tonos/final-sigma accent-insensitive highlighter returning safe DOM nodes (zero `innerHTML`), WooCommerce price formatter, `buildFilterBy()`, and URL query state round-trip (`parseUrlState` / `serializeUrlState`).
  - `voice.ts`: Conditional `SpeechRecognition` / `webkitSpeechRecognition` (`el-GR`, interim results).
  - `overlay.ts` & `results.ts`: Desktop 2-column instant overlay (empty-focus popular queries + categories/brands, active results + product cards, `ArrowUp`/`ArrowDown`/`Enter`/`Escape`, debounced `aria-live="polite"`), mobile native `<dialog closedby="any">` full-screen modal (`showModal()`, pointer light-dismiss fallback), faceted results view (URL-synced filters, sort, price range, mobile filter drawer, pagination, `eureka_fallback=1` circuit breaker).
  - `styles.css`: WoodMart CSS variable integration (`--wd-*`), native `<dialog>` `overscroll-behavior: contain`, `100dvh`/`100dvw`, `:focus-visible`, coarse-pointer 44px targets, `prefers-reduced-motion`.
- **Bundle size (`npm run build`):** `assets/dist/eureka-search.js` (21.5 KB raw) + `assets/dist/eureka-search.css` (8.5 KB raw) = **9,937 bytes gzipped** (target `< 15 KB`).

### Verification
- **Gateway (`cd gateway && npm test && npm run typecheck && npm run build`):** **120 passed | 3 expected fail** (123 total across 4 files), exit 0.
- **Frontend (`cd eureka-search-wp && npm test && npm run typecheck && npm run build`):** **9 passed, 0 failed** (`assets/test/frontend.test.ts` on jsdom), exit 0.
- **Live Typesense 29.0 + Gateway:** Verified `q=&taxonomies=1&per_page=0` (`categories`, `brands`, `popular_queries`), `q=αντηλιακη&facets=1`, `facet_attributes.{spf,color,size}`, and `filter_by=facet_attributes.spf:[`50+`]`.
- **WordPress PHP integration (`tests/frontend.php`):** **20 passed, 0 failed** (`FallbackGuard`, `AssetLoader` + zero `ingestKey` leak, `SearchTemplate` shortcode/template/query short-circuit).
- **Live storefront HTTP smoke (`/?s=antiliaki` vs `/?s=antiliaki&eureka_fallback=1`):** Both `200`; normal renders `#eureka-search-results` + `EurekaSearchConfig` without `ing_dev`, fallback renders native WordPress search. `php -l` clean; dev daemons stopped.

### Next: Week 4 — Analytics, Admin Dashboard & Pilot Cutover
- Implement anonymized GDPR-safe search event ingestion (`search`, `click`, `zero_result`, `reformulation`) + SQLite/Postgres store.
- Build multi-tenant admin dashboard (top queries, zero-result queries, CTR, 1-click synonyms, redirects/pinning, index health).
- Deploy shadow mode on pilot stores, compare metrics vs Relevanssi, cut over live.

---

## 2026-12-10 — Week 4 complete: GDPR Analytics, Admin Dashboard, Pinning & Shadow Mode

### Gateway Analytics, Rules & Admin Dashboard (`gateway/src/`)
- **`db.ts` & `analytics.ts`:** Built-in `node:sqlite` (`DatabaseSync`, WAL mode, zero npm deps) with `search_events` (zero PII columns — no IP/user_id/cookie/session/order_id), `daily_stats`, and `tenant_rules`.
  - Ephemeral in-memory reformulation detector (120s window, 5-min TTL, never persisted).
  - GDPR Art. 9 sensitive-query denylist (`sensitivePatterns` per tenant + `SENSITIVE_QUERY_DENYLIST` env): increments `daily_stats` totals without persisting raw query text.
  - 90-day `purgeExpired()` on boot + daily interval; automatic `popularQueries()` feed from live non-zero searches.
- **`rules.ts`, `tenants.ts`, `search.ts`:** Added `PinRule` (`matchPin`, `mergeRules`) promoting pinned products to positions `1..N` via `multi_search` (`matched_pins` in `/v1/explain`).
- **`app.ts`, `admin.ts`, `dashboard.ts`:**
  - `POST /v1/events` (`202`, JSON + `text/plain` `sendBeacon`, Origin + token checks). Also fixed `app.setErrorHandler` to preserve Fastify 4xx status codes.
  - Multi-tenant admin API (`/v1/admin/tenants`, `.../analytics`, `.../rules`, `.../explain`, `POST /v1/admin/purge`) scoped by agency `ADMIN_API_KEY` or per-tenant `ingestKey`.
  - Embedded dashboard at `GET /admin`: accessible tabs (`tablist`/`tabpanel` keyboard nav), responsive semantic tables (`@container` stacked layout), KPI cards, 1-click synonym/redirect modal from zero-result queries, rule manager (synonyms, redirects, pins), explain runner, and 90-day GDPR purge. Zero `innerHTML` on untrusted strings.
- **Stack (`server.ts`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `tenants.example.json`):** Switched image to `node:24-alpine`, mounted `gateway-data:/data`, added `DB_PATH`, `ADMIN_API_KEY`, `SENSITIVE_QUERY_DENYLIST`, and sample `sensitivePatterns`/`pins`.

### WordPress Shadow Mode & Telemetry (`eureka-search-wp/`)
- **`Config.php`, `SettingsPage.php`, `FallbackGuard.php`, `AssetLoader.php`:** Added `shadow_mode` and `analytics_enabled` toggles; shadow mode loads JS/CSS and passes `shadowMode: true` + `initialQuery` without binding UI or intercepting `WP_Query`.
- **`assets/src/` (`client.ts`, `overlay.ts`, `results.ts`, `index.ts`):** Added per-page-load in-memory ephemeral token + `navigator.sendBeacon` telemetry (`search`, `click` with 1-based `position`, silent shadow comparison). Bundle size: `22.7 KB` JS + `8.5 KB` CSS raw = **10,358 bytes gzipped** (`< 15 KB`).

### Pilot Playbook (`docs/ONBOARDING_PLAYBOOK.md`)
- Documented 2-minute tenant provisioning, WordPress `wp-config.php` + WP-CLI reindex, 5–7 day Shadow Mode rollout, instant `?eureka_fallback=1` / kill-switch rollback, GDPR Art. 9 audit, and Typesense snapshot backups.

### Verification
- **Gateway (`cd gateway && npm test && npm run typecheck && npm run build`):** 5 test files, **127 passed | 3 expected fail** (130 total, including `test/analytics.test.ts` GDPR schema/denylist/reformulation/purge/events/admin auth/rules and `PinRule`), exit 0.
- **Frontend (`cd eureka-search-wp && npm test && npm run typecheck && npm run build`):** **11 passed, 0 failed** (`assets/test/frontend.test.ts` including telemetry + shadow mode), exit 0.
- **WordPress PHP (`tests/frontend.php` & `php -l`):** **27 passed, 0 failed** (including `shadow_mode`), PHP lint clean.
- **Live Typesense 29.0 + Gateway E2E:** Verified `POST /v1/events` (`search`, `zero_result`, `reformulation`, `click`), `GET /v1/admin/tenants/dev/analytics`, live 1-click synonym + product pin (`id:[...]` promoted `"153"` to Top-1), and `GET /admin` HTML (`200`). Dev daemons stopped cleanly.

### Roadmap Status
- Weeks 1–4 implemented and verified; ready for pilot store deployment.
