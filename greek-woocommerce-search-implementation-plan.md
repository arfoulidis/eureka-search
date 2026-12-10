# Greek WooCommerce Managed Search Engine — Implementation Plan

**Document type:** Implementation specification and delivery roadmap  
**Date:** 9 December 2026  
**Supersedes:** Custom MySQL search engine approach discussed in `greek-woocommerce-search-plan-review.md`  
**Target business model:** Managed search service sold to WooCommerce clients on dedicated servers (agency add-on / recurring service), with a 5-minute local Docker deployment option for isolated client servers.

---

## 1. Executive Summary & Architectural Decision

Instead of building a custom inverted index, fuzzy matcher, and ranking engine inside WordPress and MySQL, this plan uses a **3-part managed architecture**:

1. **Typesense** as the search core (multi-tenant, sub-15 ms retrieval, built-in typo tolerance, faceting, highlighting, synonyms, pinning/overrides, and atomic alias swaps).
2. **A stateless Search Gateway (TypeScript + Fastify)** sitting in front of Typesense to own all Greek-first language intelligence, tenant authentication, rate limiting, and GDPR-safe analytics.
3. **A thin WooCommerce client plugin** handling asynchronous product synchronization, a `kaizershop.gr`-grade instant search overlay (including voice search), a Typesense-powered faceted search results page, and safe fallback to native WooCommerce or Relevanssi search.

### Why this architecture fits a recurring client service

- **Zero WordPress load on autocomplete:** Client browsers query the Search Gateway directly (`search.youragency.gr` or `search.clientdomain.gr`). WordPress and PHP-FPM are never bootstrapped on keystrokes, eliminating the 150–600 ms overhead of `wp-json` / `admin-ajax.php` and protecting client servers during traffic spikes.
- **Protected IP and recurring margin:** Greek language intelligence, analytics, and API-key control remain on your managed infrastructure. A single EU dedicated server (€40–€80/month) comfortably hosts 30–50 stores with zero per-query SaaS fees.
- **Deploy once, improve every store:** Greeklish rules, Ntais stemming fixes, and ranking improvements roll out centrally to all clients without updating dozens of WordPress installations.
- **Client isolation fallback:** If a client requires on-box hosting, the exact same `docker-compose.yml` deploys locally on their dedicated server in minutes.

---

## 2. System Architecture

```mermaid
flowchart LR
    subgraph ClientSite ["Client WooCommerce Site"]
        UI["Instant Overlay + Faceted Results JS"]
        WP["Thin WooCommerce Plugin"]
        AS["Action Scheduler Dirty Queue"]
        WP --> AS
    end

    subgraph ManagedServer ["EU Dedicated Search Server (Docker)"]
        NGX["Nginx (TLS / HTTP2 / Edge Cache)"]
        GW["Search Gateway (TypeScript / Fastify)"]
        TS["Typesense (Collection per Store)"]
        DB["SQLite / Postgres (Tenants, Synonyms, Anonymized Analytics)"]

        NGX --> GW
        GW --> TS
        GW --> DB
    end

    UI -->|"GET /v1/search (10-25 ms, zero WP hit)"| NGX
    AS -->|"POST /v1/ingest (batched JSONL / PATCH)"| NGX
```

### Component responsibilities

| Component | Technology | Owns | Does NOT own |
|---|---|---|---|
| **Typesense** | Official Docker image | Inverted index, typo tolerance, prefix search, facets, nested variation filtering, highlighting, pinning/overrides, atomic collection alias swaps | Greeklish rules, Ntais stemming, tenant billing, WooCommerce hooks |
| **Search Gateway** | TypeScript + Fastify (or Go) | Tenant API keys, CORS, rate limits, Greek/Greeklish/QWERTY normalization, Ntais stemming, compound splitting, `χωρίς` negation handling, query-time synonyms, anonymized analytics, debug explain endpoint | Product HTML rendering, WordPress database access |
| **WooCommerce Plugin** | PHP 8.1+ (PSR-4) + Vanilla TS/CSS | Product/variation extraction, `exclude-from-search` enforcement, Action Scheduler dirty queue, fast stock/price `PATCH`, WP-CLI full reindex, instant overlay UI, faceted results page, fallback feature flag | Search ranking, fuzzy matching, custom MySQL search tables |

---

## 3. Greek-First Language & Query Pipeline

