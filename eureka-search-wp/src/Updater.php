<?php

namespace EurekaSearch;

/**
 * Lightweight self-hosted plugin updater (opt-in).
 *
 * Enable via wp-config.php:
 *   define('EUREKA_SEARCH_UPDATE_URL', 'https://app.eureka-search.top/plugin/manifest.json');
 *
 * Expected JSON manifest:
 *   {"version":"0.2.1","package":"https://.../eureka-search-wp.zip","url":"https://...","tested":"6.7","requires_php":"8.1"}
 */
final class Updater
{
    private const CACHE_KEY = 'eureka_search_update_manifest';

    public function register(): void
    {
        if (self::manifestUrl() === '') {
            return;
        }
        add_filter('pre_set_site_transient_update_plugins', [$this, 'checkUpdate']);
        add_filter('plugins_api', [$this, 'pluginInfo'], 10, 3);
    }

    public static function manifestUrl(): string
    {
        $url = defined('EUREKA_SEARCH_UPDATE_URL') ? (string) constant('EUREKA_SEARCH_UPDATE_URL') : '';
        return trim((string) apply_filters('eureka_search_update_url', $url));
    }

    public function checkUpdate(mixed $transient): mixed
    {
        if (!is_object($transient) || empty($transient->checked)) {
            return $transient;
        }
        $manifest = $this->fetchManifest();
        if (!$manifest || empty($manifest['version']) || empty($manifest['package'])) {
            return $transient;
        }
        $basename = plugin_basename(EUREKA_SEARCH_FILE);
        if (version_compare((string) $manifest['version'], EUREKA_SEARCH_VERSION, '>')) {
            $transient->response[$basename] = (object) [
                'slug' => dirname($basename),
                'plugin' => $basename,
                'new_version' => (string) $manifest['version'],
                'url' => (string) ($manifest['url'] ?? ''),
                'package' => (string) $manifest['package'],
                'tested' => (string) ($manifest['tested'] ?? ''),
                'requires_php' => (string) ($manifest['requires_php'] ?? '8.1'),
            ];
        }
        return $transient;
    }

    public function pluginInfo(mixed $res, string $action, object $args): mixed
    {
        if ($action !== 'plugin_information') {
            return $res;
        }
        $slug = dirname(plugin_basename(EUREKA_SEARCH_FILE));
        if (($args->slug ?? '') !== $slug) {
            return $res;
        }
        $manifest = $this->fetchManifest();
        if (!$manifest || empty($manifest['version'])) {
            return $res;
        }
        return (object) [
            'name' => 'Eureka Search',
            'slug' => $slug,
            'version' => (string) $manifest['version'],
            'author' => 'Eureka Search',
            'homepage' => (string) ($manifest['url'] ?? ''),
            'download_link' => (string) ($manifest['package'] ?? ''),
            'tested' => (string) ($manifest['tested'] ?? ''),
            'requires_php' => (string) ($manifest['requires_php'] ?? '8.1'),
            'sections' => ['description' => (string) ($manifest['changelog'] ?? 'Greek-first managed search for WooCommerce.')],
        ];
    }

    /** @return array<string, mixed>|null */
    private function fetchManifest(): ?array
    {
        $cached = get_transient(self::CACHE_KEY);
        if (is_array($cached)) {
            return $cached;
        }
        $url = self::manifestUrl();
        if ($url === '' || !str_starts_with($url, 'https://')) {
            return null;
        }
        $res = wp_remote_get($url, ['timeout' => 5, 'headers' => ['Accept' => 'application/json']]);
        if (is_wp_error($res) || (int) wp_remote_retrieve_response_code($res) !== 200) {
            return null;
        }
        $data = json_decode((string) wp_remote_retrieve_body($res), true);
        if (!is_array($data)) {
            return null;
        }
        set_transient(self::CACHE_KEY, $data, 12 * HOUR_IN_SECONDS);
        return $data;
    }
}
