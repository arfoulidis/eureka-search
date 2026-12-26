<?php

namespace EurekaSearch\Sync;

use EurekaSearch\State;

/**
 * Indexable id set + nightly reconciliation (missing -> queue, orphans -> batch delete)
 * + full rebuild into a new collection with atomic alias swap.
 */
final class Indexer
{
    public function __construct(
        private readonly QueueStore $store,
        private readonly ProductExtractor $extractor,
        private readonly GatewayClient $gateway,
    ) {
    }

    public static function make(): self
    {
        return new self(new QueueStore(), ProductExtractor::fromConfig(), GatewayClient::fromConfig());
    }

    /**
     * Published, password-less, searchable parents, straight from the DB (no full product loads).
     * Mirrors ProductExtractor::isIndexable except the `eureka_search_is_indexable` filter.
     *
     * @return int[]
     */
    public function indexableIds(): array
    {
        return $this->queryIndexableIds(0, -1);
    }

    /** @return int[] */
    public function indexableIdsAfter(int $afterId, int $limit): array
    {
        return $this->queryIndexableIds($afterId, max(1, $limit));
    }

    /** @return int[] */
    private function queryIndexableIds(int $afterId, int $limit): array
    {
        global $wpdb;
        $notIn = ['exclude-from-search'];
        if ('yes' === get_option('woocommerce_hide_out_of_stock_items')) {
            $notIn[] = 'outofstock';
        }
        $whereFilter = null;
        if ($afterId > 0 && isset($wpdb)) {
            $whereFilter = static function (string $where) use ($wpdb, $afterId): string {
                return $where . $wpdb->prepare(" AND {$wpdb->posts}.ID > %d", $afterId);
            };
            add_filter('posts_where', $whereFilter);
        }
        try {
            $q = new \WP_Query([
                'post_type' => 'product',
                'post_status' => 'publish',
                'has_password' => false,
                'fields' => 'ids',
                'posts_per_page' => $limit,
                'orderby' => 'ID',
                'order' => 'ASC',
                'no_found_rows' => true,
                'suppress_filters' => $whereFilter === null,
                'update_post_meta_cache' => false,
                'update_post_term_cache' => false,
                'tax_query' => [[
                    'taxonomy' => 'product_visibility',
                    'field' => 'name',
                    'terms' => $notIn,
                    'operator' => 'NOT IN',
                ]],
            ]);
            return array_map('intval', $q->posts);
        } finally {
            if ($whereFilter !== null) {
                remove_filter('posts_where', $whereFilter);
            }
        }
    }

    /** @return array{local:int, remote:int, missing:int, orphans:int} */
    public function reconcile(): array
    {
        if (State::reindexing()) {
            return ['local' => 0, 'remote' => 0, 'missing' => 0, 'orphans' => 0, 'skipped' => 'reindexing'];
        }
        $local = $this->indexableIds();
        $remote = array_map('intval', $this->gateway->ids());
        $missing = array_values(array_diff($local, $remote));
        $orphans = array_values(array_diff($remote, $local));
        $this->store->push($missing);
        if ($orphans) {
            $this->gateway->deleteMany($orphans);
        }
        (new TaxonomySync($this->gateway))->push();
        $r = ['local' => count($local), 'remote' => count($remote), 'missing' => count($missing), 'orphans' => count($orphans)];
        State::record('last_reconcile', $r);
        return $r;
    }