The Search Gateway runs the same deterministic text pipeline at both **index time** (when documents arrive from WooCommerce) and **query time** (when a shopper types).

### 3.1 Multi-channel normalization

Never collapse all text into a single lossy phonetic representation. Keep separate channels so exact English brands, SKUs, barcodes, and model numbers never lose their identity.

| Channel | Transformation | Applied to | Purpose |
|---|---|---|---|
| **Identifiers** | Trim, uppercase, strip whitespace/hyphens/slashes (`AB-123 4` -> `AB1234`) | SKU, EAN, GTIN, variation codes | Exact lookup (`num_typos: 0`), immune to linguistic rules |
| **Literal / Folded** | Unicode NFC, lowercase, strip tonos & dialytika (`ά`->`α`, `ϊ`->`ι`, `ς`->`σ`) | Titles, brands, attributes, categories | Highest-priority exact and prefix matching |
| **Compound Split** | Split letter/digit & unit boundaries (`SPF50+` -> `spf50`, `spf`, `50`; `40ml` -> `40ml`, `40`, `ml`; `USB-C` -> `usbc`, `usb`, `c`; `Ω3` -> `ω3`, `omega`, `3`) | Titles, attributes, queries | Matches spaced and unspaced specs without brittle intent regexes |
| **Greek Stemmed** | Deterministic **Ntais Greek Stemmer** applied **only** to Greek-script tokens (`αντηλιακή` / `αντηλιακά` -> `αντηλιακ`) | Greek words in titles, attributes, categories, queries | Inflection matching (gender, case, plural) without mangling English brands |
| **Greeklish Canonical** | Digraph & phonetic folding (`ου`->`u`, `αι`->`e`, `ει/οι/υι/η/υ`->`i`, `μπ`->`b`, `ντ`->`d`, `γκ/γγ`->`g`, `θ`->`th`, `ψ`->`ps`, `ξ`->`x`, `χ`->`ch`, `ω`->`o`, `φ/ph`->`f`, `ks`->`x`, collapse double consonants) | Greek-script tokens at index time; non-identifier Latin queries at query time | Converges `antiliaki`, `anthliaki`, `antiliakh`, and `adiliaki` without corrupting `CAUDALIE` or `iPhone` |
| **Keyboard Layout** | Bidirectional Greek/US QWERTY mapping including `;` tonos dead-key (`kr;ema` -> `κρέμα`, `calidi` -> `ψαλίδι`, `ιπηονε` -> `iphone`, `ψαθδαλιε` -> `caudalie`) | Conditional fallback or anomaly-triggered parallel query | Recovers wrong-keyboard typing in both directions |

### 3.2 Negation handling (`χωρίς`)

Commercial Greek searches — especially in pharmacies — rely heavily on exclusions (`αντηλιακό χωρίς χρώμα`, `σαμπουάν χωρίς θειικά`, `κρέμα χωρίς άρωμα`).

- **Never include `χωρίς` in the stop-word list.**
- Detect `χωρίς <token>` bigrams in the Gateway and generate a joined token (`χωρισ_χρωμα` / `choris_chroma`) at both index time and query time.
- When `χωρίς <token>` appears in a query, boost documents containing `χωρισ_<token>` (or matching a curated attribute such as `color_free: true`) rather than rewarding documents that merely mention `<token>` positively.

### 3.3 Stop words

Strip only low-signal Greek connectors during multi-word queries (`για`, `με`, `σε`, `απο`, `του`, `της`, `των`, `και`, `το`, `τα`, `ο`, `η`, `οι`, `τα`, `ειναι`, `στο`, `στη`, `στην`), never stripping `χωρίς`, units, sizes, or numbers.

---

## 4. Typesense Schema Design

Each client store uses two collections behind **Typesense Collection Aliases** so full reindexes swap atomically with zero downtime:

- `store_<tenant>_products` (alias -> `store_<tenant>_products_<timestamp>`)
- `store_<tenant>_taxonomies` (alias -> `store_<tenant>_taxonomies_<timestamp>`)

### 4.1 Product collection schema

