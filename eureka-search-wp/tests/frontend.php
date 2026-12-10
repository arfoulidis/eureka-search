<?php
/**
 * Frontend PHP integration tests inside real WordPress + WooCommerce (dev-env.sh).
 *   eureka-search-wp/bin/dev-env.sh wp eval-file eureka-search-wp/tests/frontend.php
 */

use EurekaSearch\Config;
use EurekaSearch\Frontend\AssetLoader;
use EurekaSearch\Frontend\FallbackGuard;
use EurekaSearch\Frontend\SearchTemplate;

require __DIR__ . '/helpers.php';

T::section('FallbackGuard');
$prevOpt = get_option(Config::OPTION, []);
$origGet = $_GET;

try {
    $setSearch = static function (int $val) use ($prevOpt): void {
        $arr = is_array($prevOpt) ? $prevOpt : [];
        $arr['search_enabled'] = $val;
        update_option(Config::OPTION, $arr, false);
    };

    $setSearch(0);
    unset($_GET['eureka_fallback']);
    T::eq(FallbackGuard::isEnabled(), false, 'disabled when search_enabled=0');

    $setSearch(1);
    T::eq(FallbackGuard::isEnabled(), true, 'enabled when search_enabled=1 and keys set');

    $_GET['eureka_fallback'] = '1';
    T::eq(FallbackGuard::isFallbackRequest(), true, 'eureka_fallback=1 detected');
    T::eq(FallbackGuard::isEnabled(), false, 'disabled when eureka_fallback=1');
    unset($_GET['eureka_fallback']);

    add_filter('eureka_search_frontend_enabled', '__return_false');
    T::eq(FallbackGuard::isEnabled(), false, 'filter eureka_search_frontend_enabled overrides');
    remove_filter('eureka_search_frontend_enabled', '__return_false');

    // Simulate main search query
    global $wp_query;
    $wp_query = new \WP_Query(['s' => 'antiliaki']);
    T::ok(is_search(), 'is_search true in simulated query');
    T::eq(FallbackGuard::shouldInterceptResults(), true, 'shouldInterceptResults true on search');

    $_GET['eureka_fallback'] = '1';
    T::eq(FallbackGuard::shouldInterceptResults(), false, 'shouldInterceptResults false when eureka_fallback=1');
    unset($_GET['eureka_fallback']);

    // ------------------------------------------------------------------
    T::section('AssetLoader');
    $loader = new AssetLoader();
    $cfg = $loader->config();
    T::eq($cfg['publicKey'], Config::publicKey(), 'config carries publicKey');
    T::eq($cfg['gatewayUrl'], Config::gatewayUrl(), 'config carries gatewayUrl');
    T::ok(!empty($cfg['i18n']['searchPlaceholder']), 'config carries i18n');

    $loader->enqueue();
    T::ok(wp_script_is('eureka-search', 'enqueued'), 'eureka-search script enqueued');
    T::ok(wp_style_is('eureka-search', 'enqueued'), 'eureka-search style enqueued');

    $inline = wp_scripts()->get_data('eureka-search', 'before');
    $inlineJs = is_array($inline) ? implode("\n", $inline) : (string) $inline;
    T::ok(str_contains($inlineJs, 'window.EurekaSearchConfig='), 'inline script sets EurekaSearchConfig');
    T::ok(str_contains($inlineJs, Config::publicKey()), 'inline script includes publicKey');
    T::ok(!str_contains($inlineJs, Config::ingestKey()), 'inline script NEVER leaks ingestKey');

    // ------------------------------------------------------------------
    T::section('SearchTemplate');
    $tpl = new SearchTemplate();
    $sc = $tpl->shortcode();
    T::ok(str_contains($sc, 'id="eureka-search-results"'), 'shortcode mounts #eureka-search-results');
    T::ok(str_contains($sc, 'eureka_fallback=1'), 'shortcode includes noscript fallback link');

    $resolved = $tpl->template('/tmp/fallback.php');
    T::ok(str_ends_with($resolved, 'templates/search-results.php'), 'template_include resolves search-results.php');

    $q = new \WP_Query();
    $q->is_search = true;
    global $wp_the_query;
    $prevMain = $wp_the_query;
    $wp_the_query = $q;
    $short = $tpl->shortCircuitQuery(null, $q);
    $wp_the_query = $prevMain;
    T::eq($short, [], 'posts_pre_query short-circuits main search');

    // ------------------------------------------------------------------
    T::section('Shadow mode');
    $arr = is_array($prevOpt) ? $prevOpt : [];
    $arr['search_enabled'] = 0;
    $arr['shadow_mode'] = 1;
    $arr['analytics_enabled'] = 1;
    update_option(Config::OPTION, $arr, false);
    $wp_query = new \WP_Query(['s' => 'antiliaki']);
    T::eq(FallbackGuard::isEnabled(), false, 'shadow mode keeps live Eureka off');
    T::eq(FallbackGuard::isShadowMode(), true, 'isShadowMode true');
    T::eq(FallbackGuard::shouldLoadAssets(), true, 'shouldLoadAssets true in shadow mode');
    T::eq(FallbackGuard::shouldInterceptResults(), false, 'shadow mode never intercepts results');
    $scfg = (new AssetLoader())->config();
    T::eq($scfg['shadowMode'], true, 'config exposes shadowMode=true');
    T::eq($scfg['analyticsEnabled'], true, 'config exposes analyticsEnabled=true');
    T::eq($scfg['initialQuery'], 'antiliaki', 'config carries initialQuery');
} finally {
    $_GET = $origGet;
    update_option(Config::OPTION, $prevOpt, false);
}

T::done();
