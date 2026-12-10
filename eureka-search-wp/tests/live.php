<?php
/**
 * Live E2E tests against running Typesense + Gateway (included by integration.php when `live` arg is passed).
 */

use EurekaSearch\Config;
use EurekaSearch\State;
use EurekaSearch\Sync\DirtyQueue;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Indexer;

T::section('Live Gateway + Typesense');

$gw = GatewayClient::fromConfig();
$q = DirtyQueue::make();
$store->clear();

T::ok($gw->health(), 'gateway /healthz ok');

$pubSearch = static function (string $query, array $params = []): array {
    $url = Config::gatewayUrl() . '/v1/search?' . http_build_query(['q' => $query, 'key' => Config::publicKey()] + $params);
    $res = wp_remote_get($url, ['timeout' => 5, 'headers' => ['Origin' => 'http://localhost:8888']]);
    if (is_wp_error($res)) {
        return ['error' => $res->get_error_message()];
    }
    return ['status' => (int) wp_remote_retrieve_response_code($res), 'body' => json_decode((string) wp_remote_retrieve_body($res), true)];
};

// 1. Full atomic reindex
$re = Indexer::make()->reindex();
T::eq($re['indexed'], 18, 'reindex indexed 18 visible products');
T::ok(($re['taxonomies'] ?? 0) >= 3, 'reindex pushed >= 3 taxonomies');
T::eq($store->count(), 0, 'queue clear after reindex');

// 2. Search queries: greeklish, barcode, variation GTIN, nested variation co-occurrence, negation, leakage, taxonomies
$res = $gw->explain('antiliaki')['response'];
T::eq($res['hits'][0]['id'] ?? null, (string) $f['simple'], 'greeklish antiliaki -> Top-1 simple');

$res = $gw->explain('5202888200106')['response'];
T::eq($res['hits'][0]['id'] ?? null, (string) $f['simple'], 'barcode 5202888200106 -> Top-1 simple');

$res = $gw->explain('5200000000017')['response'];
T::eq($res['hits'][0]['id'] ?? null, (string) $f['variable'], 'variation GTIN 5200000000017 -> Top-1 variable');

$res = $gw->explain('κολανα', ['filter_by' => 'variants.{color:=Μαύρο && size:=M && in_stock:=true}'])['response'];
T::eq($res['hits'][0]['id'] ?? null, (string) $f['variable'], 'nested variation co-occurrence Μαύρο+M in_stock -> variable');

$res = $gw->explain('κολανα', ['filter_by' => 'variants.{color:=Μαύρο && size:=L && in_stock:=true}'])['response'];
T::eq($res['found'], 0, 'nested variation co-occurrence Μαύρο+L (out of stock) -> 0 hits');

$res = $gw->explain('αντηλιακη χωρις χρωμα')['response'];
T::eq($res['hits'][0]['id'] ?? null, (string) $f['simple'], 'negation αντηλιακη χωρις χρωμα -> Top-1 simple');

$browse = $pubSearch('', ['per_page' => 40]);
T::eq($browse['status'], 200, 'public /v1/search browse 200');
T::eq($browse['body']['found'] ?? null, 18, 'browse returns 18 indexable docs');
$liveIds = array_column($browse['body']['hits'] ?? [], 'id');
T::ok(
    !array_intersect([(string) $f['hidden'], (string) $f['catalog_only'], (string) $f['draft']], $liveIds),
    'no hidden/catalog_only/draft leakage'
);

$taxCat = $pubSearch('αντηλιακα', ['taxonomies' => '1']);
T::ok(in_array('Αντηλιακά', array_column($taxCat['body']['categories'] ?? [], 'display_name'), true), 'public search returns Αντηλιακά category');

$taxBrand = $pubSearch('frezyderm', ['taxonomies' => '1']);
T::ok(in_array('Frezyderm', array_column($taxBrand['body']['brands'] ?? [], 'display_name'), true), 'public search returns Frezyderm brand');

// 3. Fast-lane live propagation (PATCH price + DELETE visibility)
$p = wc_get_product($f['simple']);
$p->set_sale_price('14.5');
$p->save();
$hooks->flush();
$afterPatch = $gw->explain('5202888200106')['response'];
T::eq((float) ($afterPatch['hits'][0]['price'] ?? 0), 14.5, 'fast-lane PATCH updated live price to 14.5');

$p = wc_get_product($f['simple']);
$p->set_sale_price('17.5');
$p->save();
$hooks->flush();

$s = wc_get_product($f['search_only']);
$s->set_catalog_visibility('hidden');
$s->save();
$hooks->flush();
$afterHide = $gw->explain('ES-SEARCH-1')['response'];
T::ok(!in_array((string) $f['search_only'], array_column($afterHide['hits'] ?? [], 'id'), true), 'fast-lane DELETE removed hidden product from search');
T::ok(!in_array((string) $f['search_only'], $gw->ids(), true), 'fast-lane DELETE removed hidden product from collection');

$s = wc_get_product($f['search_only']);
$s->set_catalog_visibility('search');
$s->save();
$hooks->flush();
$q->drain(5.0);
$afterRestore = $gw->explain('ES-SEARCH-1')['response'];
T::eq($afterRestore['hits'][0]['id'] ?? null, (string) $f['search_only'], 'restored search-only product back via queue');

// 4. Reconciler live test
$gw->delete($f['simple']);
$gw->ingest([[
    'id' => '888888',
    'sku' => 'ORPHAN-888888',
    'title' => 'Orphan Test Product',
    'price' => 9.9,
    'in_stock' => true,
    'url' => '/p/orphan-888888',
]]);
$rec = Indexer::make()->reconcile();
T::eq([$rec['missing'], $rec['orphans']], [1, 1], 'reconcile detected 1 missing + 1 orphan');
$q->drain(10.0);
$idsAfterRec = $gw->ids();
T::ok(in_array((string) $f['simple'], $idsAfterRec, true), 'reconcile + drain restored missing product');
T::ok(!in_array('888888', $idsAfterRec, true), 'reconcile deleted orphan 888888');

// 5. Taxonomy edit live test
wp_update_term($f['cat_child'], 'product_cat', ['name' => 'Αντηλιακά Προσώπου']);
T::eq((bool) get_option(State::TAX_DIRTY), true, 'edited_term sets TAX_DIRTY');
T::ok($store->count() >= 1, 'edited_term queues affected product(s)');
$q->drain(10.0);
$taxEdited = $pubSearch('αντηλιακα', ['taxonomies' => '1']);
T::ok(in_array('Αντηλιακά Προσώπου', array_column($taxEdited['body']['categories'] ?? [], 'display_name'), true), 'renamed taxonomy live in gateway');

wp_update_term($f['cat_child'], 'product_cat', ['name' => 'Αντηλιακά']);
$q->drain(10.0);
