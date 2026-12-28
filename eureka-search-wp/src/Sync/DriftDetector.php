<?php

namespace EurekaSearch\Sync;

use EurekaSearch\Plugin;
use EurekaSearch\State;

/**
 * Direct-SQL ERP drift detector.
 *
 * Greek ERPs (SoftOne, Entersoft, Epsilon, Galaxy, WP All Import) frequently write `_price`,
 * `_stock_status`, `_sku`, or `post_title` straight to MySQL bypassing WooCommerce CRUD hooks.
 * This class computes a lightweight fingerprint per published product and queues any product
 * whose SQL state drifted since the last sync/scan.
 */
final class DriftDetector
{
    private string $table;

    public function __construct(private readonly QueueStore $store)
    {
        global $wpdb;
        $this->table = $wpdb->prefix . 'eureka_search_fingerprints';
    }

    public static function make(): self
    {
        return new self(new QueueStore());
    }

    public function install(): void
    {
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$this->table} (
  product_id bigint(20) unsigned NOT NULL,
  fingerprint char(32) NOT NULL,
  PRIMARY KEY  (product_id)
) $charset;");
    }

    /**
     * Scan published products for SQL-level changes and queue drifted IDs.
     * On first run (empty table), seeds baseline fingerprints without re-queueing the whole catalog.
     * Drifted fingerprints are only updated by touch() after sync succeeds, so failed syncs are retried.
     *
     * @return array{scanned:int, drifted:int, seeded:bool}
     */
    public function scan(bool $queueDirty = true): array
    {
        global $wpdb;
        if (!isset($wpdb) || State::reindexing()) {
            return ['scanned' => 0, 'drifted' => 0, 'seeded' => false];
        }

        $current = $this->computeFingerprints();
        $stored = $this->loadStored();
        $seeded = empty($stored);
        $drifted = [];

        if ($seeded) {
            if ($current) {
                $this->save($current);
            }
        } else {
            foreach ($current as $id => $fp) {
                if (!isset($stored[$id]) || $stored[$id] !== $fp) {
                    $drifted[] = $id;
                }
            }
            $removed = array_diff(array_keys($stored), array_keys($current));
            if ($removed) {
                $drifted = array_merge($drifted, $removed);
            }
        }

        $drifted = array_values(array_unique(array_map('intval', $drifted)));
        if ($queueDirty && $drifted) {
            $this->store->push($drifted, QueueStore::PRIORITY_NORMAL);
            Plugin::scheduleDrainSoon();
        }

        $result = ['scanned' => count($current), 'drifted' => count($drifted), 'seeded' => $seeded];
        State::record('last_delta', $result);
        return $result;
    }

    /** Refresh stored fingerprints for specific product IDs after normal sync/reindex. */
    public function touch(array $ids): void
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (!$ids) {
            return;
        }
        $current = $this->computeFingerprints($ids);
        if ($current) {
            $this->save($current);
        }
        $missing = array_diff($ids, array_keys($current));
        if ($missing) {
            $this->delete($missing);
        }
    }

    /**
     * @param int[]|null $onlyIds
     * @return array<int, string> product_id => md5
     */
    private function computeFingerprints(?array $onlyIds = null): array
    {
        global $wpdb;
        $whereIds = '';
        $whereParents = '';
        if ($onlyIds !== null) {
            if (!$onlyIds) {
                return [];
            }
            $in = implode(',', array_map('intval', $onlyIds));
            $whereIds = " AND p.ID IN ({$in})";
            $whereParents = " AND v.post_parent IN ({$in})";
        }
        $rows = $wpdb->get_results(
            "SELECT
                p.ID,
                p.post_title,
                p.post_modified_gmt,
                GROUP_CONCAT(DISTINCT CASE WHEN pm.meta_key = '_price' THEN pm.meta_value END ORDER BY pm.meta_value SEPARATOR ',') AS price,
                GROUP_CONCAT(DISTINCT CASE WHEN pm.meta_key = '_regular_price' THEN pm.meta_value END ORDER BY pm.meta_value SEPARATOR ',') AS reg_price,
                GROUP_CONCAT(DISTINCT CASE WHEN pm.meta_key = '_sale_price' THEN pm.meta_value END ORDER BY pm.meta_value SEPARATOR ',') AS sale_price,
                MAX(CASE WHEN pm.meta_key = '_stock_status' THEN pm.meta_value END) AS stock_status,
                MAX(CASE WHEN pm.meta_key = '_sku' THEN pm.meta_value END) AS sku,
                MAX(CASE WHEN pm.meta_key = 'total_sales' THEN pm.meta_value END) AS total_sales,
                MAX(CASE WHEN pm.meta_key = '_wc_average_rating' THEN pm.meta_value END) AS avg_rating
             FROM {$wpdb->posts} p
             LEFT JOIN {$wpdb->postmeta} pm
               ON pm.post_id = p.ID
              AND pm.meta_key IN ('_price','_regular_price','_sale_price','_stock_status','_sku','total_sales','_wc_average_rating')
             WHERE p.post_type = 'product' AND p.post_status = 'publish'{$whereIds}
             GROUP BY p.ID",
            ARRAY_A
        );

        $varRows = $wpdb->get_results(
            "SELECT
                v.post_parent AS parent_id,
                GROUP_CONCAT(
                    CONCAT(v.ID, ':', COALESCE(v.post_modified_gmt, ''), ':', COALESCE(vm.meta_key, ''), '=', COALESCE(vm.meta_value, ''))
                    ORDER BY v.ID, vm.meta_key SEPARATOR ';'
                ) AS var_sig
             FROM {$wpdb->posts} v
             LEFT JOIN {$wpdb->postmeta} vm
               ON vm.post_id = v.ID
              AND vm.meta_key IN ('_price','_regular_price','_sale_price','_stock_status','_sku')
             WHERE v.post_type = 'product_variation' AND v.post_status = 'publish'{$whereParents}
             GROUP BY v.post_parent",
            ARRAY_A
        );
        $varSigs = [];
        foreach ((array) $varRows as $vr) {
            $varSigs[(int) $vr['parent_id']] = (string) ($vr['var_sig'] ?? '');
        }

        $out = [];
        foreach ((array) $rows as $r) {
            $id = (int) $r['ID'];
            $payload = implode('|', [
                (string) ($r['post_title'] ?? ''),
                (string) ($r['post_modified_gmt'] ?? ''),
                (string) ($r['price'] ?? ''),
                (string) ($r['reg_price'] ?? ''),
                (string) ($r['sale_price'] ?? ''),
                (string) ($r['stock_status'] ?? ''),
                (string) ($r['sku'] ?? ''),
                (string) ($r['total_sales'] ?? ''),
                (string) ($r['avg_rating'] ?? ''),
                $varSigs[$id] ?? '',
            ]);
            $out[$id] = md5($payload);
        }
        return $out;
    }

    /** @return array<int, string> */
    private function loadStored(): array
    {
        global $wpdb;
        $rows = $wpdb->get_results("SELECT product_id, fingerprint FROM {$this->table}", ARRAY_A);
        $out = [];
        foreach ((array) $rows as $r) {
            $out[(int) $r['product_id']] = (string) $r['fingerprint'];
        }
        return $out;
    }

    /** @param array<int, string> $map */
    private function save(array $map): void
    {
        global $wpdb;
        foreach (array_chunk($map, 500, true) as $chunk) {
            $values = [];
            foreach ($chunk as $id => $fp) {
                $values[] = $wpdb->prepare('(%d,%s)', (int) $id, $fp);
            }
            $wpdb->query(
                "INSERT INTO {$this->table} (product_id, fingerprint) VALUES " . implode(',', $values) .
                " ON DUPLICATE KEY UPDATE fingerprint = VALUES(fingerprint)"
            );
        }
    }

    /** @param int[] $ids */
    private function delete(array $ids): void
    {
        global $wpdb;
        foreach (array_chunk(array_map('intval', $ids), 500) as $chunk) {
            $in = implode(',', $chunk);
            $wpdb->query("DELETE FROM {$this->table} WHERE product_id IN ({$in})");
        }
    }
}
