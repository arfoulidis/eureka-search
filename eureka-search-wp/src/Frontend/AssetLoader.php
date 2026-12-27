<?php

namespace EurekaSearch\Frontend;

use EurekaSearch\Config;
use EurekaSearch\Sync\ProductExtractor;
use EurekaSearch\Sync\TranslatePress;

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

        $customCss = [];
        $accent = Config::accentColor();
        if ($accent !== '') {
            $customCss[] = ':root{--es-primary:' . $accent . ';}';
        }
        $cols = Config::gridColumns();
        if ($cols >= 2) {
            $customCss[] = '@media(min-width:900px){.es-grid{grid-template-columns:repeat(' . $cols . ',minmax(0,1fr));}}';
        }
        if ($customCss) {
            wp_add_inline_style('eureka-search', implode('', $customCss));
        }

        wp_enqueue_script('eureka-search', $url . 'assets/dist/eureka-search.js', [], $jsVer, ['strategy' => 'defer', 'in_footer' => true]);
        wp_add_inline_script(
            'eureka-search',
            'window.EurekaSearchConfig=' . wp_json_encode($this->config(), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . ';',
            'before'
        );
    }

    public function config(): array
    {
        $trpLang = TranslatePress::currentLanguage();
        $locale = $trpLang ?: (string) get_locale();
        $el = str_starts_with($locale, 'el');

        $i18n = $el ? [
            'searchPlaceholder' => 'Αναζήτηση προϊόντων, SKU ή barcode…',
            'searchLabel' => 'Αναζήτηση προϊόντων',
            'popular' => 'Δημοφιλείς αναζητήσεις',
            'recent' => 'Πρόσφατες αναζητήσεις',
            'suggestions' => 'Προτάσεις',
            'categories' => 'Κατηγορίες',
            'brands' => 'Μάρκες',
            'products' => 'Προϊόντα',
            'viewAll' => 'Προβολή όλων (%d)',
            'noResults' => 'Δεν βρέθηκαν προϊόντα.',
            'zeroFallbackHeading' => 'Δημοφιλή προϊόντα που μπορεί να σας ενδιαφέρουν',
            'inStock' => 'Διαθέσιμο',
            'outOfStock' => 'Εξαντλημένο',
            'onSale' => 'Σε προσφορά',
            'addToCart' => 'Στο καλάθι',
            'addedToCart' => 'Προστέθηκε ✓',
            'selectOptions' => 'Επιλογή',
            'voiceStart' => 'Φωνητική αναζήτηση',
            'voiceStop' => 'Διακοπή φωνητικής αναζήτησης',
            'clear' => 'Καθαρισμός',
            'close' => 'Κλείσιμο',
            'filters' => 'Φίλτρα',
            'filterSearch' => 'Αναζήτηση φίλτρου…',
            'showMore' => 'Περισσότερα (%d)',
            'showLess' => 'Λιγότερα',
            'clearFilters' => 'Καθαρισμός φίλτρων',
            'apply' => 'Εφαρμογή',
            'sortLabel' => 'Ταξινόμηση',
            'sortRelevance' => 'Σχετικότητα',
            'sortPopular' => 'Δημοφιλέστερα',
            'sortRating' => 'Βαθμολογία',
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
            'recent' => 'Recent searches',
            'suggestions' => 'Suggestions',
            'categories' => 'Categories',
            'brands' => 'Brands',
            'products' => 'Products',
            'viewAll' => 'View all (%d)',
            'noResults' => 'No products found.',
            'zeroFallbackHeading' => 'Popular products you might like',
            'inStock' => 'In stock',
            'outOfStock' => 'Out of stock',
            'onSale' => 'On sale',
            'addToCart' => 'Add to cart',
            'addedToCart' => 'Added ✓',
            'selectOptions' => 'Select options',
            'voiceStart' => 'Voice search',
            'voiceStop' => 'Stop voice search',
            'clear' => 'Clear',
            'close' => 'Close',
            'filters' => 'Filters',
            'filterSearch' => 'Filter options…',
            'showMore' => 'Show more (%d)',
            'showLess' => 'Show less',
            'clearFilters' => 'Clear filters',
            'apply' => 'Apply',
            'sortLabel' => 'Sort by',
            'sortRelevance' => 'Relevance',
            'sortPopular' => 'Most popular',
            'sortRating' => 'Top rated',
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

        $searchUrl = $trpLang ? TranslatePress::localizeUrl(home_url('/'), $trpLang) : home_url('/');
        $ajaxUrl = class_exists(\WC_AJAX::class) ? \WC_AJAX::get_endpoint('%%endpoint%%') : '';
        $isShadow = FallbackGuard::isShadowMode();
        $nativeFound = null;
        if ($isShadow && is_search() && isset($GLOBALS['wp_query']) && $GLOBALS['wp_query'] instanceof \WP_Query) {
            $nativeFound = (int) $GLOBALS['wp_query']->found_posts;
        }

        $cfg = [
            'gatewayUrl' => Config::gatewayUrl(),
            'publicKey' => Config::publicKey(),
            'searchUrl' => $searchUrl,
            'ajaxUrl' => $ajaxUrl,
            'selector' => Config::searchSelector(),
            'currencySymbol' => $symbol,
            'currencyPos' => (string) get_option('woocommerce_currency_pos', 'right_space'),
            'locale' => $locale,
            'popularQueries' => Config::popularQueries(),
            'attributeLabels' => ProductExtractor::attributeLabels(),
            'variationAttributes' => ProductExtractor::variationAttributeKeys(),
            'showAddToCart' => Config::showAddToCart(),
            'showSku' => Config::showSku(),
            'showRating' => Config::showRating(),
            'defaultSort' => Config::defaultSort(),
            'resultsMount' => '#eureka-search-results',
            'isResultsPage' => FallbackGuard::shouldInterceptResults(),
            'shadowMode' => $isShadow,
            'analyticsEnabled' => Config::analyticsEnabled(),
            'initialQuery' => is_search() ? (string) get_search_query() : '',
            'timeoutMs' => 1500,
            'i18n' => (array) apply_filters('eureka_search_i18n', $i18n, $locale),
        ];
        if ($trpLang) {
            $cfg['lang'] = $trpLang;
        }
        if ($nativeFound !== null) {
            $cfg['nativeFound'] = $nativeFound;
        }
        return $cfg;
    }
}
