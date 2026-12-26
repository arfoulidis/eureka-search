<?php

namespace EurekaSearch\Admin;

use EurekaSearch\Config;
use EurekaSearch\Plugin;
use EurekaSearch\State;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\QueueStore;

/** WooCommerce > Eureka Search: gateway, keys, mapping, kill switches, sync status. */
final class SettingsPage
{
    private const SLUG = 'eureka-search';
    private const CAP = 'manage_woocommerce';

    public function register(): void
    {
        add_action('admin_menu', [$this, 'menu']);
        add_action('admin_init', [$this, 'settings']);
        add_action('admin_post_eureka_search_action', [$this, 'action']);
    }

    public function menu(): void
    {
        add_submenu_page('woocommerce', 'Eureka Search', 'Eureka Search', self::CAP, self::SLUG, [$this, 'render']);
    }

    public function settings(): void
    {
        register_setting(self::SLUG, Config::OPTION, ['type' => 'array', 'sanitize_callback' => [$this, 'sanitize']]);
    }

    public function sanitize($in): array
    {
        $in = is_array($in) ? $in : [];
        $old = Config::all();
        $out = [
            'gateway_url' => esc_url_raw(trim((string) ($in['gateway_url'] ?? ''))),
            'public_key' => sanitize_text_field((string) ($in['public_key'] ?? '')),
            // blank password field = keep the stored key
            'ingest_key' => ($k = sanitize_text_field((string) ($in['ingest_key'] ?? ''))) !== '' ? $k : (string) ($old['ingest_key'] ?? ''),
            'brand_taxonomy' => sanitize_key((string) ($in['brand_taxonomy'] ?? '')),
            'gtin_meta_keys' => implode(',', array_filter(array_map('sanitize_key', explode(',', (string) ($in['gtin_meta_keys'] ?? ''))))),
            'search_selector' => sanitize_text_field((string) ($in['search_selector'] ?? '')),
            'popular_queries' => sanitize_text_field((string) ($in['popular_queries'] ?? '')),
            'sync_enabled' => empty($in['sync_enabled']) ? 0 : 1,
            'search_enabled' => empty($in['search_enabled']) ? 0 : 1,
            'results_enabled' => empty($in['results_enabled']) ? 0 : 1,
            'shadow_mode' => empty($in['shadow_mode']) ? 0 : 1,
            'analytics_enabled' => empty($in['analytics_enabled']) ? 0 : 1,
        ];
        delete_transient('eureka_search_schedules_ok');
        return $out;
    }

    public function action(): void
    {
        if (!current_user_can(self::CAP)) {
            wp_die('Forbidden', 403);
        }
        check_admin_referer('eureka_search_action');
        $do = sanitize_key((string) ($_POST['do'] ?? ''));
        $msg = 'Unknown action';
        if ($do === 'test') {
            $msg = GatewayClient::fromConfig()->health() ? 'Gateway reachable and healthy.' : 'Gateway NOT reachable.';
        } elseif ($do === 'reconcile' && function_exists('as_enqueue_async_action')) {
            as_enqueue_async_action(Plugin::RECONCILE, [], Plugin::GROUP, true);
            $msg = 'Reconcile scheduled.';
        } elseif ($do === 'reindex' && function_exists('as_enqueue_async_action')) {
            if (State::reindexing()) {
                $msg = 'A full reindex is already running.';
            } else {
                as_enqueue_async_action(Plugin::REINDEX, [], Plugin::GROUP, true);
                $msg = 'Full reindex scheduled in background (Action Scheduler). Refresh in a minute to check Last reindex status.';
            }
        } elseif ($do === 'drain') {
            Plugin::scheduleDrainSoon();
            $msg = 'Queue drain scheduled.';
        }
        set_transient('eureka_search_notice_' . get_current_user_id(), $msg, 60);
        wp_safe_redirect(admin_url('admin.php?page=' . self::SLUG));
        exit;
    }

