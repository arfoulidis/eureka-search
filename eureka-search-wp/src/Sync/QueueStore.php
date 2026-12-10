<?php

namespace EurekaSearch\Sync;

/**
 * Deduplicated dirty set in one tiny table. A save costs one INSERT .. ON DUPLICATE KEY UPDATE;
 * re-saving the same product during an ERP import only bumps its row.
 */
final class QueueStore
{
    public const PRIORITY_NORMAL = 0;
    public const PRIORITY_HIGH = 1;

    private string $table;

    public function __construct()
    {
        global $wpdb;
        $this->table = $wpdb->prefix . 'eureka_search_queue';
    }

    public function table(): string
    {
        return $this->table;
    }

    public function install(): void
    {
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$this->table} (
  product_id bigint(20) unsigned NOT NULL,
  priority tinyint(3) unsigned NOT NULL DEFAULT 0,
  attempts tinyint(3) unsigned NOT NULL DEFAULT 0,
  queued_at bigint(20) unsigned NOT NULL,
  PRIMARY KEY  (product_id),
  KEY priority_queued (priority,queued_at)
) $charset;");
    }

    public function uninstall(): void
    {
        global $wpdb;
        $wpdb->query("DROP TABLE IF EXISTS {$this->table}");
    }

    public static function now(): int
    {
        return (int) (microtime(true) * 1_000_000);
    }

    /** @param int[] $ids */
    public function push(array $ids, int $priority = self::PRIORITY_NORMAL): void
    {
        global $wpdb;
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (!$ids) {
            return;
        }
        $now = self::now();
        $priority = (int) $priority;
        foreach (array_chunk($ids, 500) as $chunk) {
            $values = implode(',', array_map(static fn (int $id) => "($id,$priority,0,$now)", $chunk));
            // re-dirty: keep the highest priority, reset attempts, bump queued_at so an in-flight ack keeps the row
            $wpdb->query(
                "INSERT INTO {$this->table} (product_id, priority, attempts, queued_at) VALUES $values
                 ON DUPLICATE KEY UPDATE priority = GREATEST(priority, VALUES(priority)), attempts = 0, queued_at = VALUES(queued_at)"
            );
        }
    }

    /**
     * @param int[] $excludeIds
     * @return array<int, array{id:int, priority:int, attempts:int}> highest priority first, oldest first
     */
    public function take(int $limit, array $excludeIds = []): array
    {
        global $wpdb;
        $where = '';
        if ($excludeIds) {
            $in = implode(',', array_map('intval', $excludeIds));
            $where = "WHERE product_id NOT IN ($in) ";
        }
        $rows = $wpdb->get_results($wpdb->prepare(
            "SELECT product_id, priority, attempts FROM {$this->table} {$where}ORDER BY priority DESC, queued_at ASC, product_id ASC LIMIT %d",
            $limit
        ), ARRAY_A);
        return array_map(static fn ($r) => ['id' => (int) $r['product_id'], 'priority' => (int) $r['priority'], 'attempts' => (int) $r['attempts']], $rows ?: []);
    }

    /** Remove rows processed by a run that started at `$since` (rows re-dirtied after that survive). */
    public function ack(array $ids, int $since): void
    {
        global $wpdb;
        foreach (array_chunk(array_map('intval', $ids), 500) as $chunk) {
            $in = implode(',', $chunk);
            $wpdb->query($wpdb->prepare("DELETE FROM {$this->table} WHERE product_id IN ($in) AND queued_at <= %d", $since));
        }
    }

    /** Drop rows dirtied before `$since` (a full reindex re-read them). */
    public function ackBefore(int $since): void
    {
        global $wpdb;
        $wpdb->query($wpdb->prepare("DELETE FROM {$this->table} WHERE queued_at <= %d", $since));
    }

    public function fail(array $ids): void
    {
        global $wpdb;
        foreach (array_chunk(array_map('intval', $ids), 500) as $chunk) {
            $in = implode(',', $chunk);
            $wpdb->query("UPDATE {$this->table} SET attempts = attempts + 1 WHERE product_id IN ($in)");
        }
    }

    public function count(): int
    {
        global $wpdb;
        return (int) $wpdb->get_var("SELECT COUNT(*) FROM {$this->table}");
    }

    public function clear(): void
    {
        global $wpdb;
        $wpdb->query("DELETE FROM {$this->table}");
    }
}