```json
{
  "name": "store_northpharmacy_products_v1",
  "enable_nested_fields": true,
  "token_separators": ["-", "/", "+", "."],
  "fields": [
    { "name": "id", "type": "string" },

    { "name": "sku", "type": "string", "infix": false },
    { "name": "identifiers", "type": "string[]" },

    { "name": "title_folded", "type": "string" },
    { "name": "title_stemmed", "type": "string" },
    { "name": "title_greeklish", "type": "string" },
    { "name": "title_compounds", "type": "string" },

    { "name": "brand_folded", "type": "string", "facet": true },
    { "name": "brand_greeklish", "type": "string" },
    { "name": "categories_folded", "type": "string[]", "facet": true },
    { "name": "categories_greeklish", "type": "string[]" },
    { "name": "attributes_folded", "type": "string" },
    { "name": "attributes_greeklish", "type": "string" },
    { "name": "negation_phrases", "type": "string[]" },
    { "name": "short_description_folded", "type": "string", "optional": true },

    { "name": "facet_categories", "type": "string[]", "facet": true },
    { "name": "facet_brand", "type": "string", "facet": true, "optional": true },
    { "name": "facet_attributes", "type": "object", "facet": true, "optional": true },
    { "name": "variants", "type": "object[]", "facet": true, "optional": true },

    { "name": "price", "type": "float", "facet": true, "sort": true },
    { "name": "regular_price", "type": "float", "optional": true },
    { "name": "on_sale", "type": "bool", "facet": true },
    { "name": "in_stock", "type": "bool", "facet": true, "sort": true },
    { "name": "stock_status", "type": "string", "facet": true },
    { "name": "popularity_score", "type": "float", "sort": true },
    { "name": "created_at", "type": "int64", "sort": true },

    { "name": "display_title", "type": "string", "index": false },
    { "name": "display_brand", "type": "string", "index": false, "optional": true },
    { "name": "url", "type": "string", "index": false },
    { "name": "image_url", "type": "string", "index": false, "optional": true },
    { "name": "discount_percent", "type": "int32", "index": false, "optional": true }
  ],
  "default_sorting_field": "popularity_score"
}
```

### Key schema design notes

- **Display fields use `"index": false`:** Stored on disk/returned in hits with zero search-index RAM overhead. The browser renders product cards directly from the search response without calling WordPress.
- **Variation co-occurrence (`variants` array):** Each variable product indexes an array of variation objects, e.g. `[{ "sku": "KOL-BLK-M", "color": "Μαύρο", "size": "M", "in_stock": true }]`. With `enable_nested_fields: true`, filtering `variants.{color:=Μαύρο && size:=M && in_stock:=true}` guarantees the shopper only sees products that have that exact variation available, while still rendering one clean parent product card.
- **Taxonomy collection (`store_<tenant>_taxonomies`):** Small collection of categories and brands (`type`, `name_folded`, `name_greeklish`, `display_name`, `url`, `product_count`, `image_url`). Queried alongside products in a single Typesense `multi_search` HTTP request so the instant overlay displays Categories, Brands, and Products together.

---

## 5. Multi-Stage Query Execution & Ranking

Every search request goes through `GET /v1/search` on the Search Gateway:

1. **Guardrails:** Reject or truncate queries over 120 characters / 12 tokens. Enforce per-IP and per-tenant rate limits.
2. **Exact identifier fast path:** If the trimmed query matches a barcode/SKU pattern (`^\d{8,14}$` or single compact code matching `identifiers`), execute an exact Typesense query on `identifiers,sku` with `num_typos: 0` and return immediately.
3. **Query expansion (in Gateway):**
   - Produce `folded`, `stemmed`, `greeklish`, `compounds`, and `negation_phrases` forms.
   - Apply tenant **query-time directional synonyms** (one-way typos/corrections, bidirectional translations like `κολάν` <-> `leggings`, phrase rules) and **query redirects** (e.g. `έξοδα αποστολής` -> shipping info banner/URL).
4. **Single `multi_search` round-trip to Typesense:**
   - **Query A (Products):**
     - `query_by`: `identifiers,sku,title_folded,brand_folded,title_compounds,negation_phrases,title_stemmed,attributes_folded,title_greeklish,categories_folded,brand_greeklish,attributes_greeklish,categories_greeklish,short_description_folded`
     - `query_by_weights`: `120,110,80,70,65,60,55,45,35,30,28,22,18,8`
     - `num_typos`: `0,0,2,2,1,0,1,1,1,1,1,1,1,0` (protects barcodes/SKUs/negations from fuzzy drift)
     - `min_len_1typo`: `4`, `min_len_2typo`: `8`
     - `sort_by`: `_text_match(buckets: 10):desc,in_stock:desc,popularity_score:desc` (strict relevance bucket wins first; in-stock and popularity break ties among equally relevant items, so an irrelevant bestseller never outranks an exact match)
     - `drop_tokens_threshold`: `0` on primary pass (strict multi-word coverage first)
   - **Query B (Taxonomies):** Top 4 matching categories + top 4 matching brands (for overlay).
   - **Query C (Query suggestions / popular):** Populated from Typesense analytics rules (used for empty-query focus state and autocomplete completions).
