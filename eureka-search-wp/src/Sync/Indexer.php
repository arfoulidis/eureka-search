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
        $notIn = ['exclude-from-search'];
        if ('yes' === get_option('woocommerce_hide_out_of_stock_items')) {
            $notIn[] = 'outofstock';
        }
        $q = new \WP_Query([
            'post_type' => 'product',
            'post_status' => 'publish',
            'has_password' => false,
            'fields' => 'ids',
            'posts_per_page' => -1,
            'orderby' => 'ID',
            'order' => 'ASC',
            'no_found_rows' => true,
            'suppress_filters' => true,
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
}
