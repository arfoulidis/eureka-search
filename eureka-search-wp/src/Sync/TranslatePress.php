<?php

namespace EurekaSearch\Sync;

/**
 * TranslatePress integration (optional; zero overhead when plugin is inactive or single-language).
 *
 * TranslatePress keeps a single WooCommerce post_id per product and stores string translations in
 * `wp_trp_dictionary_<default>_<lang>`. Eureka expands each product/taxonomy batch into one doc
 * per published language (`id = "<id>"` for default, `"<id>:<lang>"` for secondary languages) using
 * one batched dictionary lookup per language per chunk.
 */
final class TranslatePress
{
    /** @return array<string, mixed>|null */
    private static function settings(): ?array
    {
        if (!class_exists(\TRP_Translate_Press::class)) {
            return null;
        }
        try {
            $trp = \TRP_Translate_Press::get_trp_instance();
            $comp = $trp ? $trp->get_component('settings') : null;
            $s = $comp ? $comp->get_settings() : null;
            return is_array($s) ? $s : null;
        } catch (\Throwable) {
            return null;
        }
    }

    public static function defaultLanguage(): string
    {
        $s = self::settings();
        return is_array($s) && !empty($s['default-language']) ? (string) $s['default-language'] : (string) get_locale();
    }

    /** @return string[] */
    public static function languages(): array
    {
        $s = self::settings();
        if (!is_array($s) || empty($s['publish-languages']) || !is_array($s['publish-languages'])) {
            return [];
        }
        return array_values(array_unique(array_map('strval', $s['publish-languages'])));
    }

    public static function isActive(): bool
    {
        return count(self::languages()) > 1;
    }

    /** @return string[] */
    public static function secondaryLanguages(): array
    {
        $def = self::defaultLanguage();
        return array_values(array_filter(self::languages(), static fn (string $l) => $l !== $def));
    }

    /** Current storefront language when TranslatePress has > 1 published language, else null. */
    public static function currentLanguage(): ?string
    {
        if (!self::isActive()) {
            return null;
        }
        global $TRP_LANGUAGE;
        if (!empty($TRP_LANGUAGE) && is_string($TRP_LANGUAGE)) {
            return $TRP_LANGUAGE;
        }
        return self::defaultLanguage();
    }

    public static function docId(int|string $productId, string $lang): string
    {
        $base = (string) $productId;
        return $lang === self::defaultLanguage() ? $base : $base . ':' . $lang;
    }

    /** @return string[] */
    public static function allDocIds(int|string $productId): array
    {
        $base = (string) $productId;
        if (!self::isActive()) {
            return [$base];
        }
        $ids = [$base];
        foreach (self::secondaryLanguages() as $lang) {
            $ids[] = $base . ':' . $lang;
        }
        return $ids;
    }

    public static function localizeUrl(string $url, string $lang): string
    {
        if (!self::isActive() || $lang === self::defaultLanguage() || $url === '') {
            return $url;
        }
        try {
            $trp = \TRP_Translate_Press::get_trp_instance();
            $converter = $trp ? $trp->get_component('url_converter') : null;
            if ($converter && method_exists($converter, 'get_url_for_language')) {
                $localized = $converter->get_url_for_language($lang, $url, '');
                if (is_string($localized) && $localized !== '') {
                    return $localized;
                }
            }
        } catch (\Throwable) {
            // fall back to original URL
        }
        return $url;
    }

