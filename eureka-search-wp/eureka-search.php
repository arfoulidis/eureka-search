<?php
/**
 * Plugin Name:       Eureka Search
 * Description:       Greek-first managed search for WooCommerce. Syncs products to the Eureka Search Gateway.
 * Version:           0.1.0
 * Requires at least: 6.4
 * Requires PHP:      8.1
 * Requires Plugins:  woocommerce
 * WC requires at least: 8.0
 * Text Domain:       eureka-search
 * License:           Proprietary
 */

defined('ABSPATH') || exit;

const EUREKA_SEARCH_VERSION = '0.1.0';
const EUREKA_SEARCH_FILE = __FILE__;

// PSR-4 autoload without Composer (composer.json kept for tooling).
spl_autoload_register(static function (string $class): void {
    $prefix = 'EurekaSearch\\';
    if (strncmp($class, $prefix, strlen($prefix)) !== 0) {
        return;
    }
    $file = __DIR__ . '/src/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
    if (is_file($file)) {
        require $file;
    }
});

register_activation_hook(__FILE__, [EurekaSearch\Plugin::class, 'activate']);
register_deactivation_hook(__FILE__, [EurekaSearch\Plugin::class, 'deactivate']);
add_action('plugins_loaded', [EurekaSearch\Plugin::class, 'boot']);

add_action('before_woocommerce_init', static function (): void {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});
