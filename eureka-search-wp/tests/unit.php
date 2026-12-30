<?php
/**
 * Standalone PHP unit tests (no live WordPress/MySQL required):
 *   php eureka-search-wp/tests/unit.php
 *
 * Covers TranslatePress variation expansion, SettingsPage GTIN sanitization,
 * Updater force-check bypass, DriftDetector fingerprint retention, Hooks
 * transition/visibility routing, and Indexer::reindexStep() locking.
 */

declare(strict_types=1);

define('ABSPATH', __DIR__ . '/');
define('HOUR_IN_SECONDS', 3600);
define('ARRAY_A', 'ARRAY_A');
define('EUREKA_SEARCH_VERSION', '0.2.6');
define('EUREKA_SEARCH_FILE', dirname(__DIR__) . '/eureka-search.php');

// Minimal WordPress test stubs
$GLOBALS['__es_options'] = [];
$GLOBALS['__es_transients'] = [];
$GLOBALS['__es_remote_calls'] = 0;
$GLOBALS['__es_remote_body'] = '';
$GLOBALS['__es_actions'] = [];
$GLOBALS['__es_filters'] = [];

function get_option(string $key, mixed $default = false): mixed { return $GLOBALS['__es_options'][$key] ?? $default; }
function update_option(string $key, mixed $val, mixed $autoload = null): bool { $GLOBALS['__es_options'][$key] = $val; return true; }
function delete_option(string $key): bool { unset($GLOBALS['__es_options'][$key]); return true; }
function get_transient(string $key): mixed { return $GLOBALS['__es_transients'][$key] ?? false; }
function set_transient(string $key, mixed $val, int $ttl = 0): bool { $GLOBALS['__es_transients'][$key] = $val; return true; }
function delete_transient(string $key): bool { unset($GLOBALS['__es_transients'][$key]); return true; }
function get_locale(): string { return 'el'; }
function apply_filters(string $tag, mixed $val, mixed ...$args): mixed { return $val; }
function add_filter(string $tag, callable $cb, int $prio = 10, int $args = 1): void { $GLOBALS['__es_filters'][$tag][] = $cb; }
function remove_filter(string $tag, callable $cb): void {}
function add_action(string $tag, callable $cb, int $prio = 10, int $args = 1): void { $GLOBALS['__es_actions'][$tag][] = $cb; }
function did_action(string $tag): int { return 0; }
function plugin_basename(string $file): string { return 'eureka-search-wp/eureka-search.php'; }
function sanitize_key(string $key): string { return preg_replace('/[^a-z0-9_\-]/', '', strtolower($key)); }
function sanitize_text_field(string $s): string { return trim(strip_tags($s)); }
function esc_url_raw(string $url): string { return trim($url); }
function taxonomy_exists(string $t): bool { return $t === 'product_brand'; }
function is_taxonomy_hierarchical(string $t): bool { return $t === 'product_cat'; }
function get_terms(array $args): array { return $GLOBALS['__es_terms'][$args['taxonomy'] ?? ''] ?? []; }
function get_term_link(object $t, string $tax): string { return 'https://shop.gr/' . $tax . '/' . $t->slug . '/'; }
function get_term_meta(int $id, string $key, bool $single = false): mixed { return ''; }
function get_post_type(int $id): string { return 'product'; }
function is_wp_error(mixed $v): bool { return false; }
function wp_remote_get(string $url, array $args = []): array {
    $GLOBALS['__es_remote_calls']++;
    return ['response' => ['code' => 200], 'body' => $GLOBALS['__es_remote_body']];
}
function wp_remote_retrieve_response_code(array $res): int { return (int) ($res['response']['code'] ?? 0); }
function wp_remote_retrieve_body(array $res): string { return (string) ($res['body'] ?? ''); }

class WP_Post {
    public int $ID;
    public string $post_type;
    public int $post_parent = 0;
    public function __construct(int $id, string $type = 'product') { $this->ID = $id; $this->post_type = $type; }
}

class WP_Term {
    public function __construct(
        public int $term_id,
        public string $name,
        public string $slug,
        public int $count = 0,
        public int $parent = 0,
    ) {}
}