    /**
     * Batch lookup existing TranslatePress translations for a set of original strings.
     *
     * @param string[] $strings
     * @return array<string, string> original => translated
     */
    public static function translateStrings(array $strings, string $lang): array
    {
        $strings = array_values(array_unique(array_filter($strings, static fn ($s) => is_string($s) && $s !== '')));
        if (!$strings || $lang === self::defaultLanguage() || !class_exists(\TRP_Translate_Press::class)) {
            return [];
        }
        try {
            $trp = \TRP_Translate_Press::get_trp_instance();
            $query = $trp ? $trp->get_component('query') : null;
            if (!$query || !method_exists($query, 'get_existing_translations')) {
                return [];
            }
            $map = [];
            foreach (array_chunk($strings, 300) as $chunk) {
                $rows = $query->get_existing_translations($chunk, $lang);
                if (!is_array($rows)) {
                    continue;
                }
                foreach ($rows as $orig => $row) {
                    $tr = is_object($row) ? ($row->translated ?? '') : (is_array($row) ? ($row['translated'] ?? '') : '');
                    if (is_string($tr) && $tr !== '') {
                        $map[(string) $orig] = html_entity_decode($tr, ENT_QUOTES | ENT_HTML5, 'UTF-8');
                    }
                }
            }
            return $map;
        } catch (\Throwable) {
            return [];
        }
    }

    /**
     * Expand a batch of extracted product docs into all TranslatePress published languages.
     * No-op (returns input unchanged) on single-language sites.
     *
     * @param array<int, array<string, mixed>> $baseDocs
     * @return array<int, array<string, mixed>>
     */
    public static function expandDocuments(array $baseDocs): array
    {
        if (!$baseDocs || !self::isActive()) {
            return $baseDocs;
        }
        $def = self::defaultLanguage();
        $out = [];
        $strings = [];
        foreach ($baseDocs as $doc) {
            $doc['product_id'] = (string) ($doc['product_id'] ?? $doc['id']);
            $doc['lang'] = $def;
            $out[] = $doc;

            if (!empty($doc['title'])) {
                $strings[] = (string) $doc['title'];
            }
            if (!empty($doc['short_description'])) {
                $strings[] = (string) $doc['short_description'];
            }
            foreach ((array) ($doc['categories'] ?? []) as $c) {
                $strings[] = (string) $c;
            }
            foreach ((array) ($doc['tags'] ?? []) as $t) {
                $strings[] = (string) $t;
            }
            foreach ((array) ($doc['attributes'] ?? []) as $vals) {
                foreach ((array) $vals as $v) {
                    $strings[] = (string) $v;
                }
            }
            foreach ((array) ($doc['variations'] ?? []) as $var) {
                if (!is_array($var)) {
                    continue;
                }
                foreach ($var as $vk => $vv) {
                    if (in_array($vk, ['id', 'sku', 'in_stock'], true) || !is_string($vv) || $vv === '') {
                        continue;
                    }
                    $strings[] = $vv;
                }
            }
        }

        foreach (self::secondaryLanguages() as $lang) {
            $dict = self::translateStrings($strings, $lang);
            $tr = static fn (string $s): string => $dict[$s] ?? $s;
            foreach ($baseDocs as $doc) {
                $baseId = (string) ($doc['product_id'] ?? $doc['id']);
                $copy = $doc;
                $copy['id'] = self::docId($baseId, $lang);
                $copy['product_id'] = $baseId;
                $copy['lang'] = $lang;
                $copy['title'] = $tr((string) $doc['title']);
                if (!empty($doc['short_description'])) {
                    $copy['short_description'] = $tr((string) $doc['short_description']);
                }
                if (!empty($doc['categories'])) {
                    $copy['categories'] = array_map($tr, (array) $doc['categories']);
                }
                if (!empty($doc['tags'])) {
                    $copy['tags'] = array_map($tr, (array) $doc['tags']);
                }
                if (!empty($doc['attributes']) && is_array($doc['attributes'])) {
                    $attrs = [];
                    foreach ($doc['attributes'] as $k => $vals) {
                        $attrs[$k] = array_map($tr, (array) $vals);
                    }
                    $copy['attributes'] = $attrs;
                }
                if (!empty($doc['variations']) && is_array($doc['variations'])) {
                    $vars = [];
                    foreach ($doc['variations'] as $var) {
                        if (!is_array($var)) {
                            continue;
                        }
                        $vCopy = $var;
                        foreach ($var as $vk => $vv) {
                            if (in_array($vk, ['id', 'sku', 'in_stock'], true) || !is_string($vv) || $vv === '') {
                                continue;
                            }
                            $vCopy[$vk] = $tr($vv);
                        }
                        $vars[] = $vCopy;
                    }
                    $copy['variations'] = $vars;
                }
                if (!empty($doc['url'])) {
                    $copy['url'] = self::localizeUrl((string) $doc['url'], $lang);
                }
                $out[] = $copy;
            }
        }
        return $out;
    }

