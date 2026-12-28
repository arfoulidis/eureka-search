<?php

namespace EurekaSearch\Admin;

use EurekaSearch\Config;
use EurekaSearch\Plugin;
use EurekaSearch\State;
use EurekaSearch\Sync\DriftDetector;
use EurekaSearch\Sync\GatewayClient;
use EurekaSearch\Sync\Indexer;
use EurekaSearch\Sync\QueueStore;
use EurekaSearch\Sync\TranslatePress;

/** WooCommerce > Eureka Search: gateway, keys, mapping, UX options, kill switches, sync status. */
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
        $sort = sanitize_key((string) ($in['default_sort'] ?? 'relevance'));
        if (!in_array($sort, ['relevance', 'price_asc', 'price_desc', 'newest', 'rating_desc', 'popular'], true)) {
            $sort = 'relevance';
        }
        $accent = trim(sanitize_text_field((string) ($in['accent_color'] ?? '')));
        if ($accent !== '' && !preg_match('/^#[0-9a-fA-F]{3,8}$/', $accent)) {
            $accent = '';
        }
        $cols = (int) ($in['grid_columns'] ?? 0);
        if ($cols < 2 || $cols > 6) {
            $cols = 0;
        }
        $out = [
            'gateway_url' => esc_url_raw(trim((string) ($in['gateway_url'] ?? ''))),
            'public_key' => sanitize_text_field((string) ($in['public_key'] ?? '')),
            // blank password field = keep the stored key
            'ingest_key' => ($k = sanitize_text_field((string) ($in['ingest_key'] ?? ''))) !== '' ? $k : (string) ($old['ingest_key'] ?? ''),
            'brand_taxonomy' => sanitize_key((string) ($in['brand_taxonomy'] ?? '')),
            'gtin_meta_keys' => implode(',', array_filter(array_map(
                static fn (string $k): string => (string) preg_replace('/[^A-Za-z0-9_-]/', '', trim($k)),
                explode(',', (string) ($in['gtin_meta_keys'] ?? ''))
            ))),
            'search_selector' => sanitize_text_field((string) ($in['search_selector'] ?? '')),
            'popular_queries' => sanitize_text_field((string) ($in['popular_queries'] ?? '')),
            'default_sort' => $sort,
            'accent_color' => $accent,
            'grid_columns' => $cols,
            'sync_enabled' => empty($in['sync_enabled']) ? 0 : 1,
            'erp_delta_enabled' => empty($in['erp_delta_enabled']) ? 0 : 1,
            'search_enabled' => empty($in['search_enabled']) ? 0 : 1,
            'results_enabled' => empty($in['results_enabled']) ? 0 : 1,
            'shadow_mode' => empty($in['shadow_mode']) ? 0 : 1,
            'analytics_enabled' => empty($in['analytics_enabled']) ? 0 : 1,
            'show_add_to_cart' => empty($in['show_add_to_cart']) ? 0 : 1,
            'show_sku' => empty($in['show_sku']) ? 0 : 1,
            'show_rating' => empty($in['show_rating']) ? 0 : 1,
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
        } elseif ($do === 'delta') {
            $res = DriftDetector::make()->scan(true);
            $msg = sprintf('ERP drift scan: %d scanned, %d drifted (%s).', $res['scanned'], $res['drifted'], $res['seeded'] ? 'baseline seeded' : 'queued');
        } elseif ($do === 'reindex' && function_exists('as_enqueue_async_action')) {
            if (State::reindexing()) {
                $msg = 'A full reindex is already running. Use "Cancel / Reset reindex" if it is stuck.';
            } else {
                as_enqueue_async_action(Plugin::REINDEX, ['after' => 0], Plugin::GROUP, true);
                $msg = 'Full reindex scheduled in background (Action Scheduler). Refresh in a minute to check Last reindex status.';
            }
        } elseif ($do === 'cancel_reindex') {
            Indexer::make()->cancelReindex();
            $msg = 'Reindex lock cleared and staging collection aborted.';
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
                        <th scope="row"><label for="es-sort">Default results sort</label></th>
                        <td>
                            <select id="es-sort" name="<?php echo $name('default_sort'); ?>">
                                <?php foreach (['relevance' => 'Relevance', 'popular' => 'Most popular', 'newest' => 'Newest', 'rating_desc' => 'Highest rated', 'price_asc' => 'Price: low to high', 'price_desc' => 'Price: high to low'] as $k => $lbl) : ?>
                                    <option value="<?php echo esc_attr($k); ?>" <?php selected(Config::defaultSort(), $k); ?>><?php echo esc_html($lbl); ?></option>
                                <?php endforeach; ?>
                            </select>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row"><label for="es-accent">Theme &amp; Grid</label></th>
                        <td>
                            <input id="es-accent" type="text" class="small-text" placeholder="#1a56db" name="<?php echo $name('accent_color'); ?>" value="<?php echo esc_attr(Config::accentColor()); ?>">
                            <span class="description">Accent hex (optional; defaults to theme <code>--wd-primary-color</code>).</span><br><br>
                            <label>Results grid columns:
                                <select name="<?php echo $name('grid_columns'); ?>">
                                    <option value="0" <?php selected(Config::gridColumns(), 0); ?>>Auto responsive</option>
                                    <?php for ($c = 2; $c <= 6; $c++) : ?>
                                        <option value="<?php echo $c; ?>" <?php selected(Config::gridColumns(), $c); ?>><?php echo $c; ?> columns</option>
                                    <?php endfor; ?>
                                </select>
                            </label>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Card display</th>
                        <td>
                            <label><input type="checkbox" name="<?php echo $name('show_add_to_cart'); ?>" value="1" <?php checked(Config::showAddToCart()); ?>> Show AJAX Add-to-Cart / Select options button on results cards</label><br>
                            <label><input type="checkbox" name="<?php echo $name('show_rating'); ?>" value="1" <?php checked(Config::showRating()); ?>> Show product star rating &amp; review count</label><br>
                            <label><input type="checkbox" name="<?php echo $name('show_sku'); ?>" value="1" <?php checked(Config::showSku()); ?>> Show SKU on product cards</label>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Switches</th>
                        <td>
                            <label><input type="checkbox" name="<?php echo $name('sync_enabled'); ?>" value="1" <?php checked(!empty($o['sync_enabled'])); ?>> Sync products to the gateway</label><br>
                            <label><input type="checkbox" name="<?php echo $name('erp_delta_enabled'); ?>" value="1" <?php checked(Config::erpDeltaEnabled()); ?>> Direct-SQL ERP drift detection (scans price/stock/title changes every 15 min)</label><br>
                            <label><input type="checkbox" name="<?php echo $name('search_enabled'); ?>" value="1" <?php checked(!empty($o['search_enabled'])); ?>> Use Eureka for storefront search (off = WordPress / Relevanssi)</label><br>
                            <label><input type="checkbox" name="<?php echo $name('results_enabled'); ?>" value="1" <?php checked(Config::resultsEnabled()); ?>> Replace search results page with Eureka faceted view</label><br>
                            <label><input type="checkbox" name="<?php echo $name('shadow_mode'); ?>" value="1" <?php checked(Config::shadowMode()); ?>> Shadow mode (log silent Eureka vs native WordPress comparisons while keeping native search live)</label><br>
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
                <button class="button" name="do" value="delta">Scan ERP drift now</button>
                <button class="button" name="do" value="reconcile">Reconcile now</button>
                <button class="button button-primary" name="do" value="reindex">Full reindex now</button>
                <?php if (State::reindexing()) : ?>
                    <button class="button" name="do" value="cancel_reindex" style="color:#b32d2e;border-color:#b32d2e">Cancel / Reset reindex</button>
                <?php endif; ?>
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
        $tp = TranslatePress::isActive()
            ? sprintf('active (%s; default: %s)', implode(', ', TranslatePress::languages()), TranslatePress::defaultLanguage())
            : 'inactive (single language)';
        $rows = [
            'Configured' => Config::isConfigured() ? 'yes' : 'no',
            'TranslatePress' => $tp,
            'Reindex running' => $reLabel,
            'Queue depth' => (string) (new QueueStore())->count(),
        ];
        foreach (['last_drain' => 'Last drain', 'last_delta' => 'Last ERP delta', 'last_reindex' => 'Last reindex', 'last_reconcile' => 'Last reconcile', 'last_error' => 'Last error'] as $k => $label) {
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
