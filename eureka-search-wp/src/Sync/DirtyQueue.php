<?php

namespace EurekaSearch\Sync;

use EurekaSearch\State;

/**
 * Batch processor for the dirty set. Each product id is re-read at processing time:
 * indexable -> upsert, anything else (draft, trashed, deleted, hidden, exclude-from-search) -> delete.
 */
final class DirtyQueue
{
    public const MAX_ATTEMPTS = 5;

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

    /** Drain batches until empty, an outage, or the time budget runs out. */
    public function drain(float $budgetSeconds = 20.0, ?int $batchSize = null): array
    {
        $stats = ['batches' => 0, 'upserted' => 0, 'deleted' => 0, 'failed' => 0, 'dropped' => 0, 'remaining' => 0, 'stopped' => null];
        if (State::paused()) {
            $stats['stopped'] = 'paused';
            return $stats;
        }
        $lock = $this->acquireDrainLock();
        if ($lock === false) {
            $stats['stopped'] = 'locked';
            return $stats;
        }
        try {
            $batchSize ??= \EurekaSearch\Config::batchSize();
            $t0 = microtime(true);
            $skip = [];
            do {
                $since = QueueStore::now();
                $rows = $this->store->take($batchSize, $skip);
                if (!$rows) {
                    break;
                }
                $r = $this->process($rows, $since);
                $stats['batches']++;
                foreach (['upserted', 'deleted', 'failed', 'dropped'] as $k) {
                    $stats[$k] += $r[$k];
                }
                if ($r['retry']) {
                    array_push($skip, ...$r['retry']);
                }
                if ($r['outage']) {
                    $stats['stopped'] = 'gateway: ' . $r['outage'];
                    break;
                }
            } while (microtime(true) - $t0 < $budgetSeconds);

            if (!$stats['stopped'] && get_option(State::TAX_DIRTY)) {
                try {
                    (new TaxonomySync($this->gateway))->push();
                } catch (\RuntimeException $e) {
                    State::error('taxonomy sync: ' . $e->getMessage());
                }
            }
            $stats['remaining'] = $this->store->count();
            $stats['ms'] = (int) ((microtime(true) - $t0) * 1000);
            if ($stats['batches'] || $stats['stopped']) {
                State::record('last_drain', $stats);
            }
            return $stats;
        } finally {
            if (is_string($lock)) {
                $this->releaseDrainLock($lock);
            }
        }
    }

    /** Non-blocking MySQL advisory lock preventing concurrent DRAIN + DRAIN_NOW workers. */
    private function acquireDrainLock(): string|false|null
    {
        global $wpdb;
        if (!isset($wpdb)) {
            return null;
        }
        $name = 'eureka_drain_' . md5((string) $wpdb->prefix);
        $got = $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 0)', $name));
        if ($got === null) {
            return null;
        }
        return (int) $got === 1 ? $name : false;
    }

    private function releaseDrainLock(string $name): void
    {
        global $wpdb;
        if (isset($wpdb)) {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $name));
        }
    }

    /**
     * @param array<int, array{id:int, priority:int, attempts:int}> $rows
     * @return array{upserted:int, deleted:int, failed:int, dropped:int, retry:int[], outage:?string}
     */
    public function process(array $rows, int $since): array
    {
        $out = ['upserted' => 0, 'deleted' => 0, 'failed' => 0, 'dropped' => 0, 'retry' => [], 'outage' => null];
        $ids = array_column($rows, 'id');
        $attempts = array_column($rows, 'attempts', 'id');
        if (function_exists('_prime_post_caches')) {
            _prime_post_caches($ids, false, true);
        }

        $docs = [];
        $deletes = [];
        $bad = [];
        foreach ($ids as $id) {
            $p = wc_get_product($id) ?: null;
            if (!$this->extractor->isIndexable($p)) {
                $deletes[] = $id;
                continue;
            }
            try {
                $docs[$id] = $this->extractor->extract($p);
            } catch (\Throwable $e) {
                State::error("extract #$id: " . $e->getMessage());
                $bad[] = $id;
            }
        }

        $done = [];
        if ($docs) {
            try {
                $this->gateway->ingest(TranslatePress::expandDocuments(array_values($docs)));
                $done = array_keys($docs);
            } catch (\RuntimeException $e) {
                if ($this->isOutage($e)) {
                    $out['outage'] = $e->getMessage();
                    State::error('ingest: ' . $e->getMessage());
                    return $out;
                }
                if (count($docs) === 1) {
                    $id = array_key_first($docs);
                    $bad[] = $id;
                    State::error("ingest rejected #$id: " . $e->getMessage());
                } else {
                    // one document rejected the whole import: isolate it
                    foreach ($docs as $id => $doc) {
                        try {
                            $this->gateway->ingest(TranslatePress::expandDocuments([$doc]));
                            $done[] = $id;
                        } catch (\RuntimeException $e2) {
                            if ($this->isOutage($e2)) {
                                $out['outage'] = $e2->getMessage();
                                State::error('ingest: ' . $e2->getMessage());
                                return $out;
                            }
                            $bad[] = $id;
                            $last = $e2;
                        }
                    }
                    if (!$done && isset($last)) {
                        // nothing got through: treat as outage, do not burn attempts
                        $out['outage'] = $last->getMessage();
                        State::error('ingest: ' . $last->getMessage());
                        return $out;
                    }
                    if (isset($last)) {
                        State::error('ingest rejected ' . count(array_diff($bad, $done)) . ' doc(s): ' . $last->getMessage());
                    }
                }
            }
        }
        if ($deletes) {
            try {
                $deleteDocIds = [];
                foreach ($deletes as $delId) {
                    array_push($deleteDocIds, ...TranslatePress::allDocIds($delId));
                }
                $this->gateway->deleteMany($deleteDocIds);
                array_push($done, ...$deletes);
                $out['deleted'] = count($deletes);
            } catch (\RuntimeException $e) {
                $out['outage'] = $e->getMessage();
                State::error('delete: ' . $e->getMessage());
            }
        }
        $out['upserted'] = count($done) - $out['deleted'];
        if ($done) {
            try {
                (new DriftDetector($this->store))->touch($done);
            } catch (\Throwable) {
                // fingerprint table may not exist in unit tests
            }
        }

        // poison rows: count attempts, drop after MAX_ATTEMPTS
        $drop = array_values(array_filter($bad, static fn ($id) => ($attempts[$id] ?? 0) + 1 >= self::MAX_ATTEMPTS));
        $retry = array_values(array_diff($bad, $drop));
        if ($retry) {
            $this->store->fail($retry);
        }
        if ($drop) {
            State::record('dropped', ['ids' => array_slice($drop, 0, 50)]);
        }
        $out['failed'] = count($retry);
        $out['dropped'] = count($drop);
        $out['retry'] = $retry;
        $this->store->ack(array_merge($done, $drop), $since);
        return $out;
    }

    private function isOutage(\RuntimeException $e): bool
    {
        // transport failure, auth/config problem, rate limit, gateway/nginx down
        return in_array((int) $e->getCode(), [0, 401, 403, 429, 503, 504], true);
    }
}
