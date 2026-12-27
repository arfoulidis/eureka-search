<?php

namespace EurekaSearch;

/**
 * Settings. Secrets prefer wp-config.php constants over options:
 *   define('EUREKA_SEARCH_URL', 'https://search.example.gr');
 *   define('EUREKA_SEARCH_INGEST_KEY', '...');   // server-to-server, never sent to browsers
 *   define('EUREKA_SEARCH_PUBLIC_KEY', '...');   // browser-safe, Origin-restricted
 */
final class Config
{
    public const OPTION = 'eureka_search_settings';

    /** Brand taxonomies probed in order when none is configured. */
    public const BRAND_TAXONOMIES = ['product_brand', 'pwb-brand', 'yith_product_brand', 'berocket_brand', 'pa_brand', 'pa_marka'];

    /** GTIN/EAN meta keys of common plugins. `_global_unique_id` is WooCommerce core (9.2+). */
    public const GTIN_META_KEYS = ['_global_unique_id', '_ean', '_gtin', '_barcode', '_wpm_gtin_code', '_alg_ean', 'hwp_product_gtin', 'hwp_var_gtin', '_wc_gpf_gtin'];

    private const CONSTANTS = [
        'gateway_url' => 'EUREKA_SEARCH_URL',
        'ingest_key' => 'EUREKA_SEARCH_INGEST_KEY',
        'public_key' => 'EUREKA_SEARCH_PUBLIC_KEY',
    ];

    public static function all(): array
    {
        $o = get_option(self::OPTION, []);
        return is_array($o) ? $o : [];
    }

    public static function get(string $key, mixed $default = null): mixed
    {
        $const = self::CONSTANTS[$key] ?? null;
        if ($const && defined($const)) {
            return constant($const);
        }
        return self::all()[$key] ?? $default;
    }

    public static function fromConstant(string $key): bool
    {
        $const = self::CONSTANTS[$key] ?? null;
        return $const !== null && defined($const);
    }

    public static function gatewayUrl(): string
    {
        return rtrim((string) self::get('gateway_url', ''), '/');
    }

    public static function ingestKey(): string
    {
        return (string) self::get('ingest_key', '');
    }

    public static function publicKey(): string
    {
        return (string) self::get('public_key', '');
    }

    public static function isConfigured(): bool
    {
        return self::gatewayUrl() !== '' && self::ingestKey() !== '';
    }

    /** Sync kill switch (frontend has its own switch). */
    public static function syncEnabled(): bool
    {
        return (bool) self::get('sync_enabled', true);
    }

    public static function searchEnabled(): bool
    {
        return (bool) self::get('search_enabled', false);
    }

    public static function resultsEnabled(): bool
    {
        return (bool) self::get('results_enabled', true);
    }

    public static function shadowMode(): bool
    {
        return (bool) self::get('shadow_mode', false);
    }

    public static function analyticsEnabled(): bool
    {
        return (bool) self::get('analytics_enabled', true);
    }

    public static function erpDeltaEnabled(): bool
    {
        return (bool) self::get('erp_delta_enabled', true);
    }

    public static function showAddToCart(): bool
    {
        return (bool) self::get('show_add_to_cart', true);
    }

    public static function showSku(): bool
    {
        return (bool) self::get('show_sku', false);
    }

    public static function showRating(): bool
    {
        return (bool) self::get('show_rating', true);
    }

    public static function defaultSort(): string
    {
        $s = (string) self::get('default_sort', 'relevance');
        return in_array($s, ['relevance', 'price_asc', 'price_desc', 'newest', 'rating_desc', 'popular'], true) ? $s : 'relevance';
    }

    public static function accentColor(): string
    {
        $c = trim((string) self::get('accent_color', ''));
        return preg_match('/^#[0-9a-fA-F]{3,8}$/', $c) ? $c : '';
    }

    public static function gridColumns(): int
    {
        $n = (int) self::get('grid_columns', 0);
        return $n >= 2 && $n <= 6 ? $n : 0; // 0 = auto-fill responsive
    }

    public static function searchSelector(): string
    {
        $s = trim((string) self::get('search_selector', ''));
        return $s !== '' ? $s : '.wd-search-form input[name="s"], .woocommerce-product-search input[name="s"], form[role="search"] input[name="s"]';
    }

    /** @return string[] */
    public static function popularQueries(): array
    {
        $raw = (string) self::get('popular_queries', '');
        return array_values(array_filter(array_map('trim', explode(',', $raw))));
    }

    public static function brandTaxonomy(): ?string
    {
        $t = (string) self::get('brand_taxonomy', '');
        if ($t !== '') {
            return taxonomy_exists($t) ? $t : null;
        }
        foreach (self::BRAND_TAXONOMIES as $candidate) {
            if (taxonomy_exists($candidate)) {
                return $candidate;
            }
        }
        return null;
    }

    /** @return string[] */
    public static function gtinMetaKeys(): array
    {
        $raw = (string) self::get('gtin_meta_keys', '');
        $keys = $raw === '' ? self::GTIN_META_KEYS : array_filter(array_map('trim', explode(',', $raw)));
        return array_values(array_unique((array) apply_filters('eureka_search_gtin_meta_keys', $keys)));
    }

    public static function batchSize(): int
    {
        return max(10, min(500, (int) apply_filters('eureka_search_batch_size', 100)));
    }
}