5. **Conditional fallback (only when Query A returns fewer than 3 hits):**
   - Test bidirectional QWERTY keyboard-layout candidate if different from input.
   - If still empty, run relaxed query (`drop_tokens_threshold: 1`) and return `relaxed: true` with `did_you_mean` so the UI informs the shopper instead of silently dumping unrelated single-word matches.
6. **Explain mode (`GET /v1/explain?q=...`, authenticated):** Returns all normalized tokens, matched synonyms, exact Typesense request payload, per-hit text match info, and millisecond timings per stage. Exposed in WordPress via `wp eureka-search explain "<query>"`.

---

## 6. Thin WooCommerce Client Plugin

Keep the WordPress plugin small, theme-agnostic, and free of search-engine internals.

### 6.1 Directory layout

```text
eureka-search-wp/
├── eureka-search.php
├── composer.json
├── src/
│   ├── Plugin.php
│   ├── Config.php
│   ├── Sync/
│   │   ├── ProductExtractor.php     # Parent + variation + visibility + brand/taxonomy mapping
│   │   ├── DirtyQueue.php           # Deduplicated Action Scheduler batch processor
│   │   ├── GatewayClient.php        # Authenticated HTTP bulk JSONL & PATCH client
│   │   └── Hooks.php                # Product, variation, stock, term, and delete hooks
│   ├── Frontend/
│   │   ├── AssetLoader.php          # Enqueues <15 KB gzipped JS/CSS + window config
│   │   ├── SearchTemplate.php       # Optional Typesense-powered faceted search results mount
│   │   └── FallbackGuard.php        # Feature flag & circuit breaker back to Relevanssi/WP
│   ├── Admin/
│   │   └── SettingsPage.php         # Tenant URL, keys, theme selectors, sync status, kill switch
│   └── CLI/
│       └── Commands.php             # wp eureka-search reindex | sync <id> | status | explain
└── assets/
    ├── overlay.ts                   # Instant overlay + mobile modal + el-GR voice search
    ├── results.ts                   # Faceted search results view (URL-synced filters & sorting)
    └── styles.css                   # CSS custom properties adapting to WoodMart / any theme
```

### 6.2 Synchronization contract

| WordPress / WooCommerce event | Plugin behavior |
|---|---|
| `save_post_product` / `woocommerce_update_product` | Enqueue product ID into deduplicated dirty queue (processed in batches of 50–100 every 15–30 seconds via Action Scheduler). Never blocks `save_post` or ERP imports. |
| `woocommerce_product_set_stock_status` / `woocommerce_variation_set_stock_status` / price update | Send lightweight `PATCH` updating `in_stock`, `stock_status`, `price`, `on_sale`, and `variants` array. |
| Product unpublished, trashed, deleted, or set to `exclude-from-search` | Immediate `DELETE` call (or high-priority queue item) removing document from Typesense. |
| Category or brand renamed / edited | Queue taxonomy sync + affected product IDs in batches. |
| `wp eureka-search reindex` (full rebuild) | Creates new timestamped Typesense collection, streams all indexable products via JSONL `/import`, verifies count, and atomically switches alias. Old collection stays live throughout and is dropped after verification. |
| Nightly cron reconciliation | Compares indexed IDs against publishable/searchable WooCommerce product IDs; patches missing/stale docs and deletes orphans. |

### 6.3 Frontend UX (`kaizershop.gr`-grade experience)

- **Instant search overlay:**
  - Triggered on input with 80–100 ms debounce and `AbortController` to prevent out-of-order responses.
  - **Empty-focus state:** Displays top popular searches and quick categories.
  - **Active results layout:** Left column shows Suggested Queries, Matching Categories, and Brands; right column shows rich Product Cards (thumbnail, highlighted title, brand, regular vs sale price, discount badge, stock status).
  - **Mobile UX:** Dedicated full-screen search modal with sticky input and touch-friendly filters.
  - **Voice Search:** Uses native browser `SpeechRecognition` (`lang = 'el-GR'`), automatically rendering a microphone button only when supported by the browser.
  - **Accessibility:** Full keyboard navigation (`ArrowUp`, `ArrowDown`, `Enter`, `Escape`) and ARIA `live="polite"` result-count announcements.
