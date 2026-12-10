<?php
/**
 * 5,000-product ERP bulk update stress test against live Gateway + Typesense.
 *   eureka-search-wp/bin/dev-env.sh wp eval-file eureka-search-wp/tests/stress-erp.php
 */

use EurekaSearch\Config;
use EurekaSearch\Plugin;
use EurekaSearch\State;
use EurekaSearch\Sync\DirtyQueue;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Hooks;
use EurekaSearch\Sync\Indexer;
use EurekaSearch\Sync\QueueStore;

require __DIR__ . '/helpers.php';

global $wpdb;
const STRESS_COUNT = 5000;

$cleanupStress = static function () use ($wpdb): void {
    $ids = $wpdb->get_col("SELECT DISTINCT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_eureka_stress' AND meta_value = '1'");
    foreach (array_chunk(array_map('intval', $ids), 500) as $chunk) {
        $in = implode(',', $chunk);
        $wpdb->query("DELETE FROM {$wpdb->postmeta} WHERE post_id IN ($in)");
        $wpdb->query("DELETE FROM {$wpdb->posts} WHERE ID IN ($in)");
        $wpdb->query("DELETE FROM {$wpdb->prefix}wc_product_meta_lookup WHERE product_id IN ($in)");
    }
    (new QueueStore())->clear();
    if (function_exists('as_unschedule_all_actions')) {
        as_unschedule_all_actions(Plugin::DRAIN_NOW, [], Plugin::GROUP);
    }
    if (function_exists('wp_cache_flush_runtime')) {
        wp_cache_flush_runtime();
    }
};

T::section('Stress Setup: Seed ' . STRESS_COUNT . ' products');
$cleanupStress();
$prevCfg = get_option(Config::OPTION, []);
$cfgArr = is_array($prevCfg) ? $prevCfg : [];
$cfgArr['sync_enabled'] = 0;
update_option(Config::OPTION, $cfgArr, false);

$tSeed = microtime(true);
$now = gmdate('Y-m-d H:i:s');
$seededIds = [];
$brands = ['Frezyderm', 'Caudalie', 'Avene', 'La Roche-Posay', 'Apivita'];
$nouns = ['Αντηλιακή Κρέμα', 'Ενυδατικό Γαλάκτωμα', 'Ορός Προσώπου', 'Σαμπουάν Καθημερινό', 'Κολάν Αθλητικό'];

$wpdb->query('START TRANSACTION');
try {
    $nextId = ((int) $wpdb->get_var("SELECT COALESCE(MAX(ID), 0) FROM {$wpdb->posts}")) + 1;
    for ($offset = 0; $offset < STRESS_COUNT; $offset += 250) {
        $postRows = [];
        $metaRows = [];
        $lookupRows = [];
        $end = min(STRESS_COUNT, $offset + 250);
        for ($i = $offset; $i < $end; $i++) {
            $id = $nextId++;
            $seededIds[] = $id;
            $n = $i + 1;
            $sku = sprintf('ERP-%05d', $n);
            $price = round(9.9 + ($i % 50) * 0.5, 2);
            $title = $brands[$i % 5] . ' ' . $nouns[$i % 5] . " #$n 50ml";
            $slug = 'erp-product-' . $n;
            $postRows[] = $wpdb->prepare(
                "(%d,1,%s,%s,'',%s,'','publish','closed','closed','',%s,'','',%s,%s,'',0,'',0,'product','',0)",
                $id, $now, $now, $title, $slug, $now, $now
            );
            $metaRows[] = $wpdb->prepare("(%d,'_sku',%s)", $id, $sku);
            $metaRows[] = $wpdb->prepare("(%d,'_price',%s)", $id, (string) $price);
            $metaRows[] = $wpdb->prepare("(%d,'_regular_price',%s)", $id, (string) $price);
            $metaRows[] = $wpdb->prepare("(%d,'_stock_status','instock')", $id);
            $metaRows[] = $wpdb->prepare("(%d,'_stock','25')", $id);
            $metaRows[] = $wpdb->prepare("(%d,'_manage_stock','yes')", $id);
            $metaRows[] = $wpdb->prepare("(%d,'_eureka_stress','1')", $id);
            $lookupRows[] = $wpdb->prepare(
                "(%d,%s,'',0,0,%f,%f,0,25,'instock',0,0.00,0,'taxable','')",
                $id, $sku, $price, $price
            );
        }
        $wpdb->query("INSERT INTO {$wpdb->posts} (ID,post_author,post_date,post_date_gmt,post_content,post_title,post_excerpt,post_status,comment_status,ping_status,post_password,post_name,to_ping,pinged,post_modified,post_modified_gmt,post_content_filtered,post_parent,guid,menu_order,post_type,post_mime_type,comment_count) VALUES " . implode(',', $postRows));
        $wpdb->query("INSERT INTO {$wpdb->postmeta} (post_id,meta_key,meta_value) VALUES " . implode(',', $metaRows));
        $wpdb->query("INSERT INTO {$wpdb->prefix}wc_product_meta_lookup (product_id,sku,global_unique_id,`virtual`,downloadable,min_price,max_price,onsale,stock_quantity,stock_status,rating_count,average_rating,total_sales,tax_status,tax_class) VALUES " . implode(',', $lookupRows));
    }
    $wpdb->query('COMMIT');
} catch (\Throwable $e) {
    $wpdb->query('ROLLBACK');
    throw $e;
}

update_option(Config::OPTION, $prevCfg, false);
$store = new QueueStore();
$store->clear();
if (function_exists('as_unschedule_all_actions')) {
    as_unschedule_all_actions(Plugin::DRAIN_NOW, [], Plugin::GROUP);
}

