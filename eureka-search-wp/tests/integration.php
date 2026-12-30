<?php
/**
 * Integration tests inside a real WordPress + WooCommerce (dev-env.sh).
 *   eureka-search-wp/bin/dev-env.sh wp eval-file eureka-search-wp/tests/integration.php [live]
 * Without `live`: gateway HTTP is mocked via `pre_http_request`. With `live`: also runs against the running gateway.
 */

use EurekaSearch\Plugin;
use EurekaSearch\State;
use EurekaSearch\Sync\DirtyQueue;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Hooks;
use EurekaSearch\Sync\Indexer;
use EurekaSearch\Sync\ProductExtractor;
use EurekaSearch\Sync\QueueStore;
use EurekaSearch\Sync\TaxonomySync;

require __DIR__ . '/helpers.php';

$live = in_array('live', $args ?? [], true);
$store = new QueueStore();
$ex = ProductExtractor::fromConfig();

T::section('fixtures');
T::cleanup();
$f = T::fixtures();
T::ok($f['simple'] > 0 && $f['variable'] > 0, 'fixtures created');

// ------------------------------------------------------------------
T::section('ProductExtractor');
$doc = $ex->extract(wc_get_product($f['simple']));
T::eq($doc['title'], 'Frezyderm Αντηλιακή Κρέμα Προσώπου SPF50+ Χωρίς Χρώμα 50ml', 'title decoded');
T::eq($doc['sku'], 'ES-FRZ-50', 'sku');
T::eq($doc['gtin'], ['5202888200106'], 'gtin from _ean meta');
T::eq($doc['categories'], ['Περιποίηση', 'Αντηλιακά'], 'category + ancestor');
T::eq($doc['brand'] ?? null, 'Frezyderm', 'brand from ' . \EurekaSearch\Config::brandTaxonomy());
T::eq($doc['price'], 17.5, 'sale price');
T::eq($doc['regular_price'], 23.0, 'regular price');
T::eq($doc['on_sale'], true, 'on_sale');
T::eq($doc['in_stock'], true, 'in_stock');
T::eq($doc['attributes'], ['spf' => ['50+']], 'custom attribute');
T::ok(str_contains($doc['url'], (string) $f['simple']) || str_contains($doc['url'], 'frezyderm'), 'url');

$vdoc = $ex->extract(wc_get_product($f['variable']));
T::eq(count($vdoc['variations']), 3, '3 variations');
$v0 = $vdoc['variations'][0];
T::eq([$v0['sku'], $v0['in_stock'], $v0['color'] ?? null, $v0['size'] ?? null], ['ES-KOL-BLK-M', true, 'Μαύρο', 'M'], 'variation attrs (term name, custom)');
T::eq($vdoc['variations'][2]['in_stock'], false, 'out-of-stock variation');
T::eq($vdoc['attributes']['color'], ['Λευκό', 'Μαύρο'], 'taxonomy attribute names');
T::eq($vdoc['price'], 25.0, 'variable: cheapest in-stock variation');
T::ok(in_array('5200000000017', $vdoc['gtin'], true), 'variation gtin lifted to parent');
T::eq(ProductExtractor::attrKey('pa_%cf%87%cf%81%cf%8e%ce%bc%ce%b1'), 'χρώμα', 'url-encoded greek attribute slug');
T::eq(ProductExtractor::attrKey('Pack Size'), 'pack_size', 'custom attribute key');

T::eq($ex->isIndexable(wc_get_product($f['hidden'])), false, 'hidden not indexable');
T::eq($ex->isIndexable(wc_get_product($f['catalog_only'])), false, 'exclude-from-search not indexable');
T::eq($ex->isIndexable(wc_get_product($f['draft'])), false, 'draft not indexable');
T::eq($ex->isIndexable(wc_get_product($f['search_only'])), true, 'search-only visibility indexable');
$ids = Indexer::make()->indexableIds();
T::ok(in_array($f['simple'], $ids, true) && in_array($f['search_only'], $ids, true), 'indexableIds includes visible');
T::ok(!array_intersect([$f['hidden'], $f['catalog_only'], $f['draft']], $ids), 'indexableIds excludes hidden/catalog/draft');

