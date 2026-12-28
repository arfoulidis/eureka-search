<?php
// Removes plugin data. Index data on the gateway is left alone (offboarding is done there).
defined('WP_UNINSTALL_PLUGIN') || exit;

global $wpdb;
$wpdb->query("DROP TABLE IF EXISTS {$wpdb->prefix}eureka_search_queue");
$wpdb->query("DROP TABLE IF EXISTS {$wpdb->prefix}eureka_search_fingerprints");
foreach (['eureka_search_settings', 'eureka_search_status', 'eureka_search_reindexing', 'eureka_search_reindex_state', 'eureka_search_tax_dirty', 'eureka_search_db_version'] as $option) {
    delete_option($option);
}
delete_transient('eureka_search_schedules_ok');
delete_transient('eureka_search_fast_down');
delete_transient('eureka_search_has_grouped');
delete_transient('eureka_search_var_attrs');
delete_transient('eureka_search_update_manifest');