- **Faceted Search Results Page (`/search` or `?s=`):**
  - Renders product grid, live facets (Category, Brand, Attributes, Price range slider, In-stock toggle), sorting (Relevance, Price asc/desc, Newest), and pagination directly from Typesense inside the active theme's container (starting with WoodMart CSS tokens).
  - Syncs filter state to URL query parameters so browser Back and shared links work naturally.
  - Eliminates `posts_pre_query`, `WC_Query`, `ORDER BY FIELD`, and WoodMart layered-nav incompatibilities completely.
- **Fallback safety:** If the Gateway times out (>1.5 s) or the admin kill switch is toggled, form submission falls back cleanly to standard WordPress/Relevanssi search.

---

## 7. Multi-Tenancy, Security, GDPR & Operations

### 7.1 Tenant isolation & security

- **Separate credentials per role:**
  - **Public search token:** Scoped to one tenant, read-only, restricted via `Origin` / CORS to the client's domain, rate-limited per IP at Nginx + Gateway.
  - **Ingest / admin API key:** Server-to-server only, stored in `wp-config.php` (recommended) or WordPress options, never exposed to browsers.
- **Instant offboarding:** Disabling a tenant key in the Gateway immediately stops access without requiring SSH or WordPress admin access on the client site.

### 7.2 Privacy & GDPR Art. 9 (pharmacy-ready)

Raw pharmacy search queries can reveal sensitive health conditions (GDPR special category data). Enforce privacy by design:

- **EU-only hosting** on your dedicated server (no third-party US data transfers).
- **Zero personal identifiers in search logs:** Never store IP addresses, WordPress user IDs, session cookies, or WooCommerce order IDs alongside search queries.
- **No purchase-to-query user attribution** on health/pharmacy stores. Measure search effectiveness via anonymous aggregated metrics (query volume, zero-result rate, click-through rate, clicked position, query reformulation within short anonymous ephemeral tokens discarded after aggregation).
- **Sensitive-query denylist & retention:** Filter configured sensitive patterns before persisting query logs; auto-purge raw anonymized events after 90 days and keep only daily aggregates.

### 7.3 Dedicated server infrastructure

Recommended starting spec for 30–50 average Greek WooCommerce stores (5,000–15,000 products each):

- **Server:** 4–8 vCPU, 16 GB RAM, NVMe SSD (EU datacenter), Docker Compose.
- **Memory budget:** Typesense ~2–4 GB RAM (scales cleanly with document count), Search Gateway ~256 MB, Postgres/SQLite ~512 MB, Nginx ~64 MB.
- **Operational hygiene:**
  - Automated daily Typesense snapshots (`POST /operations/snapshot`) synced to off-box encrypted backup storage.
  - `/healthz` endpoint monitored externally (Uptime Kuma / Better Stack).
  - Edge cache in Nginx (30–60 s TTL) for empty-query popular suggestions and identical high-frequency queries.
  - Single-client Docker profile ready to deploy locally on any client's dedicated server when required.

---

## 8. Testing, Relevance & Rollout

### 8.1 Pragmatic Golden Query Dataset

Before tuning weights or pitching clients, assemble **60–80 real queries** from pilot store logs (e.g. North Pharmacy and KOLAN4U):

| Category | Target queries | Acceptance bar |
|---|---:|---|
| Exact SKU / barcode | 10 | 100% Top-1 |
| Brand & product line | 10 | >= 95% Top-3 |
| Greek morphological variants | 10 | >= 95% Top-3 |
| Greeklish (multiple spellings per word) | 12 | >= 95% Top-3 |
| Typos (1–2 edits, transpositions) | 10 | >= 90% Top-3 |
| Multi-attribute & variation availability | 10 | 100% valid matching variation |
| Pharmacy `χωρίς` negation | 5 | 0 false-positive overrides in Top-3 |
| Wrong keyboard layout (both directions) | 5 | >= 90% recovery |
| Hidden / draft / `exclude-from-search` | 5 | 0% leakage |
| True zero-result / gibberish | 5 | Clean zero-result state |