// ------------------------------------------------------------------
T::section('TaxonomySync (active counts)');
wp_set_object_terms($f['hidden'], [$f['cat_child']], 'product_cat');
wp_set_object_terms($f['catalog_only'], [$f['cat_child']], 'product_cat');
wp_set_object_terms($f['draft'], [$f['cat_child']], 'product_cat');
$taxSync = new TaxonomySync(GatewayClient::fromConfig());
$taxById = [];
foreach ($taxSync->items() as $ti) {
    $taxById[$ti['type'] . ':' . $ti['id']] = $ti['product_count'];
}
T::eq($taxById['category:' . $f['cat_child']] ?? null, 1, 'child category counts only active product (ignores hidden/catalog/draft)');
T::eq($taxById['category:' . $f['cat_parent']] ?? null, 1, 'parent category rolls up active child count');
$prevHideOos = get_option('woocommerce_hide_out_of_stock_items', 'no');
update_option('woocommerce_hide_out_of_stock_items', 'yes');
$pOos = wc_get_product($f['simple']);
$pOos->set_stock_quantity(0);
$pOos->save();
$taxOos = [];
foreach ($taxSync->items() as $ti) {
    $taxOos[$ti['type'] . ':' . $ti['id']] = $ti['product_count'];
}
T::eq(isset($taxOos['category:' . $f['cat_child']]), false, 'category dropped when only product is out-of-stock and hide_out_of_stock_items=yes');
$pOos->set_stock_quantity(41);
$pOos->save();
update_option('woocommerce_hide_out_of_stock_items', $prevHideOos);
wp_set_object_terms($f['hidden'], [], 'product_cat');
wp_set_object_terms($f['catalog_only'], [], 'product_cat');
wp_set_object_terms($f['draft'], [], 'product_cat');
$tmpMock = new HttpMock();
Plugin::hooks()?->flush();
$tmpMock->stop();
delete_option(State::TAX_DIRTY);
$store->clear();

// ------------------------------------------------------------------
T::section('QueueStore');
$store->clear();
$store->push([1, 2, 3]);
$store->push([2], QueueStore::PRIORITY_HIGH);
$store->push([3, 3]);
T::eq($store->count(), 3, 'dedup');
T::eq(array_column($store->take(10), 'id')[0], 2, 'high priority first');
$since = QueueStore::now();
usleep(2000);
$store->push([1]); // re-dirtied while "in flight"
$store->ack([1, 2, 3], $since);
T::eq(array_column($store->take(10), 'id'), [1], 'ack keeps rows re-dirtied after take');
$store->push([1], QueueStore::PRIORITY_HIGH);
$store->push([1], QueueStore::PRIORITY_NORMAL);
T::eq($store->take(1)[0]['priority'], 1, 'priority never downgraded');
$store->fail([1]);
T::eq($store->take(1)[0]['attempts'], 1, 'attempts counted');
$store->clear();

// ------------------------------------------------------------------
T::section('Hooks routing (mocked gateway)');
$hooks = Plugin::hooks();
T::ok($hooks instanceof Hooks, 'hooks registered');
$mock = new HttpMock();

$p = wc_get_product($f['simple']);
$p->set_stock_quantity(40);
$p->save();
T::eq([$hooks->pending(), $store->count()], [[], 0], 'stock quantity only: no work');

$p = wc_get_product($f['simple']);
$p->set_sale_price('16.90');
$p->save();
T::eq($hooks->pending(), [$f['simple'] => 'patch'], 'price change -> fast patch');
T::eq($store->count(), 0, 'price change -> no queue row');
$hooks->flush();
$req = $mock->last();
T::eq([$req['method'], parse_url($req['url'], PHP_URL_PATH)], ['PATCH', '/v1/products/' . $f['simple']], 'PATCH sent at shutdown');
T::eq($req['body']['price'], 16.9, 'PATCH carries new price');
T::ok(str_starts_with($req['headers']['Authorization'] ?? '', 'Bearer '), 'Bearer ingest key');

$mock->reset();
$p = wc_get_product($f['simple']);
$p->set_name($p->get_name() . ' ');
$p->save();
T::eq($store->count(), 1, 'title change -> queue row');
T::eq($hooks->pending(), [], 'title change -> no fast op');
$store->clear();

$v = wc_get_product($f['variations'][1]);
$v->set_stock_status('outofstock');
$v->save();
T::eq($hooks->pending(), [$f['variable'] => 'patch'], 'variation stock status -> patch parent');
$hooks->flush();
T::eq(array_column($mock->last()['body']['variations'], 'in_stock'), [true, false, false], 'PATCH variants array updated');
$v->set_stock_status('instock');
$v->save();
$hooks->flush();

$p = wc_get_product($f['search_only']);
$p->set_catalog_visibility('hidden');
$p->save();
T::eq($hooks->pending(), [$f['search_only'] => 'delete'], 'set hidden -> fast delete');
$hooks->flush();
T::eq($mock->last()['method'], 'DELETE', 'DELETE sent');
$p->set_catalog_visibility('search');
$p->save();
$hooks->flush();
$store->clear();

