<?php

namespace EurekaSearch\CLI;

use EurekaSearch\Config;
use EurekaSearch\State;
use EurekaSearch\Sync\DirtyQueue;
use EurekaSearch\Sync\DriftDetector;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Indexer;
use EurekaSearch\Sync\ProductExtractor;
use EurekaSearch\Sync\QueueStore;
use EurekaSearch\Sync\TaxonomySync;
use EurekaSearch\Sync\TranslatePress;
use WP_CLI;

/**
 * Eureka Search sync tools.
 */
final class Commands
{
    /**
     * Full rebuild into a new collection, verified count, atomic alias swap.
     *
     * ## OPTIONS
     *
     * [--batch=<n>]
     * : Products per ingest request.
     * ---
     * default: 250
     * ---
     *
     * [--dry-run]
     * : Extract only, send nothing.
     *
     * ## EXAMPLES
     *     wp eureka-search reindex
     */
    public function reindex(array $args, array $assoc): void
    {
        $this->requireConfig();
        $dry = (bool) WP_CLI\Utils\get_flag_value($assoc, 'dry-run', false);
        $bar = null;
        $last = 0;
        $result = Indexer::make()->reindex((int) ($assoc['batch'] ?? 250), static function (int $done, int $total) use (&$bar, &$last): void {
            $bar ??= WP_CLI\Utils\make_progress_bar('Indexing', $total);
            $bar->tick($done - $last);
            $last = $done;
        }, $dry);
        $bar?->finish();
        WP_CLI::success(sprintf(
            '%s %d products (%d skipped) in %.2fs%s',
            $dry ? 'Extracted' : 'Indexed',
            $result['indexed'],
            $result['skipped'],
            $result['seconds'],
            $dry ? '' : ' -> ' . ($result['collection'] ?? '?')
        ));
    }