    /**
     * Expand taxonomy items into all TranslatePress published languages.
     *
     * @param array<int, array<string, mixed>> $baseItems
     * @return array<int, array<string, mixed>>
     */
    public static function expandTaxonomies(array $baseItems): array
    {
        if (!$baseItems || !self::isActive()) {
            return $baseItems;
        }
        $def = self::defaultLanguage();
        $out = [];
        $names = [];
        foreach ($baseItems as $item) {
            $item['lang'] = $def;
            $out[] = $item;
            if (!empty($item['name'])) {
                $names[] = (string) $item['name'];
            }
        }
        foreach (self::secondaryLanguages() as $lang) {
            $dict = self::translateStrings($names, $lang);
            foreach ($baseItems as $item) {
                $copy = $item;
                $copy['lang'] = $lang;
                $orig = (string) ($item['name'] ?? '');
                $copy['name'] = $dict[$orig] ?? $orig;
                if (!empty($item['url'])) {
                    $copy['url'] = self::localizeUrl((string) $item['url'], $lang);
                }
                $out[] = $copy;
            }
        }
        return $out;
    }

    /**
     * Find WooCommerce product IDs referenced by TranslatePress edited regular strings.
     *
     * @param mixed $updateStrings Payload passed to `trp_save_editor_translations_regular_strings`.
     * @return int[]
     */
    public static function productIdsForEditedStrings(mixed $updateStrings): array
    {
        global $wpdb;
        if (!isset($wpdb) || !is_array($updateStrings) || !class_exists(\TRP_Translate_Press::class)) {
            return [];
        }
        $originalIds = [];
        foreach ($updateStrings as $langStrings) {
            if (!is_array($langStrings)) {
                continue;
            }
            foreach ($langStrings as $row) {
                $oid = is_array($row) ? ($row['original_id'] ?? 0) : (is_object($row) ? ($row->original_id ?? 0) : 0);
                if ((int) $oid > 0) {
                    $originalIds[] = (int) $oid;
                }
            }
        }
        $originalIds = array_values(array_unique($originalIds));
        if (!$originalIds) {
            return [];
        }
        try {
            $trp = \TRP_Translate_Press::get_trp_instance();
            $query = $trp ? $trp->get_component('query') : null;
            if (!$query || !method_exists($query, 'get_table_name_for_original_meta')) {
                return [];
            }
            $metaTable = sanitize_text_field((string) $query->get_table_name_for_original_meta());
            $metaKey = method_exists($query, 'get_meta_key_for_post_parent_id')
                ? (string) $query->get_meta_key_for_post_parent_id()
                : 'original_id_post_parent_id';
            $in = implode(',', $originalIds);
            $postIds = $wpdb->get_col(
                $wpdb->prepare(
                    "SELECT DISTINCT m.meta_value
                     FROM `{$metaTable}` m
                     INNER JOIN {$wpdb->posts} p ON p.ID = CAST(m.meta_value AS UNSIGNED)
                     WHERE m.meta_key = %s AND m.original_id IN ({$in}) AND p.post_type = 'product'",
                    $metaKey
                )
            );
            return array_values(array_unique(array_filter(array_map('intval', (array) $postIds))));
        } catch (\Throwable) {
            return [];
        }
    }
}