    /**
     * Full rebuild. The live alias keeps serving the old collection until the count is verified.
     * Queue + fast lane pause meanwhile; rows dirtied during the build are applied after the swap.
     *
     * @param callable(int $done, int $total):void|null $progress
     */
    public function reindex(int $batch = 250, ?callable $progress = null, bool $dryRun = false): array
    {
        if (State::reindexing()) {
            throw new \RuntimeException('A reindex is already running (option ' . State::REINDEXING . '). Delete it if that process died.');
        }
        $t0 = microtime(true);
        $startedAt = QueueStore::now();
        update_option(State::REINDEXING, time(), true);
        $collection = null;
        try {
            $ids = $this->indexableIds();
            $collection = $dryRun ? null : $this->gateway->reindexStart();
            $count = 0;
            $skipped = 0;
            $done = 0;
            foreach (array_chunk($ids, max(1, $batch)) as $chunk) {
                if (function_exists('_prime_post_caches')) {
                    _prime_post_caches($chunk, true, true);
                }
                $docs = [];
                foreach ($chunk as $id) {
                    $p = wc_get_product($id) ?: null;
                    if ($this->extractor->isIndexable($p)) {
                        $docs[] = $this->extractor->extract($p);
                    } else {
                        $skipped++;
                    }
                }
                $count += $dryRun ? count($docs) : $this->gateway->ingest($docs, $collection);
                $done += count($chunk);
                if ($progress) {
                    $progress($done, count($ids));
                }
                if (function_exists('wp_cache_flush_runtime')) {
                    wp_cache_flush_runtime(); // keep long CLI runs flat on memory
                }
            }
            $result = ['indexed' => $count, 'skipped' => $skipped, 'dry_run' => $dryRun];
            if (!$dryRun) {
                $result += $this->gateway->reindexFinish($collection, $count);
                $collection = null; // swapped, nothing to abort
                $this->store->ackBefore($startedAt); // covered by the rebuild
                $result['taxonomies'] = (new TaxonomySync($this->gateway))->push();
            }
            $result['seconds'] = round(microtime(true) - $t0, 2);
            State::record('last_reindex', $result);
            return $result;
        } catch (\Throwable $e) {
            if ($collection !== null) {
                try {
                    $this->gateway->reindexAbort($collection);
                } catch (\Throwable) {
                    // keep original error
                }
            }
            State::error('reindex: ' . $e->getMessage());
            throw $e;
        } finally {
            delete_option(State::REINDEXING);
        }
    }

    /**
     * One chunk of a background Action Scheduler reindex (avoids PHP/AS timeouts on large catalogs).
     * Self-chains via Plugin::REINDEX until all products are indexed, then swaps the alias atomically.
     */
    public function reindexStep(int $batch = 200): array
    {
        $batch = max(1, $batch);
        $state = get_option(State::REINDEX_STATE, null);
        if (!is_array($state) || empty($state['collection'])) {
            if (State::reindexing()) {
                return ['status' => 'busy'];
            }
            update_option(State::REINDEXING, time(), true);
            $collection = $this->gateway->reindexStart();
            $state = [
                'collection' => $collection,
                'started_at' => QueueStore::now(),
                'last_id' => 0,
                'indexed' => 0,
                'skipped' => 0,
                't0' => microtime(true),
            ];
            update_option(State::REINDEX_STATE, $state, false);
        } else {
            // Refresh heartbeat so long multi-step reindexes never lose the lock
            update_option(State::REINDEXING, time(), true);
        }

        $collection = (string) $state['collection'];
        try {
            $chunk = $this->indexableIdsAfter((int) $state['last_id'], $batch);
            if ($chunk) {
                if (function_exists('_prime_post_caches')) {
                    _prime_post_caches($chunk, true, true);
                }
                $docs = [];
                foreach ($chunk as $id) {
                    $p = wc_get_product($id) ?: null;
                    if ($this->extractor->isIndexable($p)) {
                        $docs[] = $this->extractor->extract($p);
                    } else {
                        $state['skipped']++;
                    }
                }
                if ($docs) {
                    $state['indexed'] += $this->gateway->ingest($docs, $collection);
                }
                $state['last_id'] = (int) end($chunk);
                if (function_exists('wp_cache_flush_runtime')) {
                    wp_cache_flush_runtime();
                }
            }

            if (count($chunk) === $batch) {
                update_option(State::REINDEX_STATE, $state, false);
                if (function_exists('as_enqueue_async_action')) {
                    as_enqueue_async_action(\EurekaSearch\Plugin::REINDEX, [], \EurekaSearch\Plugin::GROUP, true);
                }
                return ['status' => 'running', 'indexed' => $state['indexed'], 'skipped' => $state['skipped'], 'last_id' => $state['last_id']];
            }

            $result = ['indexed' => (int) $state['indexed'], 'skipped' => (int) $state['skipped'], 'dry_run' => false];
            $result += $this->gateway->reindexFinish($collection, (int) $state['indexed']);
            $this->store->ackBefore((int) $state['started_at']);
            $result['taxonomies'] = (new TaxonomySync($this->gateway))->push();
            $result['seconds'] = round(microtime(true) - (float) $state['t0'], 2);
            delete_option(State::REINDEX_STATE);
            delete_option(State::REINDEXING);
            State::record('last_reindex', $result);
            return ['status' => 'done'] + $result;
        } catch (\Throwable $e) {
            try {
                $this->gateway->reindexAbort($collection);
            } catch (\Throwable) {
                // keep original error
            }
            delete_option(State::REINDEX_STATE);
            delete_option(State::REINDEXING);
            State::error('reindex: ' . $e->getMessage());
            throw $e;
        }
    }
}
