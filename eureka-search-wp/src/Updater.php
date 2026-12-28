<?php

namespace EurekaSearch;

/**
 * Self-hosted WordPress plugin updater.
 *
 * Defaults to `<gatewayUrl>/plugin/manifest.json` when Gateway URL is configured.
 * Override via wp-config.php:
 *   define('EUREKA_SEARCH_UPDATE_URL', 'https://app.eureka-search.top/plugin/manifest.json');
 * Disable via:
 *   define('EUREKA_SEARCH_UPDATE_URL', 'false');
 */
final class Updater
{
    private const CACHE_KEY = 'eureka_search_update_manifest';
    /** @var array<string, mixed>|null */
    private ?array $memo = null;
    private bool $fetched = false;

    public function register(): void
    {
        if (self::manifestUrl() === '') {
            return;
        }
        add_filter('pre_set_site_transient_update_plugins', [$this, 'checkUpdate']);
        add_filter('plugins_api', [$this, 'pluginInfo'], 10, 3);
        add_filter('upgrader_source_selection', [$this, 'normalizeFolder'], 10, 4);
        add_action('delete_site_transient_update_plugins', [self::class, 'clearCache']);
        add_action('upgrader_process_complete', [self::class, 'clearCache']);
        add_action('load-update-core.php', [self::class, 'maybeClearOnForceCheck']);
    }

    public static function maybeClearOnForceCheck(): void
    {
        if (!empty($_GET['force-check'])) {
            self::clearCache();
        }
    }

    public static function clearCache(): void
    {
        delete_transient(self::CACHE_KEY);
    }

    public static function manifestUrl(): string
    {
        if (defined('EUREKA_SEARCH_UPDATE_URL')) {
            $raw = trim((string) constant('EUREKA_SEARCH_UPDATE_URL'));
            if ($raw === '' || in_array(strtolower($raw), ['0', 'false', 'off', 'no'], true)) {
                return '';
            }
            $url = $raw;
        } else {
            $gw = Config::gatewayUrl();
            $url = $gw !== '' ? $gw . '/plugin/manifest.json' : '';
        }
        return trim((string) apply_filters('eureka_search_update_url', $url));
    }

    public function checkUpdate(mixed $transient): mixed
    {
        if (!is_object($transient) || empty($transient->checked)) {
            return $transient;
        }
        $force = !empty($_GET['force-check']) || (defined('WP_CLI') && WP_CLI);
        $manifest = $this->fetchManifest($force);
        if (!$manifest || empty($manifest['version']) || empty($manifest['package'])) {
            return $transient;
        }
        $basename = plugin_basename(EUREKA_SEARCH_FILE);
        $item = (object) [
            'id' => 'eureka-search-wp',
            'slug' => dirname($basename),
            'plugin' => $basename,
            'new_version' => (string) $manifest['version'],
            'url' => (string) ($manifest['url'] ?? ''),
            'package' => (string) $manifest['package'],
            'tested' => (string) ($manifest['tested'] ?? ''),
            'requires_php' => (string) ($manifest['requires_php'] ?? '8.1'),
        ];
        if (version_compare((string) $manifest['version'], EUREKA_SEARCH_VERSION, '>')) {
            $transient->response[$basename] = $item;
            unset($transient->no_update[$basename]);
        } else {
            $transient->no_update[$basename] = $item;
            unset($transient->response[$basename]);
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
        $force = !empty($_GET['force-check']) || (defined('WP_CLI') && WP_CLI);
        $manifest = $this->fetchManifest($force);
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

    /** Ensure extracted zip directory matches the installed plugin directory (eureka-search vs eureka-search-wp). */
    public function normalizeFolder(mixed $source, mixed $remoteSource, mixed $upgrader, mixed $hookExtra): mixed
    {
        global $wp_filesystem;
        if (!is_string($source) || !is_array($hookExtra) || ($hookExtra['plugin'] ?? '') !== plugin_basename(EUREKA_SEARCH_FILE)) {
            return $source;
        }
        $expectedDir = dirname(plugin_basename(EUREKA_SEARCH_FILE));
        $currentDir = basename(untrailingslashit($source));
        if ($expectedDir === '' || $expectedDir === '.' || $currentDir === $expectedDir || !$wp_filesystem) {
            return $source;
        }
        $target = trailingslashit(dirname(untrailingslashit($source))) . $expectedDir . '/';
        return $wp_filesystem->move($source, $target, true) ? $target : $source;
    }

    /** @return array<string, mixed>|null */
    private function fetchManifest(bool $force = false): ?array
    {
        if ($this->fetched) {
            return $this->memo;
        }
        if (!$force) {
            $cached = get_transient(self::CACHE_KEY);
            if (is_array($cached)) {
                $this->fetched = true;
                $this->memo = $cached;
                return $cached;
            }
        }
        $url = self::manifestUrl();
        if ($url === '' || !str_starts_with($url, 'https://')) {
            $this->fetched = true;
            return null;
        }
        $res = wp_remote_get($url, ['timeout' => 5, 'headers' => ['Accept' => 'application/json']]);
        if (is_wp_error($res) || (int) wp_remote_retrieve_response_code($res) !== 200) {
            $this->fetched = true;
            return null;
        }
        $data = json_decode((string) wp_remote_retrieve_body($res), true);
        if (!is_array($data)) {
            $this->fetched = true;
            return null;
        }
        set_transient(self::CACHE_KEY, $data, HOUR_IN_SECONDS);
        $this->fetched = true;
        $this->memo = $data;
        return $data;
    }
}