$sample = wc_get_product($seededIds[0]);
T::ok($sample instanceof \WC_Product && $sample->get_sku() === 'ERP-00001', 'wc_get_product reads seeded product');
$allLocal = Indexer::make()->indexableIds();
T::ok(count($allLocal) >= STRESS_COUNT, sprintf('indexableIds >= %d (got %d, seeded in %.2fs)', STRESS_COUNT, count($allLocal), microtime(true) - $tSeed));

try {
    // ------------------------------------------------------------------
    T::section('Benchmark A: Full Reindex (' . count($allLocal) . ' products)');
    $re = Indexer::make()->reindex(250);
    $rate = $re['seconds'] > 0 ? round($re['indexed'] / $re['seconds']) : 0;
    $peakMb = round(memory_get_peak_usage(true) / 1048576, 1);
    echo sprintf("  reindex: %d docs in %.2fs (%d docs/s, peak %s MB)\n", $re['indexed'], $re['seconds'], $rate, $peakMb);
    T::ok($re['indexed'] >= STRESS_COUNT, 'reindex indexed >= ' . STRESS_COUNT);
    T::ok($re['seconds'] <= 30.0, 'reindex <= 30s target (' . $re['seconds'] . 's)');

    // ------------------------------------------------------------------
    T::section('Benchmark B: 5,000-product ERP bulk stock burst (+500 duplicates)');
    $httpCalls = 0;
    $counter = static function ($pre, $args, $url) use (&$httpCalls) {
        $httpCalls++;
        return ['headers' => [], 'body' => '{}', 'response' => ['code' => 200, 'message' => 'OK'], 'cookies' => []];
    };
    add_filter('pre_http_request', $counter, 10, 3);

    if (function_exists('_prime_post_caches')) {
        foreach (array_chunk($seededIds, 500) as $chunk) {
            _prime_post_caches($chunk, false, false);
        }
    }
    $hooks = Plugin::hooks();
    $burstIds = array_merge($seededIds, array_slice($seededIds, 0, 500));
    $tBurst = microtime(true);
    foreach ($burstIds as $id) {
        do_action('woocommerce_product_set_stock_status', $id, 'outofstock', null);
    }
    $hooks->flush();
    $burstMs = round((microtime(true) - $tBurst) * 1000, 1);
    remove_filter('pre_http_request', $counter, 10);

    $pendingAs = function_exists('as_get_scheduled_actions')
        ? count(as_get_scheduled_actions(['hook' => Plugin::DRAIN_NOW, 'group' => Plugin::GROUP, 'status' => \ActionScheduler_Store::STATUS_PENDING, 'per_page' => 100]))
        : -1;
    echo sprintf("  ERP burst: 5,500 hooks + flush in %.1f ms, HTTP calls=%d, queue=%d, AS pending=%d\n", $burstMs, $httpCalls, $store->count(), $pendingAs);
    T::eq($httpCalls, 0, 'zero synchronous HTTP calls during 5,500-hook ERP burst');
    T::ok($burstMs < 2000.0, 'burst + flush < 2000 ms (' . $burstMs . ' ms)');
    T::eq($store->count(), STRESS_COUNT, 'queue deduplicated 5,500 events to 5,000 rows');
    T::eq($pendingAs, 1, 'Action Scheduler deduplicated to 1 pending drain action');

    // ------------------------------------------------------------------
    T::section('Benchmark C: Drain 5,000 dirty products -> live Gateway + Typesense');
    $q = DirtyQueue::make();
    $tDrain = microtime(true);
    $totalBatches = 0;
    $totalUpserted = 0;
    do {
        $r = $q->drain(60.0, 250);
        $totalBatches += $r['batches'];
        $totalUpserted += $r['upserted'];
    } while (!$r['stopped'] && $r['remaining'] > 0 && $r['batches'] > 0);
    $drainSec = round(microtime(true) - $tDrain, 2);
    $peakDrainMb = round(memory_get_peak_usage(true) / 1048576, 1);
    echo sprintf("  drain: %d upserted in %d batches, %.2fs, remaining=%d, peak %s MB\n", $totalUpserted, $totalBatches, $drainSec, $r['remaining'], $peakDrainMb);
    T::eq($totalUpserted, STRESS_COUNT, 'all 5,000 dirty products drained');
    T::eq($r['remaining'], 0, 'queue empty after drain');

    $gw = GatewayClient::fromConfig();
    T::eq(count($gw->ids()), count($allLocal), 'live gateway doc count matches local indexableIds');

    // ------------------------------------------------------------------
    T::section('Benchmark D: Fast-lane single PATCH propagation on 5,000+ doc index');
    $targetId = $seededIds[1234];
    $targetSku = sprintf('ERP-%05d', 1235);
    $tPatch = microtime(true);
    $p = wc_get_product($targetId);
    $p->set_regular_price('77.77');
    $p->set_price('77.77');
    $p->save();
    $hooks->flush();
    $res = $gw->explain($targetSku)['response'];
    $patchMs = round((microtime(true) - $tPatch) * 1000, 1);
    echo sprintf("  fast-lane PATCH + query: %.1f ms (target <= 5000 ms)\n", $patchMs);
    T::eq($res['hits'][0]['id'] ?? null, (string) $targetId, 'target product found by SKU');
    T::eq((float) ($res['hits'][0]['price'] ?? 0), 77.77, 'updated price visible immediately');
    T::ok($patchMs <= 5000.0, 'PATCH propagation <= 5s');
} finally {
    T::section('Stress Cleanup');
    $cleanupStress();
    if (Indexer::make()->indexableIds()) {
        Indexer::make()->reindex(250);
    }
    echo "  cleaned up 5,000 stress products and restored dev collection\n";
}

T::done();