    /**
     * Sync products now (bypasses the queue), or drain the queue.
     *
     * ## OPTIONS
     *
     * [<id>...]
     * : Product ids.
     *
     * [--drain]
     * : Drain the dirty queue now.
     *
     * [--show]
     * : Print the extracted document instead of sending it.
     *
     * ## EXAMPLES
     *     wp eureka-search sync 123 456
     *     wp eureka-search sync 123 --show
     *     wp eureka-search sync --drain
     */
    public function sync(array $args, array $assoc): void
    {
        if (WP_CLI\Utils\get_flag_value($assoc, 'show', false)) {
            $ex = ProductExtractor::fromConfig();
            foreach ($args as $id) {
                $p = wc_get_product((int) $id) ?: null;
                WP_CLI::line(wp_json_encode(['indexable' => $ex->isIndexable($p), 'document' => $p ? $ex->extract($p) : null], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            }
            return;
        }
        $this->requireConfig();
        $queue = DirtyQueue::make();
        if (WP_CLI\Utils\get_flag_value($assoc, 'drain', false)) {
            $total = ['batches' => 0, 'upserted' => 0, 'deleted' => 0, 'failed' => 0, 'dropped' => 0];
            do {
                $r = $queue->drain(300.0);
                foreach ($total as $k => $_) {
                    $total[$k] += $r[$k] ?? 0;
                }
            } while (!$r['stopped'] && $r['remaining'] > 0 && $r['batches'] > 0);
            if ($r['stopped']) {
                WP_CLI::warning('Stopped: ' . $r['stopped']);
            }
            WP_CLI::success(sprintf('%d batches: %d upserted, %d deleted, %d failed, %d dropped, %d remaining', $total['batches'], $total['upserted'], $total['deleted'], $total['failed'], $total['dropped'], $r['remaining']));
            return;
        }
        if (!$args) {
            WP_CLI::error('Give product ids or --drain.');
        }
        if (State::reindexing()) {
            WP_CLI::error('Reindex running; try again after it finishes.');
        }
        $rows = array_map(static fn ($id) => ['id' => (int) $id, 'priority' => 1, 'attempts' => 0], $args);
        $r = $queue->process($rows, QueueStore::now());
        if ($r['outage']) {
            WP_CLI::error($r['outage']);
        }
        WP_CLI::success(sprintf('%d upserted, %d deleted, %d failed', $r['upserted'], $r['deleted'], $r['failed'] + $r['dropped']));
    }

    /**
     * Compare indexed ids with WooCommerce: queue missing, delete orphans, scan ERP drift, refresh taxonomies.
     */
    public function reconcile(): void
    {
        $this->requireConfig();
        $r = Indexer::make()->reconcile();
        WP_CLI::success(sprintf('local %d, indexed %d: %d missing queued, %d orphans deleted, %d ERP drifted', $r['local'], $r['remote'], $r['missing'], $r['orphans'], $r['drifted'] ?? 0));
    }

    /**
     * Scan published products for direct-SQL ERP price/stock/title drift and queue changed IDs.
     */
    public function delta(): void
    {
        $r = DriftDetector::make()->scan(true);
        WP_CLI::success(sprintf('scanned %d products: %d drifted (%s)', $r['scanned'], $r['drifted'], $r['seeded'] ? 'baseline seeded' : 'delta scan'));
    }

    /**
     * Push categories + brands (full replace).
     */
    public function taxonomies(): void
    {
        $this->requireConfig();
        WP_CLI::success(sprintf('%d taxonomy items pushed', (new TaxonomySync(GatewayClient::fromConfig()))->push()));
    }

    /**
     * Configuration, gateway health, queue depth and last runs.
     *
     * [--format=<format>]
     * : table or json.
     * ---
     * default: table
     * ---
     */
    public function status(array $args, array $assoc): void
    {
        $gw = GatewayClient::fromConfig();
        $s = State::get();
        $data = [
            'gateway_url' => Config::gatewayUrl() ?: '(not set)',
            'configured' => Config::isConfigured() ? 'yes' : 'no',
            'gateway_healthy' => Config::gatewayUrl() ? ($gw->health() ? 'yes' : 'NO') : '-',
            'sync_enabled' => Config::syncEnabled() ? 'yes' : 'NO (kill switch)',
            'reindexing' => State::reindexing() ? 'yes since ' . gmdate('c', (int) get_option(State::REINDEXING)) : 'no',
            'brand_taxonomy' => Config::brandTaxonomy() ?? '(none)',
            'translatepress' => TranslatePress::isActive() ? implode(', ', TranslatePress::languages()) : 'off',
            'queue_depth' => (new QueueStore())->count(),
            'indexable_products' => count(Indexer::make()->indexableIds()),
        ];
        foreach (['last_drain', 'last_delta', 'last_reindex', 'last_reconcile', 'last_taxonomies', 'last_error', 'dropped'] as $k) {
            if (isset($s[$k])) {
                $at = $s[$k]['at'] ?? null;
                unset($s[$k]['at']);
                $data[$k] = ($at ? gmdate('Y-m-d H:i:s', $at) . 'Z ' : '') . wp_json_encode($s[$k], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            }
        }
        if (($assoc['format'] ?? 'table') === 'json') {
            WP_CLI::line(wp_json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            return;
        }
        WP_CLI\Utils\format_items('table', array_map(static fn ($k, $v) => ['key' => $k, 'value' => $v], array_keys($data), $data), ['key', 'value']);
    }

    /**
     * Gateway explain: analysis, channels, timings and top hits for a query.
     *
     * ## OPTIONS
     *
     * <query>
     * : Search text.
     *
     * [--filter_by=<filter>]
     * : Typesense filter, e.g. "in_stock:=true".
     *
     * [--json]
     * : Raw explain response.
     */
    public function explain(array $args, array $assoc): void
    {
        $this->requireConfig();
        $params = isset($assoc['filter_by']) ? ['filter_by' => $assoc['filter_by']] : [];
        $r = GatewayClient::fromConfig()->explain(implode(' ', $args), $params);
        if (WP_CLI\Utils\get_flag_value($assoc, 'json', false)) {
            WP_CLI::line(wp_json_encode($r, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            return;
        }
        $res = $r['response'] ?? $r;
        $ex = $r['explain'] ?? [];
        $a = $ex['analysis'] ?? [];
        foreach (['folded', 'stemmed', 'greeklish', 'compounds', 'negation'] as $k) {
            if (!empty($a[$k])) {
                WP_CLI::line(sprintf('%-10s %s', $k, is_array($a[$k]) ? implode(' ', $a[$k]) : $a[$k]));
            }
        }
        foreach (['corrected_from', 'relaxed', 'redirect'] as $k) {
            if (!empty($res[$k])) {
                WP_CLI::line(sprintf('%-10s %s', $k, is_scalar($res[$k]) ? (string) $res[$k] : wp_json_encode($res[$k], JSON_UNESCAPED_UNICODE)));
            }
        }
        WP_CLI::line(sprintf('found %s, took %s ms', $res['found'] ?? '?', $res['took_ms'] ?? '?'));
        $rows = [];
        foreach (array_slice($res['hits'] ?? [], 0, 10) as $i => $h) {
            $d = $h['document'] ?? $h;
            $rows[] = ['#' => $i + 1, 'id' => $d['id'] ?? '', 'title' => $d['display_title'] ?? '', 'price' => $d['price'] ?? '', 'in_stock' => !empty($d['in_stock']) ? 'yes' : 'no'];
        }
        if ($rows) {
            WP_CLI\Utils\format_items('table', $rows, ['#', 'id', 'title', 'price', 'in_stock']);
        }
    }

    private function requireConfig(): void
    {
        if (!Config::isConfigured()) {
            WP_CLI::error('Set EUREKA_SEARCH_URL and EUREKA_SEARCH_INGEST_KEY in wp-config.php (or the settings page).');
        }
    }
}