Run this suite automatically via CLI in CI against a staging collection after every normalizer or weight change.

### 8.2 Performance targets

| Metric | Target |
|---|---|
| Gateway + Typesense search latency (p95) | <= 25 ms |
| End-to-end autocomplete response in Greece (p95) | <= 80 ms |
| Full reindex (6,500 products) | <= 30 seconds |
| Stock/price single-product `PATCH` propagation | <= 5 seconds |

---

## 9. Four-Week Implementation Roadmap

### Week 1 — Search Core & Greek Pipeline
- Provision Docker Compose stack (`nginx`, `typesense`, `search-gateway`, `postgres`/`sqlite`).
- Implement Gateway normalization pipeline: literal folding, compound splitter, Ntais Greek Stemmer, Greeklish canonicalizer, bidirectional QWERTY recovery, `χωρίς` negation detector.
- Implement unit test suite covering 100+ Greek/Greeklish/brand/SKU edge cases.
- Create Typesense collection schema, alias swap helper, `multi_search` handler, and `/v1/explain` endpoint.
- Validate against the 60–80 query Golden Dataset using a sample product export.

### Week 2 — Thin WooCommerce Sync Plugin
- Build `ProductExtractor` (inspect actual WoodMart/WooCommerce brand taxonomy, GTIN/EAN meta fields, variation attributes, and `product_visibility`).
- Implement WP-CLI `reindex` (bulk JSONL + atomic alias swap), `sync`, `status`, and `explain`.
- Implement Action Scheduler deduplicated `DirtyQueue` + fast stock/price `PATCH` hooks + nightly reconciler.
- Stress-test against a simulated ERP bulk stock import (5,000+ product updates) to verify zero checkout or admin slowdown.

### Week 3 — `kaizershop.gr`-Grade Frontend & WoodMart Integration
- Build lightweight TypeScript instant overlay (categories, brands, highlighted product cards, badges, keyboard nav, `AbortController`, empty-focus popular queries).
- Add mobile full-screen search modal and `el-GR` Web Speech voice search.
- Build Typesense-powered faceted Search Results view with URL-synced filters and sorting inside WoodMart's shop layout.
- Wire feature flag and automatic fallback to Relevanssi / default WooCommerce search.

### Week 4 — Analytics, Admin Dashboard & Pilot Cutover
- Implement anonymized search event ingestion (`search`, `click`, `zero_result`, `reformulation`) with GDPR safeguards.
- Build a lightweight multi-tenant admin dashboard (for agency operations + optional client view): zero-result queries, top queries, CTR, 1-click directional synonyms, product pinning/redirects, index health.
- Deploy in shadow mode on pilot stores for 5–7 days, compare metrics against Relevanssi, then cut over live and package onboarding playbook for paying clients.

---

## 10. Explicitly Deferred (Post-Version 1)

- **Semantic / vector hybrid search:** Typesense supports built-in embeddings/vector search natively, so it can be added cleanly in Phase 2 without changing the architecture.
- **Automated cross-client AI synonym worker:** Introduce once real multi-store zero-result logs accumulate; always keep human approval.
- **Per-user personalized search ranking:** Unnecessary for Version 1 and complicates GDPR compliance.
- **Self-serve client signup & billing portal:** Manual tenant provisioning takes under 2 minutes and is sufficient for the first 20–30 clients.

---

## 11. Summary of Changes vs Previous Architectural Review

| Area in `greek-woocommerce-search-plan-review.md` | Decision in this plan |
|---|---|
| Custom 7-table MySQL inverted index & PHP `FuzzyMatcher` | **Replaced** by Typesense (eliminates ~80% of custom search code) |
| WordPress `RestController.php` (`wp-json`) autocomplete | **Replaced** by direct Browser -> Gateway -> Typesense calls (zero WP bootstrap) |
| Custom `QueryAnalyzer` regex parser for price/intent | **Simplified** to compound token splitting + `χωρίς` negation + live UI facets |
| `posts_pre_query` archive integration | **Bypassed** via Typesense-powered faceted search results view |
| 250 manually graded queries for `NDCG@10` before Phase 1 | **Right-sized** to 60–80 real Golden Queries runnable in CI from Week 1 |
| Multi-channel Greek normalization, variation co-occurrence, dirty queue, directional synonyms, `explain` CLI, GDPR protection, Relevanssi fallback | **Preserved and hardened** |
