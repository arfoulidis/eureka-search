<?php

namespace EurekaSearch\Frontend;

use EurekaSearch\Config;

/** Enqueues the compiled JS/CSS (< 15 KB gzipped) and browser-safe window.EurekaSearchConfig. */
final class AssetLoader
{
    public function register(): void
    {
        add_action('wp_enqueue_scripts', [$this, 'enqueue'], 999);
    }

    public function enqueue(): void
    {
        if (!FallbackGuard::shouldLoadAssets()) {
            return;
        }
        $root = dirname(EUREKA_SEARCH_FILE);
        $url = plugins_url('/', EUREKA_SEARCH_FILE);
        $cssPath = $root . '/assets/dist/eureka-search.css';
        $jsPath = $root . '/assets/dist/eureka-search.js';

        $cssVer = is_file($cssPath) ? (string) filemtime($cssPath) : EUREKA_SEARCH_VERSION;
        $jsVer = is_file($jsPath) ? (string) filemtime($jsPath) : EUREKA_SEARCH_VERSION;

        wp_enqueue_style('eureka-search', $url . 'assets/dist/eureka-search.css', [], $cssVer);
        wp_enqueue_script('eureka-search', $url . 'assets/dist/eureka-search.js', [], $jsVer, ['strategy' => 'defer', 'in_footer' => true]);
        wp_add_inline_script(
            'eureka-search',
            'window.EurekaSearchConfig=' . wp_json_encode($this->config(), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . ';',
            'before'
        );
    }

    public function config(): array
    {
        $locale = (string) get_locale();
        $el = str_starts_with($locale, 'el');

        $i18n = $el ? [
            'searchPlaceholder' => 'Αναζήτηση προϊόντων, SKU ή barcode…',
            'searchLabel' => 'Αναζήτηση προϊόντων',
            'popular' => 'Δημοφιλείς αναζητήσεις',
            'categories' => 'Κατηγορίες',
            'brands' => 'Μάρκες',
            'products' => 'Προϊόντα',
            'viewAll' => 'Προβολή όλων (%d)',
            'noResults' => 'Δεν βρέθηκαν προϊόντα.',
            'inStock' => 'Διαθέσιμο',
            'outOfStock' => 'Εξαντλημένο',
            'onSale' => 'Σε προσφορά',
            'voiceStart' => 'Φωνητική αναζήτηση',
            'voiceStop' => 'Διακοπή φωνητικής αναζήτησης',
            'clear' => 'Καθαρισμός',
            'close' => 'Κλείσιμο',
            'filters' => 'Φίλτρα',
            'clearFilters' => 'Καθαρισμός φίλτρων',
            'apply' => 'Εφαρμογή',
            'sortLabel' => 'Ταξινόμηση',
            'sortRelevance' => 'Σχετικότητα',
            'sortPriceAsc' => 'Τιμή: χαμηλή προς υψηλή',
            'sortPriceDesc' => 'Τιμή: υψηλή προς χαμηλή',
            'sortNewest' => 'Νεότερα',
            'price' => 'Τιμή',
            'minPrice' => 'Ελάχιστη τιμή',
            'maxPrice' => 'Μέγιστη τιμή',
            'resultsCount' => '%d προϊόντα',
            'didYouMean' => 'Μήπως εννοείτε: %s',
            'relaxedNotice' => 'Εμφανίζονται κοντινά αποτελέσματα',
            'previous' => 'Προηγούμενη',
            'next' => 'Επόμενη',
            'loading' => 'Αναζήτηση…',
            'redirectCta' => 'Μετάβαση',
            'searchError' => 'Προσωρινό σφάλμα αναζήτησης.',
            'retry' => 'Δοκιμή ξανά',
        ] : [
            'searchPlaceholder' => 'Search products, SKU or barcode…',
            'searchLabel' => 'Search products',
            'popular' => 'Popular searches',
            'categories' => 'Categories',
            'brands' => 'Brands',
            'products' => 'Products',
            'viewAll' => 'View all (%d)',
            'noResults' => 'No products found.',
            'inStock' => 'In stock',
            'outOfStock' => 'Out of stock',
            'onSale' => 'On sale',
            'voiceStart' => 'Voice search',
            'voiceStop' => 'Stop voice search',
            'clear' => 'Clear',
            'close' => 'Close',
            'filters' => 'Filters',
            'clearFilters' => 'Clear filters',
            'apply' => 'Apply',
            'sortLabel' => 'Sort by',
            'sortRelevance' => 'Relevance',
            'sortPriceAsc' => 'Price: low to high',
            'sortPriceDesc' => 'Price: high to low',
            'sortNewest' => 'Newest',
            'price' => 'Price',
            'minPrice' => 'Min price',
            'maxPrice' => 'Max price',
            'resultsCount' => '%d products',
            'didYouMean' => 'Showing results for: %s',
            'relaxedNotice' => 'Showing partial matches',
            'previous' => 'Previous',
            'next' => 'Next',
            'loading' => 'Searching…',
            'redirectCta' => 'Go',
            'searchError' => 'Temporary search error.',
            'retry' => 'Retry',
        ];

        $symbol = function_exists('get_woocommerce_currency_symbol')
            ? html_entity_decode((string) get_woocommerce_currency_symbol(), ENT_QUOTES | ENT_HTML5, 'UTF-8')
            : '€';

        return [
            'gatewayUrl' => Config::gatewayUrl(),
            'publicKey' => Config::publicKey(),
            'searchUrl' => home_url('/'),
            'selector' => Config::searchSelector(),
            'currencySymbol' => $symbol,
            'currencyPos' => (string) get_option('woocommerce_currency_pos', 'right_space'),
            'locale' => $locale,
            'popularQueries' => Config::popularQueries(),
            'resultsMount' => '#eureka-search-results',
            'isResultsPage' => FallbackGuard::shouldInterceptResults(),
            'shadowMode' => FallbackGuard::isShadowMode(),
            'analyticsEnabled' => Config::analyticsEnabled(),
            'initialQuery' => is_search() ? (string) get_search_query() : '',
            'timeoutMs' => 1500,
            'i18n' => (array) apply_filters('eureka_search_i18n', $i18n, $locale),
        ];
    }
}