wp_trash_post($f['search_only']);
T::eq($hooks->pending()[$f['search_only']] ?? null, 'delete', 'trash -> fast delete');
$hooks->flush();
wp_untrash_post($f['search_only']);
wp_publish_post($f['search_only']);
$hooks->flush();
$store->clear();

$mock->reset();
$mock->respond = fn ($m, $u) => $m === 'PATCH' ? [404, ['error' => 'not found']] : null;
$p = wc_get_product($f['simple']);
$p->set_regular_price('24');
$p->save();
$hooks->flush();
T::eq(array_column($store->take(5), 'id'), [$f['simple']], 'PATCH 404 -> queued for full upsert');
$store->clear();

$mock->reset();
$mock->respond = fn () => new WP_Error('http_request_failed', 'cURL error 7: Connection refused');
$p = wc_get_product($f['simple']);
$p->set_regular_price('23');
$p->save();
$hooks->flush();
T::eq([(bool) get_transient(State::FAST_DOWN), $store->take(1)[0]['priority'] ?? null], [true, 1], 'outage -> breaker on + high-priority queue');
$mock->reset();
$p = wc_get_product($f['simple']);
$p->set_sale_price('17.5');
$p->save();
$hooks->flush();
T::eq($mock->count(), 0, 'breaker open: no direct HTTP');
delete_transient(State::FAST_DOWN);
$store->clear();

$mock->reset();
foreach (array_slice($f['bulk'], 0, Hooks::FAST_LIMIT + 1) as $id) {
    $p = wc_get_product($id);
    $p->set_stock_status('outofstock');
    $p->save();
}
$hooks->flush();
T::eq([$mock->count(), $store->count()], [0, Hooks::FAST_LIMIT + 1], '> FAST_LIMIT ops -> queue, zero HTTP');
$store->clear();
foreach (array_slice($f['bulk'], 0, Hooks::FAST_LIMIT + 1) as $id) {
    $p = wc_get_product($id);
    $p->set_stock_status('instock');
    $p->save();
}
$hooks->flush();
$store->clear();

// ------------------------------------------------------------------
T::section('DirtyQueue (mocked gateway)');
$q = DirtyQueue::make();
$mock->reset();
$store->push([$f['simple'], $f['variable'], $f['hidden'], 999999]);
$r = $q->drain(5.0);
$ing = $mock->find('POST', '/v1/ingest');
$del = $mock->find('POST', '/v1/products/delete');
T::eq(array_column($ing[0]['body']['products'], 'id'), [(string) $f['simple'], (string) $f['variable']], 'indexable -> one ingest');
T::eq($del[0]['body']['ids'], [(string) $f['hidden'], '999999'], 'hidden + missing -> one batch delete');
T::eq([$r['upserted'], $r['deleted'], $r['remaining']], [2, 2, 0], 'drain stats');

$mock->reset();
$mock->respond = function ($m, $u, $body) use ($f) {
    if (str_ends_with($u, '/v1/ingest') && in_array((string) $f['variable'], array_column($body['products'] ?? [], 'id'), true)) {
        return [502, ['error' => 'upstream error']];
    }
    return null;
};
$store->push([$f['simple'], $f['variable']]);
$r = $q->drain(5.0);
T::eq([$r['upserted'], $r['failed']], [1, 1], 'poison doc isolated, good doc indexed');
T::eq($store->take(1)[0]['attempts'] ?? null, 1, 'poison attempts++');
for ($i = 0; $i < DirtyQueue::MAX_ATTEMPTS; $i++) {
    $q->drain(5.0);
}
T::eq($store->count(), 0, 'poison dropped after MAX_ATTEMPTS');
T::eq(State::get()['dropped']['ids'] ?? [], [$f['variable']], 'dropped id recorded');

$mock->reset();
$mock->respond = fn () => new WP_Error('http_request_failed', 'timeout');
$store->push([$f['simple'], $f['variable']]);
$r = $q->drain(5.0);
T::ok(str_starts_with((string) $r['stopped'], 'gateway:'), 'outage stops drain');
T::eq([$store->count(), max(array_column($store->take(5), 'attempts'))], [2, 0], 'outage keeps rows, no attempts burnt');

update_option(State::REINDEXING, time());
T::eq($q->drain(1.0)['stopped'], 'paused', 'reindex lock pauses queue');
delete_option(State::REINDEXING);
$store->clear();
$mock->stop();

// ------------------------------------------------------------------
if ($live) {
    require __DIR__ . '/live.php';
}

T::done();
