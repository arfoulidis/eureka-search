<?php

use EurekaSearch\Config;
use EurekaSearch\Plugin;
use EurekaSearch\State;
use EurekaSearch\Sync\QueueStore;

final class T
{
    public static int $passed = 0;
    public static int $failed = 0;

    public static function section(string $name): void
    {
        echo "\n=== $name ===\n";
    }

    public static function ok(bool $cond, string $label): void
    {
        if ($cond) {
            self::$passed++;
            echo "  [PASS] $label\n";
        } else {
            self::$failed++;
            echo "  [FAIL] $label\n";
        }
    }

    public static function eq(mixed $actual, mixed $expected, string $label): void
    {
        if ($actual === $expected) {
            self::$passed++;
            echo "  [PASS] $label\n";
        } else {
            self::$failed++;
            echo "  [FAIL] $label\n";
            echo '    expected: ' . wp_json_encode($expected, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n";
            echo '    actual:   ' . wp_json_encode($actual, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n";
        }
    }

    public static function done(): never
    {
        echo "\nSummary: " . self::$passed . ' passed, ' . self::$failed . " failed\n";
        exit(self::$failed > 0 ? 1 : 0);
    }

    /** Temporarily disable sync hooks while creating/cleaning fixtures so queue and fast lane stay clean. */
    private static function withoutSync(callable $fn): mixed
    {
        $prev = get_option(Config::OPTION, []);
        $arr = is_array($prev) ? $prev : [];
        $arr['sync_enabled'] = 0;
        update_option(Config::OPTION, $arr, false);
        try {
            return $fn();
        } finally {
            update_option(Config::OPTION, $prev, false);
        }
    }

    public static function cleanup(): void
    {
        self::withoutSync(static function (): void {
            global $wpdb;
            $ids = $wpdb->get_col("SELECT DISTINCT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_eureka_test' AND meta_value = '1'");
            foreach ($ids as $id) {
                $id = (int) $id;
                $children = get_posts(['post_type' => 'product_variation', 'post_parent' => $id, 'post_status' => 'any', 'fields' => 'ids', 'numberposts' => -1]);
                foreach ($children as $cid) {
                    wp_delete_post((int) $cid, true);
                }
                wp_delete_post($id, true);
            }

            foreach (['Αντηλιακά', 'Αντηλιακά Προσώπου', 'Περιποίηση'] as $catName) {
                $t = get_term_by('name', $catName, 'product_cat');
                if ($t && !is_wp_error($t)) {
                    wp_delete_term($t->term_id, 'product_cat');
                }
            }
            $brandTax = Config::brandTaxonomy();
            if ($brandTax) {
                $t = get_term_by('name', 'Frezyderm', $brandTax);
                if ($t && !is_wp_error($t)) {
                    wp_delete_term($t->term_id, $brandTax);
                }
            }
            if (taxonomy_exists('pa_color')) {
                foreach (['mavro', 'lefko'] as $slug) {
                    $t = get_term_by('slug', $slug, 'pa_color');
                    if ($t && !is_wp_error($t)) {
                        wp_delete_term($t->term_id, 'pa_color');
                    }
                }
            }

            (new QueueStore())->clear();
            delete_transient(State::FAST_DOWN);
            delete_option(State::REINDEXING);
            delete_option(State::TAX_DIRTY);
            delete_option(State::STATUS);

            $hooks = Plugin::hooks();
            if ($hooks && $hooks->pending()) {
                $hooks->flush();
                (new QueueStore())->clear();
            }
        });
    }

    public static function fixtures(): array
    {
        return self::withoutSync(static function (): array {
            $parentCat = wp_insert_term('Περιποίηση', 'product_cat');
            $parentCatId = is_wp_error($parentCat) ? (int) $parentCat->get_error_data() : (int) $parentCat['term_id'];
            $childCat = wp_insert_term('Αντηλιακά', 'product_cat', ['parent' => $parentCatId]);
            $childCatId = is_wp_error($childCat) ? (int) $childCat->get_error_data() : (int) $childCat['term_id'];
            delete_option('product_cat_children');
            clean_term_cache([$parentCatId, $childCatId], 'product_cat');

            $brandTax = Config::brandTaxonomy();
            $brandId = null;
            if ($brandTax) {
                $b = wp_insert_term('Frezyderm', $brandTax);
                $brandId = is_wp_error($b) ? (int) $b->get_error_data() : (int) $b['term_id'];
            }

            if (!wc_attribute_taxonomy_id_by_name('color')) {
                wc_create_attribute(['name' => 'Χρώμα', 'slug' => 'color', 'type' => 'select', 'order_by' => 'menu_order', 'has_archives' => false]);
                delete_transient('wc_attribute_taxonomies');
            }
            if (!taxonomy_exists('pa_color')) {
                register_taxonomy('pa_color', ['product'], ['hierarchical' => false, 'show_ui' => true, 'query_var' => true]);
            }
            $mavro = wp_insert_term('Μαύρο', 'pa_color', ['slug' => 'mavro']);
            $mavroId = is_wp_error($mavro) ? (int) $mavro->get_error_data() : (int) $mavro['term_id'];
            $lefko = wp_insert_term('Λευκό', 'pa_color', ['slug' => 'lefko']);
            $lefkoId = is_wp_error($lefko) ? (int) $lefko->get_error_data() : (int) $lefko['term_id'];

            // 1. Simple product
            $simple = new \WC_Product_Simple();
            $simple->set_name('Frezyderm Αντηλιακή Κρέμα Προσώπου SPF50+ Χωρίς Χρώμα 50ml');
            $simple->set_sku('ES-FRZ-50');
            $simple->set_regular_price('23');
            $simple->set_sale_price('17.5');
            $simple->set_price('17.5');
            $simple->set_manage_stock(true);
            $simple->set_stock_quantity(41);
            $simple->set_stock_status('instock');
            $simple->set_status('publish');
            $simple->set_catalog_visibility('visible');
            $simple->set_category_ids([$childCatId]);
            $spfAttr = new \WC_Product_Attribute();
            $spfAttr->set_id(0);
            $spfAttr->set_name('SPF');
            $spfAttr->set_options(['50+']);
            $spfAttr->set_visible(true);
            $spfAttr->set_variation(false);
            $simple->set_attributes([$spfAttr]);
            $simple->update_meta_data('_ean', '5202888200106');
            $simple->update_meta_data('_eureka_test', '1');
            $simpleId = $simple->save();
            if ($brandTax && $brandId) {
                wp_set_object_terms($simpleId, [$brandId], $brandTax);
            }

            // 2. Variable product + 3 variations
            $variable = new \WC_Product_Variable();
            $variable->set_name('Κολάν Αθλητικό Seamless');
            $variable->set_sku('ES-KOL-01');
            $variable->set_status('publish');
            $variable->set_catalog_visibility('visible');

            $colorAttr = new \WC_Product_Attribute();
            $colorAttr->set_id((int) wc_attribute_taxonomy_id_by_name('color'));
            $colorAttr->set_name('pa_color');
            $colorAttr->set_options([$mavroId, $lefkoId]);
            $colorAttr->set_visible(true);
            $colorAttr->set_variation(true);

            $sizeAttr = new \WC_Product_Attribute();
            $sizeAttr->set_id(0);
            $sizeAttr->set_name('Size');
            $sizeAttr->set_options(['M', 'L']);
            $sizeAttr->set_visible(true);
            $sizeAttr->set_variation(true);

            $variable->set_attributes([$colorAttr, $sizeAttr]);
            $variable->update_meta_data('_eureka_test', '1');
            $variableId = $variable->save();
            wp_set_object_terms($variableId, [$mavroId, $lefkoId], 'pa_color');

            $varSpecs = [
                ['sku' => 'ES-KOL-BLK-M', 'attrs' => ['pa_color' => 'mavro', 'size' => 'M'], 'price' => '25', 'stock' => 'instock', 'ean' => '5200000000017'],
                ['sku' => 'ES-KOL-WHT-L', 'attrs' => ['pa_color' => 'lefko', 'size' => 'L'], 'price' => '29', 'stock' => 'instock', 'ean' => null],
                ['sku' => 'ES-KOL-BLK-L', 'attrs' => ['pa_color' => 'mavro', 'size' => 'L'], 'price' => '22', 'stock' => 'outofstock', 'ean' => null],
            ];
            $varIds = [];
            foreach ($varSpecs as $spec) {
                $v = new \WC_Product_Variation();
                $v->set_parent_id($variableId);
                $v->set_sku($spec['sku']);
                $v->set_attributes($spec['attrs']);
                $v->set_regular_price($spec['price']);
                $v->set_price($spec['price']);
                $v->set_stock_status($spec['stock']);
                $v->set_status('publish');
                if ($spec['ean'] !== null) {
                    $v->update_meta_data('_ean', $spec['ean']);
                }
                $v->update_meta_data('_eureka_test', '1');
                $varIds[] = $v->save();
            }
            \WC_Product_Variable::sync($variableId);

            // 3. Visibility / status edge cases
            $makeSimple = static function (string $name, string $sku, string $status, string $vis, string $price = '10'): int {
                $p = new \WC_Product_Simple();
                $p->set_name($name);
                $p->set_sku($sku);
                $p->set_regular_price($price);
                $p->set_price($price);
                $p->set_stock_status('instock');
                $p->set_status($status);
                $p->set_catalog_visibility($vis);
                $p->update_meta_data('_eureka_test', '1');
                return $p->save();
            };

            $hiddenId = $makeSimple('Hidden Test Product', 'ES-HIDDEN-1', 'publish', 'hidden');
            $catalogOnlyId = $makeSimple('Catalog Only Test Product', 'ES-CATALOG-1', 'publish', 'catalog');
            $draftId = $makeSimple('Draft Test Product', 'ES-DRAFT-1', 'draft', 'visible');
            $searchOnlyId = $makeSimple('Search Only Test Product', 'ES-SEARCH-1', 'publish', 'search');

            // 4. Bulk products
            $bulkIds = [];
            for ($i = 1; $i <= 15; $i++) {
                $bulkIds[] = $makeSimple("Bulk Test Product $i", "ES-BULK-$i", 'publish', 'visible', '10');
            }

            (new QueueStore())->clear();
            return [
                'simple' => $simpleId,
                'variable' => $variableId,
                'variations' => $varIds,
                'hidden' => $hiddenId,
                'catalog_only' => $catalogOnlyId,
                'draft' => $draftId,
                'search_only' => $searchOnlyId,
                'bulk' => $bulkIds,
                'cat_child' => $childCatId,
                'cat_parent' => $parentCatId,
            ];
        });
    }
}

final class HttpMock
{
    /** @var array<int, array{method:string, url:string, headers:array, body:mixed}> */
    private array $requests = [];
    /** @var callable|null */
    public $respond = null;
    private \Closure $hook;

    public function __construct()
    {
        $this->hook = function ($pre, array $args, string $url) {
            $method = strtoupper((string) ($args['method'] ?? 'GET'));
            $rawBody = $args['body'] ?? null;
            $decoded = is_string($rawBody) && $rawBody !== '' ? json_decode($rawBody, true) : $rawBody;
            $this->requests[] = [
                'method' => $method,
                'url' => $url,
                'headers' => (array) ($args['headers'] ?? []),
                'body' => $decoded,
            ];

            if ($this->respond !== null) {
                $custom = ($this->respond)($method, $url, $decoded);
                if ($custom instanceof \WP_Error) {
                    return $custom;
                }
                if (is_array($custom) && count($custom) === 2 && is_int($custom[0])) {
                    return [
                        'headers' => [],
                        'body' => wp_json_encode($custom[1]),
                        'response' => ['code' => $custom[0], 'message' => ''],
                        'cookies' => [],
                    ];
                }
            }

            $payload = ['ok' => true];
            if (is_array($decoded)) {
                if (isset($decoded['products'])) {
                    $payload['imported'] = count($decoded['products']);
                } elseif (isset($decoded['items'])) {
                    $payload['imported'] = count($decoded['items']);
                } elseif (isset($decoded['ids'])) {
                    $payload['deleted'] = count($decoded['ids']);
                }
            }
            return [
                'headers' => [],
                'body' => wp_json_encode($payload),
                'response' => ['code' => 200, 'message' => 'OK'],
                'cookies' => [],
            ];
        };
        add_filter('pre_http_request', $this->hook, 10, 3);
    }

    public function last(): ?array
    {
        return $this->requests ? $this->requests[array_key_last($this->requests)] : null;
    }

    public function find(string $method, string $pathSuffix): array
    {
        $method = strtoupper($method);
        return array_values(array_filter(
            $this->requests,
            static fn (array $r) => $r['method'] === $method && str_ends_with((string) parse_url($r['url'], PHP_URL_PATH), $pathSuffix)
        ));
    }

    public function count(): int
    {
        return count($this->requests);
    }

    public function reset(): void
    {
        $this->requests = [];
        $this->respond = null;
    }

    public function stop(): void
    {
        remove_filter('pre_http_request', $this->hook, 10);
    }
}
