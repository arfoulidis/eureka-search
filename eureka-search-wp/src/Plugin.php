<?php

namespace EurekaSearch;

use EurekaSearch\Sync\DirtyQueue;
use EurekaSearch\Sync\DriftDetector;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Hooks;
use EurekaSearch\Sync\Indexer;
use EurekaSearch\Sync\ProductExtractor;
use EurekaSearch\Sync\QueueStore;

final class Plugin
{
    public const GROUP = 'eureka-search';
    public const DRAIN = 'eureka_search_drain';
    public const DRAIN_NOW = 'eureka_search_drain_now'; // own hook: AS `unique` matches on hook+group
    public const RECONCILE = 'eureka_search_reconcile';
    public const REINDEX = 'eureka_search_reindex';
    public const ERP_DELTA = 'eureka_search_erp_delta';
    public const DRAIN_INTERVAL = 60; // safety net; saves also enqueue an async drain
    public const ERP_DELTA_INTERVAL = 900; // 15 min lightweight direct-SQL ERP drift scan

    private static ?Hooks $hooks = null;

    public static function boot(): void
    {
        if (!class_exists('WooCommerce')) {
            return;
        }
        self::$hooks = new Hooks(new QueueStore(), ProductExtractor::fromConfig(), static fn () => GatewayClient::fromConfig());
        self::$hooks->register();

        $drain = static function (): void {
            DirtyQueue::make()->drain();
        };
        add_action(self::DRAIN, $drain);
        add_action(self::DRAIN_NOW, $drain);
        add_action(self::RECONCILE, static function (): void {
            try {
                Indexer::make()->reconcile();
            } catch (\Throwable $e) {
                State::error('reconcile: ' . $e->getMessage());
            }
        });
        add_action(self::REINDEX, static function (): void {
            try {
                Indexer::make()->reindexStep();
            } catch (\Throwable $e) {
                State::error('reindex: ' . $e->getMessage());
            }
        });
        add_action(self::ERP_DELTA, static function (): void {
            if (!Config::syncEnabled() || !Config::erpDeltaEnabled()) {
                return;
            }
            try {
                DriftDetector::make()->scan(true);
            } catch (\Throwable $e) {
                State::error('erp delta: ' . $e->getMessage());
            }
        });
        add_action('action_scheduler_init', [self::class, 'ensureSchedules']);

        if (is_admin()) {
            (new Admin\SettingsPage())->register();
        }
        (new Updater())->register();
        (new Frontend\AssetLoader())->register();
        (new Frontend\SearchTemplate())->register();
        if (defined('WP_CLI') && WP_CLI) {
            \WP_CLI::add_command('eureka-search', CLI\Commands::class);
        }
    }

    public static function hooks(): ?Hooks
    {
        return self::$hooks;
    }

    public static function activate(): void
    {
        (new QueueStore())->install();
        DriftDetector::make()->install();
        add_option(Config::OPTION, ['sync_enabled' => 1, 'erp_delta_enabled' => 1], '', false);
        update_option('eureka_search_db_version', EUREKA_SEARCH_VERSION, false);
        delete_transient('eureka_search_schedules_ok');
    }

    public static function deactivate(): void
    {
        if (function_exists('as_unschedule_all_actions')) {
            as_unschedule_all_actions(self::DRAIN, [], self::GROUP);
            as_unschedule_all_actions(self::DRAIN_NOW, [], self::GROUP);
            as_unschedule_all_actions(self::RECONCILE, [], self::GROUP);
            as_unschedule_all_actions(self::REINDEX, [], self::GROUP);
            as_unschedule_all_actions(self::ERP_DELTA, [], self::GROUP);
        }
        delete_transient('eureka_search_schedules_ok');
    }

    /** Recurring drain + ERP delta + nightly reconcile. Checked at most hourly. */
    public static function ensureSchedules(): void
    {
        if (get_transient('eureka_search_schedules_ok') || !function_exists('as_has_scheduled_action')) {
            return;
        }
        if (get_option('eureka_search_db_version') !== EUREKA_SEARCH_VERSION) {
            (new QueueStore())->install();
            DriftDetector::make()->install();
            update_option('eureka_search_db_version', EUREKA_SEARCH_VERSION, false);
        }
        if (!as_has_scheduled_action(self::DRAIN, [], self::GROUP)) {
            as_schedule_recurring_action(time() + 30, self::DRAIN_INTERVAL, self::DRAIN, [], self::GROUP, true);
        }
        if (Config::erpDeltaEnabled() && !as_has_scheduled_action(self::ERP_DELTA, [], self::GROUP)) {
            as_schedule_recurring_action(time() + 120, self::ERP_DELTA_INTERVAL, self::ERP_DELTA, [], self::GROUP, true);
        }
        if (!as_has_scheduled_action(self::RECONCILE, [], self::GROUP)) {
            // 03:30 site time
            $tz = wp_timezone();
            $next = new \DateTimeImmutable('tomorrow 03:30', $tz);
            as_schedule_recurring_action($next->getTimestamp(), DAY_IN_SECONDS, self::RECONCILE, [], self::GROUP, true);
        }
        set_transient('eureka_search_schedules_ok', 1, HOUR_IN_SECONDS);
    }

    public static function scheduleDrainSoon(): void
    {
        if (function_exists('as_enqueue_async_action') && did_action('action_scheduler_init')) {
            as_enqueue_async_action(self::DRAIN_NOW, [], self::GROUP, true);
        }
    }
}