    public function render(): void
    {
        if (!current_user_can(self::CAP)) {
            return;
        }
        $o = Config::all();
        $notice = get_transient('eureka_search_notice_' . get_current_user_id());
        if ($notice) {
            delete_transient('eureka_search_notice_' . get_current_user_id());
            printf('<div class="notice notice-info"><p>%s</p></div>', esc_html($notice));
        }
        $name = static fn (string $k) => esc_attr(Config::OPTION . "[$k]");
        $taxes = array_filter(get_object_taxonomies('product', 'objects'), static fn ($t) => !in_array($t->name, ['product_type', 'product_visibility', 'product_shipping_class'], true));
        ?>
        <div class="wrap">
            <h1>Eureka Search</h1>
            <form method="post" action="options.php">
                <?php settings_fields(self::SLUG); ?>
                <table class="form-table" role="presentation">
                    <?php $this->textRow('gateway_url', 'Gateway URL', 'url', 'https://search.example.gr'); ?>
                    <?php $this->textRow('public_key', 'Public search key', 'text', 'Browser-safe, restricted to this site\'s Origin'); ?>
                    <tr>
                        <th scope="row"><label for="es-ingest">Ingest key</label></th>
                        <td>
                            <?php if (Config::fromConstant('ingest_key')) : ?>
                                <code>EUREKA_SEARCH_INGEST_KEY</code> set in wp-config.php
                            <?php else : ?>
                                <input id="es-ingest" type="password" class="regular-text" autocomplete="new-password" name="<?php echo $name('ingest_key'); ?>" value="" placeholder="<?php echo empty($o['ingest_key']) ? '' : esc_attr__('(stored — leave blank to keep)'); ?>">
                                <p class="description">Server-to-server only. Prefer <code>define('EUREKA_SEARCH_INGEST_KEY', '…');</code> in wp-config.php.</p>
                            <?php endif; ?>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row"><label for="es-brand">Brand taxonomy</label></th>
                        <td>
                            <select id="es-brand" name="<?php echo $name('brand_taxonomy'); ?>">
                                <option value="">Auto-detect (<?php echo esc_html(Config::brandTaxonomy() ?? 'none found'); ?>)</option>
                                <?php foreach ($taxes as $t) : ?>
                                    <option value="<?php echo esc_attr($t->name); ?>" <?php selected($o['brand_taxonomy'] ?? '', $t->name); ?>><?php echo esc_html($t->label . ' (' . $t->name . ')'); ?></option>
                                <?php endforeach; ?>
                            </select>
                        </td>
                    </tr>
                    <?php $this->textRow('gtin_meta_keys', 'GTIN/EAN meta keys', 'text', 'Comma separated. Default: ' . implode(', ', Config::GTIN_META_KEYS)); ?>
                    <?php $this->textRow('search_selector', 'Search input selector', 'text', 'CSS selector for storefront search inputs (default supports WoodMart & WooCommerce).'); ?>
                    <?php $this->textRow('popular_queries', 'Popular queries', 'text', 'Comma-separated popular queries for empty search focus.'); ?>
                    <tr>
                        <th scope="row">Switches</th>
                        <td>
                            <label><input type="checkbox" name="<?php echo $name('sync_enabled'); ?>" value="1" <?php checked(!empty($o['sync_enabled'])); ?>> Sync products to the gateway</label><br>
                            <label><input type="checkbox" name="<?php echo $name('search_enabled'); ?>" value="1" <?php checked(!empty($o['search_enabled'])); ?>> Use Eureka for storefront search (off = WordPress / Relevanssi)</label><br>
                            <label><input type="checkbox" name="<?php echo $name('results_enabled'); ?>" value="1" <?php checked(Config::resultsEnabled()); ?>> Replace search results page with Eureka faceted view</label><br>
                            <label><input type="checkbox" name="<?php echo $name('shadow_mode'); ?>" value="1" <?php checked(Config::shadowMode()); ?>> Shadow mode (log silent Eureka comparisons while keeping native WordPress / Relevanssi search live)</label><br>
                            <label><input type="checkbox" name="<?php echo $name('analytics_enabled'); ?>" value="1" <?php checked(Config::analyticsEnabled()); ?>> Send anonymous search &amp; click metrics (GDPR-safe, zero PII)</label>
                        </td>
                    </tr>
                </table>
                <?php submit_button(); ?>
            </form>

            <h2>Sync status</h2>
            <?php $this->status(); ?>
            <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>">
                <input type="hidden" name="action" value="eureka_search_action">
                <?php wp_nonce_field('eureka_search_action'); ?>
                <button class="button" name="do" value="test">Test connection</button>
                <button class="button" name="do" value="drain">Drain queue now</button>
                <button class="button" name="do" value="reconcile">Reconcile now</button>
                <button class="button button-primary" name="do" value="reindex">Full reindex now</button>
            </form>
        </div>
        <?php
    }

    private function textRow(string $key, string $label, string $type, string $help): void
    {
        $locked = Config::fromConstant($key);
        printf(
            '<tr><th scope="row"><label for="es-%1$s">%2$s</label></th><td><input id="es-%1$s" type="%3$s" class="regular-text" name="%4$s" value="%5$s" %6$s><p class="description">%7$s</p></td></tr>',
            esc_attr($key),
            esc_html($label),
            esc_attr($type),
            esc_attr(Config::OPTION . "[$key]"),
            esc_attr((string) Config::get($key, '')),
            $locked ? 'readonly' : '',
            esc_html($locked ? 'Set in wp-config.php' : $help)
        );
    }

    private function status(): void
    {
        $s = State::get();
        $reState = get_option(State::REINDEX_STATE, null);
        $reLabel = State::reindexing()
            ? (is_array($reState) ? sprintf('yes (%d indexed so far)', (int) ($reState['indexed'] ?? 0)) : 'yes')
            : 'no';
        $rows = [
            'Configured' => Config::isConfigured() ? 'yes' : 'no',
            'Reindex running' => $reLabel,
            'Queue depth' => (string) (new QueueStore())->count(),
        ];
        foreach (['last_drain' => 'Last drain', 'last_reindex' => 'Last reindex', 'last_reconcile' => 'Last reconcile', 'last_error' => 'Last error'] as $k => $label) {
            if (isset($s[$k])) {
                $at = (int) ($s[$k]['at'] ?? 0);
                unset($s[$k]['at']);
                $rows[$label] = ($at ? wp_date('Y-m-d H:i:s', $at) . ' — ' : '') . wp_json_encode($s[$k], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            }
        }
        echo '<table class="widefat striped" style="max-width:900px"><tbody>';
        foreach ($rows as $k => $v) {
            printf('<tr><th style="width:180px">%s</th><td><code>%s</code></td></tr>', esc_html($k), esc_html($v));
        }
        echo '</tbody></table><p></p>';
    }
}