class FakeWpdb {
    public string $prefix = 'wp_';
    public string $posts = 'wp_posts';
    public string $postmeta = 'wp_postmeta';
    public string $terms = 'wp_terms';
    public string $term_taxonomy = 'wp_term_taxonomy';
    public string $term_relationships = 'wp_term_relationships';
    public array $queries = [];
    public array $lockResult = [];
    public array $fingerprints = [];
    public array $currentRows = [];
    public array $varRows = [];
    public array $savedFingerprints = [];
    public array $colResults = [];
    public array $taxPairRows = [];
    public array $taxCountRows = [];
    public function prepare(string $sql, mixed ...$args): string {
        $i = 0;
        return (string) preg_replace_callback('/%[ds]/', static function ($m) use ($args, &$i) {
            $v = $args[$i++] ?? '';
            return $m[0] === '%d' ? (string) (int) $v : "'" . addslashes((string) $v) . "'";
        }, $sql);
    }
    public function query(string $sql): int {
        $this->queries[] = $sql;
        if (str_contains($sql, 'eureka_search_fingerprints') && str_starts_with(trim($sql), 'INSERT INTO')) {
            $this->savedFingerprints[] = $sql;
        }
        return 1;
    }
    public function get_var(string $sql): mixed {
        $this->queries[] = $sql;
        if (str_contains($sql, 'GET_LOCK')) {
            return $this->lockResult ? array_shift($this->lockResult) : 1;
        }
        return null;
    }
    public function get_col(string $sql): array {
        $this->queries[] = $sql;
        return $this->colResults;
    }
    public function get_results(string $sql, string $mode = 'OBJECT'): array {
        $this->queries[] = $sql;
        if (str_contains($sql, 'FROM wp_eureka_search_fingerprints')) {
            return $this->fingerprints;
        }
        if (str_contains($sql, 'SELECT tt.term_id, p.ID AS post_id')) {
            return $this->taxPairRows;
        }
        if (str_contains($sql, 'SELECT tt.term_id, COUNT(DISTINCT p.ID) AS cnt')) {
            return $this->taxCountRows;
        }
        if (str_contains($sql, "post_type = 'product_variation'")) {
            return $this->varRows;
        }
        if (str_contains($sql, "post_type = 'product'")) {
            return $this->currentRows;
        }
        return [];
    }
}

class TRP_Translate_Press {
    public static ?self $instance = null;
    public array $settings = ['default-language' => 'el', 'publish-languages' => ['el', 'en_US']];
    public array $dict = [];
    public static function get_trp_instance(): self { return self::$instance ??= new self(); }
    public function get_component(string $name): object {
        if ($name === 'settings') {
            $s = $this->settings;
            return new class($s) {
                public function __construct(private array $s) {}
                public function get_settings(): array { return $this->s; }
            };
        }
        if ($name === 'query') {
            $d = $this->dict;
            return new class($d) {
                public function __construct(private array $d) {}
                public function get_existing_translations(array $strings, string $lang): array {
                    $out = [];
                    foreach ($strings as $s) {
                        if (isset($this->d[$lang][$s])) {
                            $out[$s] = (object) ['translated' => $this->d[$lang][$s]];
                        }
                    }
                    return $out;
                }
            };
        }
        if ($name === 'url_converter') {
            return new class {
                public function get_url_for_language(string $lang, string $url): string {
                    return str_replace('https://shop.gr/', "https://shop.gr/{$lang}/", $url);
                }
            };
        }
        return new stdClass();
    }
}

// Autoloader
spl_autoload_register(static function (string $class): void {
    $prefix = 'EurekaSearch\\';
    if (strncmp($class, $prefix, strlen($prefix)) !== 0) return;
    $file = dirname(__DIR__) . '/src/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
    if (is_file($file)) require $file;
});

$passed = 0;
$failed = 0;
$assertEq = static function (mixed $actual, mixed $expected, string $label) use (&$passed, &$failed): void {
    if ($actual === $expected) {
        $passed++;
        echo "  [PASS] {$label}\n";
    } else {
        $failed++;
        echo "  [FAIL] {$label}\n    expected: " . json_encode($expected, JSON_UNESCAPED_UNICODE) . "\n    actual:   " . json_encode($actual, JSON_UNESCAPED_UNICODE) . "\n";
    }
};

