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

    /** @return array{local:int, remote:int, missing:int, orphans:int, drifted?:int} */
    public function reconcile(): array
    {
        if (State::reindexing()) {
            return ['local' => 0, 'remote' => 0, 'missing' => 0, 'orphans' => 0, 'skipped' => 'reindexing'];
        }
        $localProductIds = $this->indexableIds();
        $expectedDocIds = [];
        foreach ($localProductIds as $pid) {
            foreach (TranslatePress::allDocIds($pid) as $docId) {
                $expectedDocIds[] = $docId;
            }
        }
        $remote = $this->gateway->ids();
        $missingDocIds = array_values(array_diff($expectedDocIds, $remote));
        $orphans = array_values(array_diff($remote, $expectedDocIds));
        // Convert doc IDs (`123` or `123:en_US`) back to WC product IDs for the queue
        $missingProducts = array_values(array_unique(array_map(
            static fn (string $docId) => (int) explode(':', $docId, 2)[0],
            $missingDocIds
        )));
        $this->store->push($missingProducts);
        if ($orphans) {
            $this->gateway->deleteMany($orphans);
        }
        $drifted = 0;
        try {
            $delta = (new DriftDetector($this->store))->scan(true);
            $drifted = (int) ($delta['drifted'] ?? 0);
        } catch (\Throwable) {
            // fingerprint table optional in isolated tests
        }
        (new TaxonomySync($this->gateway))->push();
        $r = ['local' => count($expectedDocIds), 'remote' => count($remote), 'missing' => count($missingProducts), 'orphans' => count($orphans), 'drifted' => $drifted];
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
                $r = $this->indexChunk($chunk, $collection, $dryRun);
                $count += $r['indexed'];
                $skipped += $r['skipped'];
                $done += count($chunk);
                if ($progress) {
                    $progress($done, count($ids));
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
     * Background Action Scheduler reindex (runs multiple chunks within a 15s budget per tick,
     * then self-chains with unique cursor args until all products are indexed and swaps the alias).
     */
    public function reindexStep(int $batch = 200, float $budgetSeconds = 15.0): array
    {
        $lock = $this->acquireReindexLock();
        if ($lock === false) {
            return ['status' => 'busy'];
        }
        try {
            $batch = max(1, $batch);
            $state = get_option(State::REINDEX_STATE, null);
            $isActive = State::reindexing();
            // Discard stale state from a crashed reindex whose lock expired
            if (is_array($state) && !$isActive) {
                if (!empty($state['collection'])) {
                    try {
                        $this->gateway->reindexAbort((string) $state['collection']);
                    } catch (\Throwable) {
                        // ignore if already dropped
                    }
                }
                delete_option(State::REINDEX_STATE);
                $state = null;
            }
            if (!is_array($state) || empty($state['collection'])) {
                if ($isActive) {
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
            $tickStart = microtime(true);
            try {
                $hasMore = false;
                do {
                    $chunk = $this->indexableIdsAfter((int) $state['last_id'], $batch);
                    if ($chunk) {
                        $r = $this->indexChunk($chunk, $collection);
                        $state['indexed'] += $r['indexed'];
                        $state['skipped'] += $r['skipped'];
                        $state['last_id'] = (int) end($chunk);
                    }
                    $hasMore = count($chunk) === $batch;
                    if ($hasMore) {
                        update_option(State::REINDEX_STATE, $state, false);
                        update_option(State::REINDEXING, time(), true);
                    }
                } while ($hasMore && (microtime(true) - $tickStart) < $budgetSeconds);

                if ($hasMore) {
                    if (function_exists('as_enqueue_async_action')) {
                        // Distinct cursor arg so Action Scheduler `$unique = true` never collides with the in-progress action
                        as_enqueue_async_action(\EurekaSearch\Plugin::REINDEX, ['after' => (int) $state['last_id']], \EurekaSearch\Plugin::GROUP, true);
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
        } finally {
            if (is_string($lock)) {
                $this->releaseReindexLock($lock);
            }
        }
    }

    /** Non-blocking MySQL advisory lock preventing overlapping Action Scheduler reindex workers. */
    private function acquireReindexLock(): string|false|null
    {
        global $wpdb;
        if (!isset($wpdb)) {
            return null;
        }
        $name = 'eureka_reindex_' . md5((string) $wpdb->prefix);
        $got = $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 0)', $name));
        if ($got === null) {
            return null;
        }
        return (int) $got === 1 ? $name : false;
    }

    private function releaseReindexLock(string $name): void
    {
        global $wpdb;
        if (isset($wpdb)) {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $name));
        }
    }

    /** Abort an in-progress or stuck background reindex and drop its staging collection. */
    public function cancelReindex(): bool
    {
        $state = get_option(State::REINDEX_STATE, null);
        $collection = is_array($state) && !empty($state['collection']) ? (string) $state['collection'] : null;
        if ($collection !== null) {
            try {
                $this->gateway->reindexAbort($collection);
            } catch (\Throwable) {
                // ignore if already dropped
            }
        }
        if (function_exists('as_unschedule_all_actions')) {
            as_unschedule_all_actions(\EurekaSearch\Plugin::REINDEX, null, \EurekaSearch\Plugin::GROUP);
        }
        delete_option(State::REINDEX_STATE);
        delete_option(State::REINDEXING);
        return $collection !== null;
    }

    /** @param int[] $chunk @return array{indexed:int, skipped:int} */
    private function indexChunk(array $chunk, ?string $collection, bool $dryRun = false): array
    {
        if (function_exists('_prime_post_caches')) {
            _prime_post_caches($chunk, true, true);
        }
        $docs = [];
        $skipped = 0;
        $indexedProductIds = [];
        foreach ($chunk as $id) {
            $p = wc_get_product($id) ?: null;
            if ($this->extractor->isIndexable($p)) {
                $docs[] = $this->extractor->extract($p);
                $indexedProductIds[] = $id;
            } else {
                $skipped++;
            }
        }
        $expanded = TranslatePress::expandDocuments($docs);
        $indexed = $dryRun ? count($expanded) : ($expanded ? $this->gateway->ingest($expanded, $collection) : 0);
        if (!$dryRun && $indexedProductIds) {
            try {
                (new DriftDetector($this->store))->touch($indexedProductIds);
            } catch (\Throwable) {
                // ignore when table absent
            }
        }
        if (function_exists('wp_cache_flush_runtime')) {
            wp_cache_flush_runtime(); // keep long CLI runs flat on memory
        }
        return ['indexed' => $indexed, 'skipped' => $skipped];
    }
}
