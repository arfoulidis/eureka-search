<?php

namespace EurekaSearch;

/** Small persisted state: reindex lock, last runs, last error. */
final class State
{
    public const REINDEXING = 'eureka_search_reindexing';
    public const REINDEX_STATE = 'eureka_search_reindex_state';
    public const STATUS = 'eureka_search_status';
    public const TAX_DIRTY = 'eureka_search_tax_dirty';
    public const FAST_DOWN = 'eureka_search_fast_down';

    /** A reindex lock older than this is considered crashed. */
    private const LOCK_TTL = 2 * HOUR_IN_SECONDS;

    public static function reindexing(): bool
    {
        $t = (int) get_option(self::REINDEXING, 0);
        return $t > 0 && time() - $t < self::LOCK_TTL;
    }

    /** Queue and fast lane hold their work while true. */
    public static function paused(): bool
    {
        return !Config::isConfigured() || !Config::syncEnabled() || self::reindexing();
    }

    public static function get(): array
    {
        $s = get_option(self::STATUS, []);
        return is_array($s) ? $s : [];
    }

    public static function record(string $key, array $data): void
    {
        $s = self::get();
        $s[$key] = $data + ['at' => time()];
        update_option(self::STATUS, $s, false);
    }

    public static function error(string $message): void
    {
        self::record('last_error', ['message' => $message]);
        if (function_exists('wc_get_logger')) {
            wc_get_logger()->error($message, ['source' => 'eureka-search']);
        }
    }

    public static function info(string $message): void
    {
        if (function_exists('wc_get_logger')) {
            wc_get_logger()->info($message, ['source' => 'eureka-search']);
        }
    }
}