// 1. TranslatePress: expands and translates variation attributes alongside attributes
echo "\n=== TranslatePress ===\n";
$trp = TRP_Translate_Press::get_trp_instance();
$trp->dict = [
    'en_US' => [
        'Μπλούζα' => 'T-Shirt',
        'Μαύρο' => 'Black',
        'Λευκό' => 'White',
        'Μέγεθος Μ' => 'Size M',
    ],
];
$expanded = \EurekaSearch\Sync\TranslatePress::expandDocuments([[
    'id' => '42',
    'title' => 'Μπλούζα',
    'url' => 'https://shop.gr/p/42/',
    'attributes' => ['color' => ['Μαύρο', 'Λευκό'], 'size' => ['Μέγεθος Μ']],
    'variations' => [
        ['id' => '43', 'sku' => 'TS-BLK-M', 'in_stock' => true, 'color' => 'Μαύρο', 'size' => 'Μέγεθος Μ'],
        ['id' => '44', 'sku' => 'TS-WHT-M', 'in_stock' => false, 'color' => 'Λευκό', 'size' => 'Μέγεθος Μ'],
    ],
]]);
$assertEq(count($expanded), 2, 'produces 2 docs (el + en_US)');
$assertEq($expanded[1]['id'], '42:en_US', 'secondary doc id has :lang suffix');
$assertEq($expanded[1]['title'], 'T-Shirt', 'secondary title translated');
$assertEq($expanded[1]['attributes']['color'], ['Black', 'White'], 'secondary attributes translated');
$assertEq($expanded[1]['variations'][0]['color'], 'Black', 'secondary variation color translated');
$assertEq($expanded[1]['variations'][0]['size'], 'Size M', 'secondary variation size translated');
$assertEq($expanded[1]['variations'][0]['sku'], 'TS-BLK-M', 'secondary variation sku preserved');
$assertEq($expanded[1]['variations'][0]['id'], '43', 'secondary variation id preserved');

// 2. SettingsPage: preserves mixed-case GTIN meta keys
echo "\n=== SettingsPage ===\n";
$sp = new \EurekaSearch\Admin\SettingsPage();
$clean = $sp->sanitize(['gtin_meta_keys' => ' _ERP_Barcode, EAN_Code , _global_unique_id;drop ']);
$assertEq($clean['gtin_meta_keys'], '_ERP_Barcode,EAN_Code,_global_unique_iddrop', 'preserves uppercase meta keys and strips unsafe chars');

// 3. Updater: bypasses cached manifest on force-check=1
echo "\n=== Updater ===\n";
$GLOBALS['__es_options'][\EurekaSearch\Config::OPTION] = ['gateway_url' => 'https://app.eureka-search.top'];
$GLOBALS['__es_transients']['eureka_search_update_manifest'] = [
    'version' => '0.2.6',
    'package' => 'https://app.eureka-search.top/plugin/eureka-search-wp.zip',
];
$GLOBALS['__es_remote_calls'] = 0;
$GLOBALS['__es_remote_body'] = json_encode([
    'version' => '0.2.7',
    'package' => 'https://app.eureka-search.top/plugin/eureka-search-wp.zip',
]);
$updater = new \EurekaSearch\Updater();
$tr1 = (object) ['checked' => ['eureka-search-wp/eureka-search.php' => '0.2.6'], 'response' => [], 'no_update' => []];
unset($_GET['force-check']);
$res1 = $updater->checkUpdate($tr1);
$assertEq($GLOBALS['__es_remote_calls'], 0, 'uses cached manifest without force-check');
$assertEq(isset($res1->response['eureka-search-wp/eureka-search.php']), false, 'no update shown from stale cached 0.2.6');

$_GET['force-check'] = '1';
$updater2 = new \EurekaSearch\Updater();
$tr2 = (object) ['checked' => ['eureka-search-wp/eureka-search.php' => '0.2.6'], 'response' => [], 'no_update' => []];
$res2 = $updater2->checkUpdate($tr2);
$assertEq($GLOBALS['__es_remote_calls'], 1, 'fetches fresh manifest on force-check=1');
$assertEq($res2->response['eureka-search-wp/eureka-search.php']->new_version ?? null, '0.2.7', 'detects 0.2.7 on force-check=1');
// Second call in same request reuses in-request memo
$updater2->checkUpdate($tr2);
$assertEq($GLOBALS['__es_remote_calls'], 1, 'memoizes manifest within single request');
unset($_GET['force-check']);

