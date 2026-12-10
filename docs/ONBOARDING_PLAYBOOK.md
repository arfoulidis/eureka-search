# Client Onboarding & Pilot Cutover Playbook

Operational runbook for provisioning a new WooCommerce client on the managed Eureka Search server, running Shadow Mode, cutting over live, and auditing GDPR compliance.

---

## 1. Tenant Provisioning (2 Minutes)

1. Generate two high-entropy keys (32+ random hex/base64 chars):
   - `publicToken` (`pub_<client>_...`) — browser-safe, read-only, Origin-restricted.
   - `ingestKey` (`ing_<client>_...`) — server-to-server only.
2. Add the tenant entry to `gateway/tenants.json` on the EU search server:
   ```json
   {
     "id": "clientstore",
     "publicToken": "pub_clientstore_...",
     "ingestKey": "ing_clientstore_...",
     "origins": ["https://clientstore.gr", "https://www.clientstore.gr"],
     "active": true,
     "synonyms": [],
     "redirects": [],
     "pins": [],
     "popularQueries": ["αντηλιακό", "κρέμα προσώπου"],
     "sensitivePatterns": ["hiv", "αφροδισια"]
   }
   ```
3. Reload the gateway (`docker compose restart gateway` or SIGHUP/redeploy). Boot automatically creates `store_<tenant>_products` and `store_<tenant>_taxonomies` aliases if missing.
4. Confirm `/healthz` returns `200 {"ok":true}` and tenant appears in `/admin` (`GET /v1/admin/tenants`).

---

## 2. WordPress Plugin Deployment & Initial Sync

1. Deploy `eureka-search-wp/` into `wp-content/plugins/eureka-search/` and activate it.
2. Add credentials in `wp-config.php` (never store `ingestKey` in the DB if avoidable):
   ```php
   define('EUREKA_SEARCH_URL', 'https://search.youragency.gr');
   define('EUREKA_SEARCH_INGEST_KEY', 'ing_clientstore_...');
   define('EUREKA_SEARCH_PUBLIC_KEY', 'pub_clientstore_...');
   ```
3. Verify brand taxonomy & GTIN meta keys in **WooCommerce → Eureka Search**, or inspect one product via WP-CLI:
   ```sh
   wp eureka-search sync 123 --show
   ```
4. Run full zero-downtime atomic reindex and verify health:
   ```sh
   wp eureka-search reindex
   wp eureka-search status
   ```
5. Validate pilot store Golden Queries via CLI:
   ```sh
   wp eureka-search explain "antiliaki"
   wp eureka-search explain "αντηλιακη χωρις χρωμα"
   ```

---

## 3. Shadow Mode Rollout (5–7 Days)

Before replacing the live storefront UI, measure Eureka silently alongside Relevanssi / native WooCommerce search:

1. In **WooCommerce → Eureka Search**:
   - **Sync products to the gateway:** ON
   - **Use Eureka for storefront search:** OFF
   - **Shadow mode:** ON
   - **Send anonymous search & click metrics:** ON
2. Shoppers continue using Relevanssi / native WooCommerce search untouched. On every `?s=...` search results load, `eureka-search.js` runs a silent background query and logs `search` + `found` to `POST /v1/events`.
3. After 5–7 days, open `https://search.youragency.gr/admin`:
   - Compare **Zero-Result Rate** against Relevanssi baseline.
   - Review **Zero-Result Queries** tab and add 1-click synonyms, redirects, or product pins directly in `/admin`.
   - Confirm gateway p95 latency (`<= 25 ms`) and zero missed product syncs (`wp eureka-search reconcile`).

---

## 4. Live Cutover & Instant Rollback

1. In **WooCommerce → Eureka Search**:
   - **Shadow mode:** OFF
   - **Use Eureka for storefront search:** ON
   - **Replace search results page with Eureka faceted view:** ON
2. Verify on live storefront:
   - Instant overlay renders popular queries + categories on focus, 2-column results on typing, and `el-GR` voice mic (in supported browsers).
   - `?s=<query>` renders the faceted results grid with URL-synced filters (`cat`, `brand`, `in_stock`, `on_sale`, `min_price`, `max_price`, `sort`).
3. **Instant rollback options (zero code deploy):**
   - Per-request bypass: append `?eureka_fallback=1` to any search URL (automatic if gateway times out `> 1.5 s`).
   - Site-wide kill switch: uncheck **Use Eureka for storefront search** in **WooCommerce → Eureka Search**.
   - Offboarding: set `"active": false` for the tenant in `gateway/tenants.json` (immediate `401` at gateway without WordPress access).

---

## 5. GDPR Art. 9 Pharmacy Audit & Backups

- **Nginx (`nginx/nginx.conf`):** `access_log off;` — zero client IPs or query strings on disk.
- **SQLite (`gateway/src/db.ts`):** `search_events` stores only `tenant_id`, `day`, `ts`, `event_type`, `query_norm`, `found`, `clicked_id`, `position`, `prev_query` — zero IP, cookie, `user_id`, or `order_id` columns.
- **Sensitive-query denylist:** Configure `sensitivePatterns` per pharmacy tenant (and/or `SENSITIVE_QUERY_DENYLIST` env). Matching queries increment `daily_stats` totals only and never store raw query text.
- **90-day auto-purge:** `AnalyticsStore::purgeExpired(90)` runs on gateway boot and every 24h (also triggerable via `POST /v1/admin/purge` in `/admin`).
- **Daily Typesense snapshots:** Schedule `POST /operations/snapshot?snapshot_path=/snapshots/YYYY-MM-DD` and sync `./backups` to encrypted off-box EU storage.