// 4. Hooks: publish transition queues product itself + product_visibility triggers dirty
echo "\n=== Hooks ===\n";
$wpdb = new FakeWpdb();
$GLOBALS['__es_options'][\EurekaSearch\Config::OPTION] = ['sync_enabled' => 1];
$GLOBALS['__es_transients']['eureka_search_has_grouped'] = 'no';
$store = new \EurekaSearch\Sync\QueueStore();
$hooks = new \EurekaSearch\Sync\Hooks($store, new \EurekaSearch\Sync\ProductExtractor(null, []), static fn () => new \EurekaSearch\Sync\GatewayClient('', ''));
$hooks->onTransition('publish', 'future', new WP_Post(77, 'product'));
$pushed77 = array_filter($wpdb->queries, static fn (string $q) => str_contains($q, 'INSERT INTO wp_eureka_search_queue') && str_contains($q, '(77,'));
$assertEq(count($pushed77) > 0, true, 'scheduled->publish transition queues product #77');

$wpdb->queries = [];
$hooks->onSetObjectTerms(88, ['exclude-from-search'], [], 'product_visibility');
$pushed88 = array_filter($wpdb->queries, static fn (string $q) => str_contains($q, 'INSERT INTO wp_eureka_search_queue') && str_contains($q, '(88,'));
$assertEq(count($pushed88) > 0, true, 'product_visibility taxonomy edit queues product #88');

// 5. DriftDetector: detects variation changes and does not overwrite fingerprints before sync
echo "\n=== DriftDetector ===\n";
$wpdb = new FakeWpdb();
$wpdb->currentRows = [[
    'ID' => '10', 'post_title' => 'Drill', 'post_modified_gmt' => '2026-01-01 00:00:00',
    'price' => '50', 'reg_price' => '50', 'sale_price' => '', 'stock_status' => 'instock',
    'sku' => 'D1', 'total_sales' => '0', 'avg_rating' => '0',
]];
$wpdb->varRows = [['parent_id' => '10', 'var_sig' => '11:2026-01-01:_stock_status=instock']];
$dd = new \EurekaSearch\Sync\DriftDetector(new \EurekaSearch\Sync\QueueStore());
$seedRes = $dd->scan(true);
$assertEq($seedRes['seeded'], true, 'first scan seeds baseline');
$assertEq($seedRes['drifted'], 0, 'first scan queues 0 drifted');
$assertEq(count($wpdb->savedFingerprints), 1, 'first scan writes baseline fingerprint');

// Simulate stored baseline then a direct-SQL variation stock change
preg_match("/\(10,'([a-f0-9]{32})'\)/", $wpdb->savedFingerprints[0], $m);
$wpdb->fingerprints = [['product_id' => '10', 'fingerprint' => $m[1]]];
$wpdb->savedFingerprints = [];
$wpdb->varRows = [['parent_id' => '10', 'var_sig' => '11:2026-01-01:_stock_status=outofstock']];
$deltaRes = $dd->scan(true);
$assertEq($deltaRes['drifted'], 1, 'detects direct-SQL variation stock drift');
$assertEq(count($wpdb->savedFingerprints), 0, 'does not overwrite fingerprint before sync touch()');

// 6. Indexer::reindexStep: returns busy when MySQL advisory lock is already held
echo "\n=== Indexer::reindexStep ===\n";
$wpdb = new FakeWpdb();
$wpdb->lockResult = [0]; // GET_LOCK returns 0 => locked by another worker
$indexer = new \EurekaSearch\Sync\Indexer(
    new \EurekaSearch\Sync\QueueStore(),
    new \EurekaSearch\Sync\ProductExtractor(null, []),
    new \EurekaSearch\Sync\GatewayClient('https://app.eureka-search.top', 'ing_test')
);
$busyRes = $indexer->reindexStep();
$assertEq($busyRes['status'], 'busy', 'reindexStep returns busy when advisory lock is held');

// 7. TaxonomySync: counts active (indexable) products only, rolls up hierarchy without double-counting, drops empty categories
echo "\n=== TaxonomySync ===\n";
TRP_Translate_Press::$instance->settings = ['default-language' => 'el', 'publish-languages' => ['el']];
$wpdb = new FakeWpdb();
$GLOBALS['__es_options']['woocommerce_hide_out_of_stock_items'] = 'yes';
$GLOBALS['__es_options']['default_product_cat'] = 1;
$GLOBALS['__es_terms'] = [
    'product_cat' => [
        new WP_Term(1, 'Uncategorized', 'uncategorized', 99, 0),
        new WP_Term(10, 'Περιποίηση', 'peripoihsh', 50, 0),
        new WP_Term(11, 'Αντηλιακά', 'antiliaka', 30, 10),
        new WP_Term(12, 'Κρέμες', 'kremes', 15, 10),
        new WP_Term(13, 'Ανενεργή Κατηγορία', 'inactive-cat', 12, 0), // raw count 12, 0 active
    ],
    'product_brand' => [
        new WP_Term(20, 'Frezyderm', 'frezyderm', 40, 0),
        new WP_Term(21, 'GhostBrand', 'ghostbrand', 5, 0), // raw count 5, 0 active
    ],
];
$wpdb->colResults = ['101', '102']; // exclude-from-search, outofstock tt_ids
// Active product-term pairs for hierarchical product_cat:
// Product 500 is in BOTH parent(10) and child(11) -> parent must count 500 only once
// Product 501 is in BOTH child(11) and child(12) -> parent must count 501 only once
// Product 502 is in child(12) only -> rolls up to parent(10)
$wpdb->taxPairRows = [
    ['term_id' => '10', 'post_id' => '500'],
    ['term_id' => '11', 'post_id' => '500'],
    ['term_id' => '11', 'post_id' => '501'],
    ['term_id' => '12', 'post_id' => '501'],
    ['term_id' => '12', 'post_id' => '502'],
];
$wpdb->taxCountRows = [
    ['term_id' => '20', 'cnt' => '3'],
];
$taxSync = new \EurekaSearch\Sync\TaxonomySync(new \EurekaSearch\Sync\GatewayClient('https://app.eureka-search.top', 'ing_test'));
$taxItems = $taxSync->items();
$byId = [];
foreach ($taxItems as $it) {
    $byId[$it['type'] . ':' . $it['id']] = $it['product_count'];
}
$assertEq($byId, [
    'category:10' => 3, // 500, 501, 502 (deduped across parent + children)
    'category:11' => 2, // 500, 501
    'category:12' => 2, // 501, 502
    'brand:20' => 3,    // active count 3, not raw 40
], 'uses active counts, rolls up hierarchy without double-counting, drops 0-active terms');
$visQuery = $wpdb->queries[0] ?? '';
$assertEq(str_contains($visQuery, "'exclude-from-search'") && str_contains($visQuery, "'outofstock'"), true, 'excludes exclude-from-search and outofstock when hide_out_of_stock_items=yes');
$catQuery = $wpdb->queries[1] ?? '';
$assertEq(str_contains($catQuery, "p.post_status = 'publish'") && str_contains($catQuery, "p.post_password = ''") && str_contains($catQuery, 'tr_ex.term_taxonomy_id IN (101,102)'), true, 'SQL filters publish, passwordless, and visibility NOT EXISTS');

// Hooks marks TAX_DIRTY on status transition and visibility/category changes
delete_option(\EurekaSearch\State::TAX_DIRTY);
$hooks->onTransition('draft', 'publish', new WP_Post(77, 'product'));
$assertEq((bool) get_option(\EurekaSearch\State::TAX_DIRTY), true, 'publish->draft transition marks TAX_DIRTY');
delete_option(\EurekaSearch\State::TAX_DIRTY);
$hooks->onSetObjectTerms(88, ['exclude-from-search'], [], 'product_visibility');
$assertEq((bool) get_option(\EurekaSearch\State::TAX_DIRTY), true, 'product_visibility edit marks TAX_DIRTY');

echo "\nSummary: {$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
